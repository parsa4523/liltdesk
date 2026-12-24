import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import path from "node:path";

import { MakerDeb } from "@electron-forge/maker-deb";
import { MakerDMG } from "@electron-forge/maker-dmg";
import { MakerRpm } from "@electron-forge/maker-rpm";
import { MakerSquirrel } from "@electron-forge/maker-squirrel";
import { MakerZIP } from "@electron-forge/maker-zip";
import { AutoUnpackNativesPlugin } from "@electron-forge/plugin-auto-unpack-natives";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { VitePlugin } from "@electron-forge/plugin-vite";
import type { ForgeConfig } from "@electron-forge/shared-types";
import { FuseV1Options, FuseVersion } from "@electron/fuses";

const APP_DESCRIPTION =
  "AI-native, local-first PDF study workspace with synchronized TTS and concept canvas";
const APP_HOMEPAGE = "https://github.com/parsa4523/liltdesk";
const APP_AUTHOR = "Liltdesk Contributors";

/**
 * Main-process packages externalized in `vite.main.config.mts` (plus any
 * dynamically imported native addons). Because `@electron-forge/plugin-vite`
 * omits `node_modules` from the packaged bundle by default, we copy these
 * packages and their transitive runtime dependencies in `packageAfterCopy`.
 */
const EXTERNAL_MAIN_PACKAGES: readonly string[] = [
  "better-sqlite3",
  "docling.rs",
  "electron-log",
  "@huggingface/transformers",
  "pdfjs-dist",
];

interface PackageJsonShape {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

const resolvePackageRealDir = (
  packageName: string,
  fromDir: string
): string | null => {
  let currentDir = fromDir;
  const segments = packageName.split("/");

  for (;;) {
    const candidate = path.join(currentDir, "node_modules", ...segments);
    if (existsSync(path.join(candidate, "package.json"))) {
      return realpathSync(candidate);
    }
    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return null;
    }
    currentDir = parentDir;
  }
};

const readPackageJson = (pkgDir: string): PackageJsonShape => {
  const raw = readFileSync(path.join(pkgDir, "package.json"), "utf-8");
  return JSON.parse(raw) as PackageJsonShape;
};

const copyPackageDir = (srcRealDir: string, destDir: string): void => {
  mkdirSync(path.dirname(destDir), { recursive: true });
  cpSync(srcRealDir, destDir, {
    dereference: true,
    filter: (sourcePath) => {
      if (sourcePath === srcRealDir) {
        return true;
      }
      const relative = path.relative(srcRealDir, sourcePath);
      const [firstSegment] = relative.split(path.sep);
      return firstSegment !== "node_modules";
    },
    force: true,
    recursive: true,
  });
};

const pruneNonTargetNativeBinaries = (
  nodeModulesDir: string,
  platform: string,
  arch: string
): void => {
  // Prune other-OS / other-arch prebuilds in better-sqlite3
  const sqlitePrebuildsDir = path.join(
    nodeModulesDir,
    "better-sqlite3",
    "prebuilds"
  );
  if (existsSync(sqlitePrebuildsDir)) {
    for (const entry of readdirSync(sqlitePrebuildsDir)) {
      const keep =
        platform === "linux"
          ? entry === `linux-${arch}.node` || entry === `linuxmusl-${arch}.node`
          : entry === `${platform}-${arch}.node`;
      if (!keep) {
        rmSync(path.join(sqlitePrebuildsDir, entry), {
          force: true,
          recursive: true,
        });
      }
    }
  }

  // Prune other-OS / other-arch prebuilds in onnxruntime-node
  const ortBinRoot = path.join(nodeModulesDir, "onnxruntime-node", "bin");
  if (existsSync(ortBinRoot)) {
    for (const napiDirName of readdirSync(ortBinRoot)) {
      const napiDir = path.join(ortBinRoot, napiDirName);
      for (const platformDirName of readdirSync(napiDir)) {
        const platformDir = path.join(napiDir, platformDirName);
        if (platformDirName !== platform) {
          rmSync(platformDir, { force: true, recursive: true });
          continue;
        }
        for (const archDirName of readdirSync(platformDir)) {
          if (archDirName !== arch) {
            rmSync(path.join(platformDir, archDirName), {
              force: true,
              recursive: true,
            });
          }
        }
      }
    }
  }
};

const copyExternalRuntimeDependencies = (
  projectDir: string,
  buildPath: string,
  platform: string,
  arch: string
): void => {
  const destNodeModules = path.join(buildPath, "node_modules");
  mkdirSync(destNodeModules, { recursive: true });

  // Maps hoisted package name -> real source directory already copied to top-level
  const hoistedByName = new Map<string, string>();
  // Tracks (srcRealDir -> destDir) already processed
  const visitedDest = new Set<string>();

  interface CopyTask {
    fromDir: string;
    name: string;
    parentDestDir: string | null;
  }

  const queue: CopyTask[] = EXTERNAL_MAIN_PACKAGES.map((name) => ({
    fromDir: projectDir,
    name,
    parentDestDir: null,
  }));

  while (queue.length > 0) {
    const task = queue.shift();
    if (!task) {
      continue;
    }

    const srcRealDir = resolvePackageRealDir(task.name, task.fromDir);
    if (!srcRealDir) {
      continue;
    }

    const existingHoisted = hoistedByName.get(task.name);
    let destDir: string;
    if (existingHoisted === undefined) {
      hoistedByName.set(task.name, srcRealDir);
      destDir = path.join(destNodeModules, ...task.name.split("/"));
    } else if (existingHoisted === srcRealDir) {
      continue;
    } else if (task.parentDestDir) {
      destDir = path.join(
        task.parentDestDir,
        "node_modules",
        ...task.name.split("/")
      );
    } else {
      continue;
    }

    const visitKey = `${srcRealDir}::${destDir}`;
    if (visitedDest.has(visitKey)) {
      continue;
    }
    visitedDest.add(visitKey);

    copyPackageDir(srcRealDir, destDir);

    const pkg = readPackageJson(srcRealDir);
    const deps = {
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
    };
    for (const depName of Object.keys(deps)) {
      queue.push({
        fromDir: srcRealDir,
        name: depName,
        parentDestDir: destDir,
      });
    }
  }

  pruneNonTargetNativeBinaries(destNodeModules, platform, arch);
};

const osxSign = process.env.APPLE_IDENTITY
  ? { identity: process.env.APPLE_IDENTITY }
  : undefined;

const osxNotarize =
  process.env.APPLE_ID &&
  process.env.APPLE_PASSWORD &&
  process.env.APPLE_TEAM_ID
    ? {
        appleId: process.env.APPLE_ID,
        appleIdPassword: process.env.APPLE_PASSWORD,
        teamId: process.env.APPLE_TEAM_ID,
      }
    : undefined;

const windowsSigningConfig = process.env.WINDOWS_CERTIFICATE_FILE
  ? {
      certificateFile: process.env.WINDOWS_CERTIFICATE_FILE,
      certificatePassword: process.env.WINDOWS_CERTIFICATE_PASSWORD,
    }
  : {};

const ROOT_DIR = import.meta.dirname;
const ICON_PNG = path.resolve(ROOT_DIR, "resources", "icon.png");
const ICON_ICNS = path.resolve(ROOT_DIR, "resources", "icon.icns");
const ICON_ICO = path.resolve(ROOT_DIR, "resources", "icon.ico");
const ICON_BASE = path.resolve(ROOT_DIR, "resources", "icon");

const extraResource = [
  path.resolve(ROOT_DIR, "drizzle"),
  ICON_PNG,
  ...(process.platform === "darwin"
    ? [
        path.resolve(
          ROOT_DIR,
          "src",
          "main",
          "ocr",
          "apple-vision-helper.swift"
        ),
        path.resolve(
          ROOT_DIR,
          "src",
          "main",
          "tts",
          "providers",
          "avspeech-helper.swift"
        ),
      ]
    : []),
];

const config: ForgeConfig = {
  hooks: {
    packageAfterCopy: (
      _forgeConfig,
      buildPath,
      _electronVersion,
      platform,
      arch
    ) => {
      copyExternalRuntimeDependencies(
        import.meta.dirname,
        buildPath,
        platform,
        arch
      );
      return Promise.resolve();
    },
  },
  makers: [
    new MakerZIP({}, ["darwin", "win32", "linux"]),
    new MakerDMG(
      {
        icon: ICON_ICNS,
        name: "Liltdesk",
      },
      ["darwin"]
    ),
    new MakerSquirrel(
      {
        authors: APP_AUTHOR,
        description: APP_DESCRIPTION,
        exe: "liltdesk.exe",
        name: "liltdesk",
        setupExe: "Liltdesk-Setup.exe",
        setupIcon: ICON_ICO,
        ...windowsSigningConfig,
      },
      ["win32"]
    ),
    new MakerDeb(
      {
        options: {
          bin: "liltdesk",
          categories: ["Office", "Education", "Utility"],
          description: APP_DESCRIPTION,
          homepage: APP_HOMEPAGE,
          icon: ICON_PNG,
          maintainer: APP_AUTHOR,
          mimeType: ["application/pdf"],
          name: "liltdesk",
          productName: "Liltdesk",
        },
      },
      ["linux"]
    ),
    new MakerRpm(
      {
        options: {
          bin: "liltdesk",
          categories: ["Office", "Education", "Utility"],
          description: APP_DESCRIPTION,
          homepage: APP_HOMEPAGE,
          icon: ICON_PNG,
          license: "Apache-2.0",
          mimeType: ["application/pdf"],
          name: "liltdesk",
          productName: "Liltdesk",
        },
      },
      ["linux"]
    ),
  ],
  packagerConfig: {
    appBundleId: "com.liltdesk.app",
    appCategoryType: "public.app-category.productivity",
    asar: {
      unpack: "**/*.+(node|dylib|dll|so|so.*)",
    },
    executableName: "liltdesk",
    extraResource,
    icon: ICON_BASE,
    name: "Liltdesk",
    ...(osxSign ? { osxSign } : {}),
    ...(osxNotarize ? { osxNotarize } : {}),
  },
  plugins: [
    new AutoUnpackNativesPlugin({}),
    new VitePlugin({
      build: [
        {
          config: "vite.main.config.mts",
          entry: "src/main.ts",
          target: "main",
        },
        {
          config: "vite.preload.config.mts",
          entry: "src/preload.ts",
          target: "preload",
        },
      ],
      hotRestart: true,
      renderer: [
        {
          config: "vite.renderer.config.mts",
          name: "main_window",
        },
      ],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
  rebuildConfig: {
    onlyModules: [],
  },
};

export default config;
