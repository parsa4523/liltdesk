#!/usr/bin/env node
// Driver for the PDF Reader desktop app (apps/desktop) over the Chrome DevTools Protocol.
// Needs Node 22+ (built-in WebSocket) and nothing else. Every command prints one JSON object.
// Run it from any directory; paths are resolved from this file's location.
//
//   node .claude/skills/verify-pdf-reader-desktop/verify.mjs <command> [args]
//
// Commands: launch, doctor, state, eval, wait, shot, click, click-at, type, key, seed, stop, cleanup
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const SKILL_DIR = import.meta.dirname;
const REPO_ROOT = path.resolve(SKILL_DIR, "../../..");
const APP_DIR = path.join(REPO_ROOT, "apps", "desktop");
const SCRATCH_ROOT = path.join(os.tmpdir(), "pdf-reader-verify");
const DEFAULT_CDP_PORT = 9333;
const LAUNCH_TIMEOUT_MS = 180_000;
const READY_TIMEOUT_MS = 60_000;
const PAGE_TARGET_TIMEOUT_MS = 20_000;
const KILL_GRACE_MS = 10_000;
const WAIT_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 250;
const PORT_PROBE_TIMEOUT_MS = 750;
const LOG_TAIL_CHARS = 2000;
const FIRST_PRIVILEGED_PORT = 1025;
const LAST_PORT = 65_535;
const RUN_ID_PATTERN = /^[a-zA-Z0-9_-]{1,40}$/u;
const DEV_SERVER_URL_PATTERN = /^http:\/\/localhost:\d+\/$/u;
const REAL_PROFILE_PATTERN = /Library[\\/]Application Support[\\/]PDF Reader$/u;
const ELECTRON_MAIN_PATTERN = /Electron\.app\/Contents\/MacOS\/Electron /u;
const PID_LISTENER_PATTERN = /^p(?<pid>\d+)/mu;
const SHELL_READY_EXPRESSION = `Boolean(document.querySelector('nav[aria-label="Workspace navigation"] button[aria-label="Open PDF"]'))`;
const USAGE =
  "verify.mjs launch [--cdp-port N] [--run-id ID] | doctor | state | eval <js-file> | wait <js-expression> [--timeout ms] | shot <name.png> | click <css> | click-at <css> <fraction-x> <fraction-y> [--alt] | type <text> | key <Enter|Escape> | seed <pdf> | stop | cleanup [--run-id ID]";

const die = (message, extra = {}) => {
  console.error(JSON.stringify({ error: message, ...extra }, null, 2));
  process.exit(1);
};

const parseArgs = (argv) => {
  const options = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--cdp-port" || arg === "--run-id" || arg === "--timeout") {
      const key = arg
        .slice(2)
        .replaceAll(/-(?<letter>[a-z])/gu, (_match, letter) =>
          letter.toUpperCase()
        );
      options[key] = argv[index + 1];
      index += 1;
    } else if (arg === "--alt") {
      options.alt = true;
    } else {
      options._.push(arg);
    }
  }
  return options;
};

// One run = one directory: Electron user data, Forge log, state file. Proof lives separately.
const resolvePaths = (runId) => {
  const id = runId ?? `run-${Date.now()}`;
  if (!RUN_ID_PATTERN.test(id)) {
    die(`Run id must match ${RUN_ID_PATTERN}`, { runId: id });
  }
  return {
    forgeLog: path.join(SCRATCH_ROOT, id, "logs", "forge.log"),
    proofDir: path.join(SCRATCH_ROOT, "proof", id),
    runId: id,
    stateFile: path.join(SCRATCH_ROOT, id, "run.json"),
    userDataDir: path.join(SCRATCH_ROOT, id, "user-data"),
    workDir: path.join(SCRATCH_ROOT, id),
  };
};

const readFile = (file) => fs.readFileSync(file, "utf-8");

const loadState = () => {
  const paths = resolvePaths(process.env.PDF_READER_VERIFY_RUN_ID);
  if (!fs.existsSync(paths.stateFile)) {
    die(
      `No run state at ${paths.stateFile}. Run "verify.mjs launch" first, or export PDF_READER_VERIFY_RUN_ID.`,
      { stateFile: paths.stateFile }
    );
  }
  return { paths, state: JSON.parse(readFile(paths.stateFile)) };
};

const saveState = (paths, state) =>
  fs.writeFileSync(paths.stateFile, JSON.stringify(state, null, 2));

const tailOf = (file) =>
  fs.existsSync(file) ? readFile(file).slice(-LOG_TAIL_CHARS) : "";

// Polls until the probe returns truthy. Recursive rather than a loop so that each
// attempt is awaited on its own; throws with the description on timeout.
const until = async (description, probe, timeoutMs, deadline) => {
  const limit = deadline ?? Date.now() + timeoutMs;
  if (await probe()) {
    return true;
  }
  if (Date.now() > limit) {
    throw new Error(
      `Timed out after ${timeoutMs}ms waiting for ${description}.`
    );
  }
  await sleep(POLL_INTERVAL_MS);
  return until(description, probe, timeoutMs, limit);
};

// --- Evented primitives ------------------------------------------------------

// A TCP connect attempt: true when something listens on the port. The wait ends on
// "connect", on an error such as ECONNREFUSED, or when nothing answers within the timeout.
// Only those outcomes count as "closed"; anything else is a bug here and must surface.
const canConnect = async (port) => {
  const socket = net.connect({ host: "127.0.0.1", port });
  const abort = new AbortController();
  let refused = false;
  const timer = setTimeout(() => abort.abort(), PORT_PROBE_TIMEOUT_MS);
  const onRefused = () => {
    refused = true;
    abort.abort();
  };
  socket.on("error", onRefused);
  try {
    await once(socket, "connect", { signal: abort.signal });
    return true;
  } catch (error) {
    // A socket error or the timeout means nothing is listening. Anything else is a bug.
    if (!refused && error.name !== "AbortError") {
      throw error;
    }
    return false;
  } finally {
    clearTimeout(timer);
    socket.off("error", onRefused);
    socket.destroy();
  }
};

// A CDP command, resolved when the socket answers with the matching id. Raw WebSocket has
// no promise API, so the reply is bridged to a promise here and nowhere else.
const sendCommand = (socket, pending, nextId, method, params) =>
  // oxlint-disable-next-line promise/avoid-new -- a WebSocket reply is event-based only
  new Promise((resolve) => {
    pending.set(nextId, resolve);
    socket.send(JSON.stringify({ id: nextId, method, params }));
  });

// --- CDP session -------------------------------------------------------------

const fetchJson = async (url) => {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`GET ${url} returned HTTP ${response.status}.`);
  }
  return response.json();
};

// The debug port answers a moment before the first window exists, so wait for the page.
const findMainPage = async (cdpPort) => {
  const listPages = async () => {
    const targets = await fetchJson(
      `http://127.0.0.1:${cdpPort}/json/list`
    ).catch(() => []);
    return (
      targets
        .filter((target) => target.type === "page")
        .find((target) => !target.url.startsWith("devtools://")) ?? null
    );
  };
  // until() reports success as a boolean; the caller needs the target itself.
  await until("the app window", listPages, PAGE_TARGET_TIMEOUT_MS);
  return await listPages();
};

const connectPage = async (cdpPort) => {
  const page = await findMainPage(cdpPort);
  if (!page) {
    throw new Error(
      `CDP port ${cdpPort} has no page target; the app window has not been created.`
    );
  }
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  const pending = new Map();
  const pageErrors = [];
  let latestId = 0;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") {
      pageErrors.push(
        message.params.exceptionDetails.exception?.description ??
          message.params.exceptionDetails.text
      );
    }
    const settle = pending.get(message.id);
    if (settle) {
      pending.delete(message.id);
      settle(message);
    }
  });
  await until(
    "the CDP websocket to open",
    () => socket.readyState === WebSocket.OPEN
  );
  const send = (method, params = {}) => {
    latestId += 1;
    return sendCommand(socket, pending, latestId, method, params);
  };
  const evaluate = async (expression) => {
    // A navigation or HMR reload can briefly destroy the execution context. Retry
    // those transport-level errors; a real page exception still fails immediately.
    for (let attempt = 0; ; attempt += 1) {
      // Sequential by design: a retry must wait for the previous reply.
      // eslint-disable-next-line no-await-in-loop -- see above
      const reply = await send("Runtime.evaluate", {
        awaitPromise: true,
        expression,
        returnByValue: true,
      });
      if (reply.error) {
        const transient =
          /Cannot find context|Execution context was destroyed|Inspected target navigated|Target closed/iu.test(
            reply.error.message ?? ""
          );
        if (transient && attempt < 5) {
          // Back off before retrying the same call; parallelism would defeat it.
          // eslint-disable-next-line no-await-in-loop -- see above
          await sleep(150);
          continue;
        }
        throw new Error(`CDP Runtime.evaluate failed: ${reply.error.message}`);
      }
      const details = reply.result?.exceptionDetails;
      if (details) {
        throw new Error(
          `Page evaluation failed: ${details.exception?.description ?? details.text}`
        );
      }
      return reply.result?.result?.value;
    }
  };
  return {
    close: () => socket.close(),
    evaluate,
    page,
    pageErrors,
    send,
  };
};

// --- Process bookkeeping -----------------------------------------------------

const ownerOfPort = (port) => {
  const output = spawnSync(
    "lsof",
    ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-F", "p"],
    { encoding: "utf-8" }
  ).stdout;
  const match = PID_LISTENER_PATTERN.exec(output);
  return match?.groups?.pid ? Number(match.groups.pid) : null;
};

const commandLineOf = (pid) =>
  spawnSync("ps", ["-o", "command=", "-p", String(pid)], {
    encoding: "utf-8",
  }).stdout;

// True only when this run's own Electron main process owns the debug port. "Something
// answers on the port" is not enough: another process on the same port would otherwise be
// driven as if it were the app.
const portOwnedByRun = (port, userDataDir) => {
  const ownerPid = ownerOfPort(port);
  if (!ownerPid) {
    return false;
  }
  const commandLine = commandLineOf(ownerPid);
  return (
    ELECTRON_MAIN_PATTERN.test(commandLine) &&
    commandLine.includes(`--user-data-dir=${userDataDir}`)
  );
};

// Chromium suspends smooth scrolling and throttles rendering for a background
// window, so a jump can update state without moving the paper. Best-effort
// activation: System Events needs Accessibility permission; without it the
// driver still works, just more slowly and with geometry waits.
const activateWindow = (cdpPort) => {
  if (process.platform !== "darwin") {
    return;
  }
  const pid = ownerOfPort(cdpPort);
  if (!pid) {
    return;
  }
  spawnSync(
    "osascript",
    [
      "-e",
      `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`,
    ],
    { stdio: "ignore" }
  );
};

// Opens a CDP session on this run's app window, after confirming the port really is this
// run's app. Callers close it in a finally block.
const openSession = async () => {
  const { state } = loadState();
  const userDataDir =
    state.paths?.userDataDir ?? resolvePaths(state.runId).userDataDir;
  if (!portOwnedByRun(state.cdpPort, userDataDir)) {
    throw new Error(
      `CDP port ${state.cdpPort} is not owned by this run's Electron process. Run "verify.mjs doctor"; do not drive whatever is on that port.`
    );
  }
  activateWindow(state.cdpPort);
  const session = await connectPage(state.cdpPort);
  // A background window suspends smooth scrolling, so a TOC/page jump would update
  // state without moving the viewport. Bring this run's window forward before driving.
  await session.send("Page.bringToFront");
  return session;
};

// Only ever matches the run's own --user-data-dir, so it cannot hit a developer's instance.
const listRunPids = (userDataDir) => {
  const output = spawnSync("ps", ["-axo", "pid=,command="], {
    encoding: "utf-8",
  }).stdout;
  const marker = `--user-data-dir=${userDataDir}`;
  return output
    .split("\n")
    .filter((line) => line.includes(marker) && !line.includes("verify.mjs"))
    .map((line) => Number(line.trim().split(/\s+/u)[0]))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
};

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// PIDs to end = those recorded at launch, plus anything still running with this run's
// --user-data-dir on its command line. The process table is the source of truth: a launch
// that failed before recording PIDs must still be fully torn down. Highest pid first:
// Electron main before the Forge launcher that would otherwise orphan it.
const resolveRunPids = (userDataDir, recorded = []) =>
  [...new Set([...recorded, ...listRunPids(userDataDir)])]
    .filter(isAlive)
    .toSorted((a, b) => b - a);

const signalIfAlive = (pid, signal) => {
  if (isAlive(pid)) {
    try {
      process.kill(pid, signal);
    } catch {
      // Exited between the liveness check and the signal.
    }
  }
};

const noneAlive = async (pids) => {
  await sleep(POLL_INTERVAL_MS);
  return pids.every((pid) => !isAlive(pid));
};

const killPids = async (pids) => {
  for (const pid of pids) {
    signalIfAlive(pid, "SIGTERM");
  }
  const exited = await until(
    "the processes to exit",
    () => noneAlive(pids),
    KILL_GRACE_MS
  ).catch(() => false);
  if (!exited) {
    for (const pid of pids.filter(isAlive)) {
      signalIfAlive(pid, "SIGKILL");
    }
    await sleep(500);
  }
  return pids.filter(isAlive);
};

// --- Commands ----------------------------------------------------------------

// A relaunch is allowed only after "stop": same run id, same data, same port, no live processes.
const assertLaunchable = (paths, port) => {
  const relaunching = fs.existsSync(paths.stateFile);
  if (fs.existsSync(paths.workDir) && !relaunching) {
    die(
      `Run directory ${paths.workDir} exists without a state file. Use a new --run-id, or remove it by hand; refusing to reuse unknown data.`,
      { workDir: paths.workDir }
    );
  }
  if (relaunching) {
    const previous = JSON.parse(readFile(paths.stateFile));
    const live = (previous.appPids ?? []).filter(isAlive);
    if (live.length > 0) {
      die(
        `Run ${paths.runId} is still running (pids ${live.join(", ")}). Run "verify.mjs stop" or drive the existing instance instead of relaunching.`,
        { runId: paths.runId }
      );
    }
    if (previous.cdpPort !== port) {
      die(
        `Run ${paths.runId} was launched on CDP port ${previous.cdpPort}; relaunch with --cdp-port ${previous.cdpPort}.`,
        { cdpPort: port }
      );
    }
  }
  return relaunching;
};

// stop: end this run's processes but keep its data dir and state, so a relaunch on the same
// run id starts from exactly that state (needed after seeding the first document).
const commandStop = async () => {
  const { paths, state } = loadState();
  const userDataDir = state.paths?.userDataDir ?? paths.userDataDir;
  const pids = resolveRunPids(userDataDir, state.appPids);
  const stillAlive = await killPids(pids);
  saveState(paths, { ...state, appPids: [] });
  return { dataKeptAt: userDataDir, killed: pids, stillAlive };
};

// Derive everything from the run id: cleanup must work even if the state file is missing.
const commandCleanup = async () => {
  const paths = resolvePaths(process.env.PDF_READER_VERIFY_RUN_ID);
  const state = fs.existsSync(paths.stateFile)
    ? JSON.parse(readFile(paths.stateFile))
    : {};
  const userDataDir = state.paths?.userDataDir ?? paths.userDataDir;
  const { cdpPort } = state;
  const pids = resolveRunPids(userDataDir, state.appPids);
  const stillAlive = await killPids(pids);
  const portStillOpen = cdpPort ? await canConnect(cdpPort) : false;
  fs.rmSync(paths.workDir, { force: true, recursive: true });
  const incomplete = stillAlive.length > 0 || portStillOpen;
  return {
    killed: pids,
    portStillOpen,
    proofKeptAt: paths.proofDir,
    removedWorkDir: paths.workDir,
    stillAlive,
    ...(incomplete
      ? {
          warning:
            "Something from this run is still alive or its CDP port is still bound. Inspect before launching again.",
        }
      : {}),
  };
};

// Electron logs this when it cannot bind its debug port. The app still runs, but with no
// way to drive it, so a launch must fail at once instead of waiting out the whole timeout.
const DEVTOOLS_BIND_ERROR = "Cannot start http server for devtools";

const devtoolsBindFailed = (forgeLog) =>
  fs.existsSync(forgeLog) && readFile(forgeLog).includes(DEVTOOLS_BIND_ERROR);

const waitForAppReady = async (port, forgeLog, userDataDir) => {
  const ownPortOrFailure = () => {
    if (devtoolsBindFailed(forgeLog)) {
      throw new Error(
        `The app started but could not bind its debug port ${port} (another process took it after the pre-launch check). It was running undrivable and has been stopped.`
      );
    }
    return portOwnedByRun(port, userDataDir);
  };
  await until(
    `this run's Electron on CDP port ${port}`,
    ownPortOrFailure,
    LAUNCH_TIMEOUT_MS
  );
  const session = await connectPage(port);
  try {
    await session.send("Page.bringToFront");
    await until(
      'the workspace shell (nav "Workspace navigation")',
      () => session.evaluate(SHELL_READY_EXPRESSION),
      READY_TIMEOUT_MS
    );
  } finally {
    session.close();
  }
};

const commandLaunch = async (options) => {
  const paths = resolvePaths(options.runId);
  // Make the resolved id authoritative, so teardown inside this process finds the same run.
  process.env.PDF_READER_VERIFY_RUN_ID = paths.runId;
  const port = Number(options.cdpPort ?? DEFAULT_CDP_PORT);
  if (!fs.existsSync(path.join(APP_DIR, "package.json"))) {
    die(`Desktop app not found at ${APP_DIR}.`);
  }
  if (!(port >= FIRST_PRIVILEGED_PORT && port <= LAST_PORT)) {
    die(
      `--cdp-port must be between ${FIRST_PRIVILEGED_PORT} and ${LAST_PORT}, got ${port}.`
    );
  }
  if (await canConnect(port)) {
    die(
      `Port ${port} is already in use. Another instance owns it, or a previous run was not cleaned up.`,
      { cdpPort: port }
    );
  }
  const relaunching = assertLaunchable(paths, port);
  fs.mkdirSync(path.dirname(paths.forgeLog), { recursive: true });
  fs.mkdirSync(paths.proofDir, { recursive: true });

  // Bun swallows the first "--"; the second one reaches Forge, which forwards the rest to Electron.
  const forgeArgs = [
    "run",
    "dev",
    "--",
    "--",
    `--user-data-dir=${paths.userDataDir}`,
    `--remote-debugging-port=${port}`,
  ];
  const forgeLogFd = fs.openSync(paths.forgeLog, "a");
  // Detached, with the log as its stdio, so the app outlives this launch process.
  const child = spawn("bun", forgeArgs, {
    cwd: APP_DIR,
    detached: true,
    stdio: ["ignore", forgeLogFd, forgeLogFd],
  });
  const state = {
    appDir: APP_DIR,
    appPids: [child.pid],
    cdpPort: port,
    launcherPid: child.pid,
    paths: {
      forgeLog: paths.forgeLog,
      proofDir: paths.proofDir,
      userDataDir: paths.userDataDir,
    },
    runId: paths.runId,
    startedAt: new Date().toISOString(),
  };
  // State is on disk before anything can fail, so teardown can always find what this started.
  saveState(paths, state);
  child.unref();
  fs.closeSync(forgeLogFd);

  // A launch that is cancelled from the outside must not strand the app it started.
  const onCancel = () => {
    for (const pid of resolveRunPids(paths.userDataDir, [child.pid])) {
      signalIfAlive(pid, "SIGKILL");
    }
    process.exit(130);
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, onCancel);
  }

  try {
    await waitForAppReady(port, paths.forgeLog, paths.userDataDir);
  } catch (error) {
    const forgeLogTail = tailOf(paths.forgeLog);
    // On a first launch there is nothing worth keeping; after "stop" the seeded data is.
    const teardown = relaunching ? commandStop() : commandCleanup();
    await teardown.catch((cleanupError) =>
      die(error.message, {
        cleanupError: cleanupError.message,
        forgeLogTail,
      })
    );
    die(error.message, { forgeLogTail });
  } finally {
    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.off(signal, onCancel);
    }
  }

  const appPids = listRunPids(paths.userDataDir);
  saveState(paths, { ...state, appPids });
  return {
    ...state,
    appPids,
    next: `export PDF_READER_VERIFY_RUN_ID=${paths.runId} && node verify.mjs doctor`,
  };
};

const LIVE_APP_EXPRESSION = `(async () => {
  return {
    appInfo: await window.desktop.getAppInfo(),
    devServerUrl: location.href,
    hasDocument: Boolean(document.querySelector('[data-pdf-page-number]')),
    hasPreloadBridge: typeof window.desktop?.getAppInfo === 'function',
    railButtons: [...document.querySelectorAll('nav[aria-label="Workspace navigation"] button')].map((button) => button.getAttribute('aria-label')),
    windowTitle: document.title,
  };
})()`;

const inspectLiveApp = async (cdpPort, report, fail) => {
  const session = await connectPage(cdpPort);
  try {
    const live = await session.evaluate(LIVE_APP_EXPRESSION);
    report.app = live;
    if (!live.hasPreloadBridge) {
      fail("window.desktop is missing: the preload bridge did not load.");
    }
    if (!live.railButtons.includes("Open PDF")) {
      fail(
        "The workspace shell has not rendered (the Open PDF rail button is missing)."
      );
    }
    if (!DEV_SERVER_URL_PATTERN.test(live.devServerUrl)) {
      fail(
        `Unexpected renderer URL ${live.devServerUrl}; expected the Vite dev server.`
      );
    }
  } catch (error) {
    fail(`CDP is listening but the page is unreachable: ${error.message}`);
  } finally {
    session.close();
  }
};

const commandDoctor = async () => {
  const { paths, state } = loadState();
  const userDataDir = state.paths?.userDataDir ?? paths.userDataDir;
  const report = {
    cdpPort: state.cdpPort,
    forgeLog: paths.forgeLog,
    ok: true,
    problems: [],
    processAlive: (state.appPids ?? []).some(isAlive),
    proofDir: paths.proofDir,
    runId: state.runId,
    userDataDir,
  };
  const fail = (problem) => {
    report.ok = false;
    report.problems.push(problem);
  };

  if (
    !userDataDir.startsWith(SCRATCH_ROOT + path.sep) ||
    REAL_PROFILE_PATTERN.test(userDataDir)
  ) {
    fail(
      `userDataDir ${userDataDir} is outside ${SCRATCH_ROOT}. Do not drive this instance.`
    );
  }
  if (!fs.existsSync(userDataDir)) {
    fail(`userDataDir ${userDataDir} does not exist.`);
  }
  if (!report.processAlive) {
    fail(
      "None of the processes recorded at launch are alive; the app has exited."
    );
  }
  const portOpen = await canConnect(state.cdpPort);
  if (portOpen) {
    // Ask the OS who owns the port instead of trusting the state file.
    report.portOwnerPid = ownerOfPort(state.cdpPort);
    if (portOwnedByRun(state.cdpPort, userDataDir)) {
      await inspectLiveApp(state.cdpPort, report, fail);
    } else {
      fail(
        `CDP port ${state.cdpPort} is not owned by this run's Electron process (pid ${report.portOwnerPid ?? "none"}). It may be another instance; do not drive it.`
      );
    }
  } else {
    fail(`Nothing is listening on CDP port ${state.cdpPort}.`);
  }
  return report;
};

const STATE_EXPRESSION = `(() => {
  const pageInput = document.querySelector('[aria-label="Jump to page"]');
  const totalPages = Number(pageInput?.parentElement?.textContent.match(/\\/\\s*(?<total>\\d+)/u)?.groups?.total ?? 0);
  const scrollArea = document.querySelector('.paper-scroll');
  const areaTop = scrollArea?.getBoundingClientRect().top ?? 0;
  const areaBottom = scrollArea?.getBoundingClientRect().bottom ?? 0;
  // A page counts as in view when its top edge lies inside the scroll area's visible band.
  const pagesStartingInView = [...document.querySelectorAll('[data-pdf-page-number]')].map((element) => ({ number: Number(element.getAttribute('data-pdf-page-number')), top: element.getBoundingClientRect().top })).filter((page) => page.top >= areaTop - 1 && page.top < areaBottom).map((page) => page.number);
  return {
    canvas: {
      boardOptions: [...document.querySelectorAll('[aria-label="Select canvas board"] option')].map((option) => ({ name: option.textContent, selected: option.selected })),
      open: Boolean(document.querySelector('[aria-label="Canvas display modes"]')),
    },
    dialogs: [...document.querySelectorAll('[role="dialog"]')].map((dialog) => dialog.querySelector('h2')?.textContent.trim() ?? dialog.getAttribute('aria-label')),
    emptyStateHeading: document.querySelector('.paper-scroll h1')?.textContent.trim() ?? null,
    hasDocument: Boolean(document.querySelector('[data-pdf-page-number]')),
    inspectorSubtitle: document.querySelector('aside[aria-label="Document inspector sidebar"] header p')?.textContent.trim() ?? null,
    mountedPages: [...document.querySelectorAll('[data-pdf-page-number]')].map((element) => Number(element.getAttribute('data-pdf-page-number'))),
    pageInputValue: pageInput?.value ?? null,
    pagesStartingInView,
    paletteItems: [...document.querySelectorAll('[cmdk-item]')].map((item) => item.getAttribute('data-value')),
    paletteSelectedItem: document.querySelector('[cmdk-item][data-selected="true"]')?.getAttribute('data-value') ?? null,
    readerReady: document.querySelector('.paper-scroll[data-reader-ready="true"]') !== null,
    recentEntries: [...document.querySelectorAll('.paper-scroll button')].map((button) => button.textContent.replace(/\\\\s+/gu, ' ').trim()),
    title: document.querySelector('header span[title]')?.textContent.trim() ?? null,
    toasts: [...document.querySelectorAll('[data-sonner-toast]')].map((toast) => toast.textContent.trim()),
    totalPages,
  };
})()`;

const commandState = async () => {
  const { state } = loadState();
  const session = await connectPage(state.cdpPort);
  try {
    return await session.evaluate(STATE_EXPRESSION);
  } finally {
    session.close();
  }
};

const commandEval = async (file) => {
  if (!file) {
    die(
      "eval needs a JS file; its contents become the body of an async function run in the page.",
      { usage: USAGE }
    );
  }
  const body = readFile(file);
  const session = await openSession();
  try {
    const value = await session.evaluate(`(async () => {\n${body}\n})()`);
    return { pageErrors: session.pageErrors, value };
  } finally {
    session.close();
  }
};

// Polls one expression in the live page until it is truthy. Drive journeys wait on
// observable state (a page number, a dialog title) instead of sleeping for a guess.
const commandWait = async (expression, timeout) => {
  if (!expression) {
    die(
      "wait needs a JS expression that evaluates to true when the state has arrived.",
      { usage: USAGE }
    );
  }
  const timeoutMs = Number(timeout ?? WAIT_TIMEOUT_MS);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    die(`--timeout must be a positive number of milliseconds.`, {
      timeout,
    });
  }
  const session = await openSession();
  try {
    const deadline = Date.now() + timeoutMs;
    let attempts = 0;
    let value;
    for (;;) {
      attempts += 1;
      // Polling is intentionally sequential: each attempt observes the previous state.
      // eslint-disable-next-line no-await-in-loop -- see above
      value = await session.evaluate(`Boolean(${expression})`);
      if (value) {
        return { attempts, expression, matched: true, value };
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Condition was still falsy after ${timeoutMs}ms and ${attempts} attempts: ${expression}`
        );
      }
      // eslint-disable-next-line no-await-in-loop -- polling interval, not a parallel batch
      await sleep(POLL_INTERVAL_MS);
    }
  } finally {
    session.close();
  }
};

const commandShot = async (name) => {
  if (!name) {
    die("shot needs a file name for the PNG.", { usage: USAGE });
  }
  const { state } = loadState();
  const session = await openSession();
  try {
    const reply = await session.send("Page.captureScreenshot", {
      format: "png",
    });
    const target = path.isAbsolute(name)
      ? name
      : path.join(state.paths.proofDir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(reply.result.data, "base64"));
    return { bytes: fs.statSync(target).size, screenshot: target };
  } finally {
    session.close();
  }
};

const CLICK_EXPRESSION = `((selector) => {
  const element = document.querySelector(selector);
  if (!element) {
    throw new Error("No element matches " + selector);
  }
  element.click();
  return { clicked: selector };
})`;

const commandClick = async (selector) => {
  if (!selector) {
    die("click needs a CSS selector.", { usage: USAGE });
  }
  const session = await openSession();
  try {
    return await session.evaluate(
      `(${CLICK_EXPRESSION})(${JSON.stringify(selector)})`
    );
  } finally {
    session.close();
  }
};

const CLICK_POINT_EXPRESSION = `((selector, fractionX, fractionY) => {
  const element = document.querySelector(selector);
  if (!element) {
    throw new Error("No element matches " + selector);
  }
  const measure = () => {
    const rect = element.getBoundingClientRect();
    return {
      height: rect.height,
      width: rect.width,
      x: rect.left + rect.width * fractionX,
      y: rect.top + rect.height * fractionY,
    };
  };
  let point = measure();
  const scroller = element.closest(".paper-scroll");
  if (scroller) {
    const view = scroller.getBoundingClientRect();
    const margin = 32;
    if (point.y < view.top + margin || point.y > view.bottom - margin) {
      scroller.scrollTop += point.y - (view.top + view.height / 2);
      point = measure();
    }
  }
  if (
    point.x < 0 ||
    point.y < 0 ||
    point.x > window.innerWidth ||
    point.y > window.innerHeight
  ) {
    throw new Error(
      "Click point (" +
        Math.round(point.x) +
        ", " +
        Math.round(point.y) +
        ") is outside the window for " +
        selector
    );
  }
  return point;
})`;

// Real pointer click at a fraction of an element's box. Needed for targets that
// are not DOM nodes, such as a sentence rectangle in the PDF overlay, and for
// modifier clicks such as Option/Alt+click to read a sentence.
const commandClickAt = async (selector, fractionX, fractionY, alt) => {
  if (!selector) {
    die("click-at needs a CSS selector, a fraction x, and a fraction y.", {
      usage: USAGE,
    });
  }
  const x = Number(fractionX ?? 0.5);
  const y = Number(fractionY ?? 0.5);
  if (!(Number.isFinite(x) && Number.isFinite(y))) {
    die("click-at fractions must be numbers between 0 and 1.", {
      fractions: { x: fractionX, y: fractionY },
      usage: USAGE,
    });
  }
  if (x < 0 || x > 1 || y < 0 || y > 1) {
    die("click-at fractions must be between 0 and 1.", {
      fractions: { x, y },
      usage: USAGE,
    });
  }
  const session = await openSession();
  try {
    const point = await session.evaluate(
      `(${CLICK_POINT_EXPRESSION})(${JSON.stringify(selector)}, ${x}, ${y})`
    );
    // CDP modifier bitmask: Alt = 1 (Option on macOS).
    const modifiers = alt ? 1 : 0;
    const base = { modifiers, x: point.x, y: point.y };
    await session.send("Input.dispatchMouseEvent", {
      ...base,
      button: "none",
      type: "mouseMoved",
    });
    await session.send("Input.dispatchMouseEvent", {
      ...base,
      button: "left",
      clickCount: 1,
      type: "mousePressed",
    });
    await session.send("Input.dispatchMouseEvent", {
      ...base,
      button: "left",
      clickCount: 1,
      type: "mouseReleased",
    });
    return {
      alt: Boolean(alt),
      clickedAt: { x: Math.round(point.x), y: Math.round(point.y) },
      element: selector,
      fraction: { x, y },
    };
  } finally {
    session.close();
  }
};

const commandType = async (text) => {
  if (text === undefined) {
    die("type needs text. Focus the input first with eval.", { usage: USAGE });
  }
  const session = await openSession();
  try {
    await session.send("Input.insertText", { text });
    return { typed: text };
  } finally {
    session.close();
  }
};

const KEYS = {
  Enter: {
    code: "Enter",
    key: "Enter",
    nativeVirtualKeyCode: 36,
    text: "\r",
    unmodifiedText: "\r",
    windowsVirtualKeyCode: 13,
  },
  Escape: {
    code: "Escape",
    key: "Escape",
    nativeVirtualKeyCode: 53,
    windowsVirtualKeyCode: 27,
  },
};

const commandKey = async (name) => {
  const definition = KEYS[name];
  if (!definition) {
    die(`key must be one of ${Object.keys(KEYS).join(", ")}.`, {
      usage: USAGE,
    });
  }
  const session = await openSession();
  try {
    await session.send("Input.dispatchKeyEvent", {
      ...definition,
      type: "keyDown",
    });
    await session.send("Input.dispatchKeyEvent", {
      ...definition,
      type: "keyUp",
    });
    return { pressed: name };
  } finally {
    session.close();
  }
};

const SEED_EXPRESSION = `(async (pdfPath) => {
  const parsed = await window.desktop.openDocument(pdfPath);
  const recent = await window.desktop.listRecentDocuments();
  return {
    documentHash: parsed.metadata.documentHash,
    pageCount: parsed.metadata.pageCount,
    recent: recent.map((entry) => entry.fileName),
    title: parsed.metadata.title,
  };
})`;

const commandSeed = async (pdf) => {
  if (!pdf) {
    die("seed needs a PDF path.", { usage: USAGE });
  }
  const resolved = path.resolve(pdf);
  if (!fs.existsSync(resolved)) {
    die(`No such PDF: ${resolved}`);
  }
  const session = await openSession();
  try {
    return await session.evaluate(
      `(${SEED_EXPRESSION})(${JSON.stringify(resolved)})`
    );
  } finally {
    session.close();
  }
};

const COMMANDS = {
  cleanup: () => commandCleanup(),
  click: (options) => commandClick(options._[0]),
  "click-at": (options) =>
    commandClickAt(options._[0], options._[1], options._[2], options.alt),
  doctor: () => commandDoctor(),
  eval: (options) => commandEval(options._[0]),
  key: (options) => commandKey(options._[0]),
  launch: (options) => commandLaunch(options),
  seed: (options) => commandSeed(options._[0]),
  shot: (options) => commandShot(options._[0]),
  state: () => commandState(),
  stop: () => commandStop(),
  type: (options) => commandType(options._[0]),
  wait: (options) => commandWait(options._[0], options.timeout),
};

try {
  const [command, ...rest] = process.argv.slice(2);
  const options = parseArgs(rest);
  if (options.runId) {
    process.env.PDF_READER_VERIFY_RUN_ID = options.runId;
  }
  const handler = COMMANDS[command];
  if (!handler) {
    die(`Unknown or missing command "${command ?? ""}".`, { usage: USAGE });
  }
  const result = await handler(options);
  if (result !== undefined) {
    console.log(JSON.stringify(result, null, 2));
  }
  if (result?.ok === false) {
    process.exit(2);
  }
} catch (error) {
  die(error.message);
}
