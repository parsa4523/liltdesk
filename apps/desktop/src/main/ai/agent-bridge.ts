import { randomUUID } from "node:crypto";

import type { AgentUiCommand } from "../../shared/ipc";

const DEFAULT_BRIDGE_TIMEOUT_MS = 15_000;

export interface AgentUiBridgeReply {
  ok: boolean;
  data?: unknown;
  error?: string;
}

export type AgentUiCommandSender = (command: AgentUiCommand) => void;

export type AgentUiCommandInput = AgentUiCommand extends infer Command
  ? Command extends AgentUiCommand
    ? Omit<Command, "correlationId">
    : never
  : never;

export interface SendUiCommandOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
}

export class AgentUiBridge {
  private sender: AgentUiCommandSender | null;
  private readonly defaultTimeoutMs: number;
  private readonly pending = new Map<string, PendingCommand>();

  constructor(
    sender?: AgentUiCommandSender | null,
    defaultTimeoutMs = DEFAULT_BRIDGE_TIMEOUT_MS
  ) {
    this.sender = sender ?? null;
    this.defaultTimeoutMs = defaultTimeoutMs;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  setSender(sender: AgentUiCommandSender | null): void {
    this.sender = sender;
  }

  sendCommand<T = unknown>(
    input: AgentUiCommandInput,
    options: SendUiCommandOptions = {}
  ): Promise<T> {
    if (!this.sender) {
      return Promise.reject(
        new Error("Renderer UI bridge is not connected to a window.")
      );
    }

    if (options.signal?.aborted) {
      return Promise.reject(
        new Error(`UI command "${input.type}" was aborted before dispatch.`)
      );
    }

    const correlationId = randomUUID();
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const command = {
      ...input,
      correlationId,
    } as AgentUiCommand;

    const { promise, reject, resolve } = Promise.withResolvers<T>();

    const cleanupAndRemove = (): PendingCommand | undefined => {
      const entry = this.pending.get(correlationId);
      if (!entry) {
        return undefined;
      }
      clearTimeout(entry.timer);
      entry.cleanupAbort?.();
      this.pending.delete(correlationId);
      return entry;
    };

    const timer = setTimeout(() => {
      cleanupAndRemove();
      reject(
        new Error(
          `Timed out waiting for renderer reply to "${input.type}" after ${timeoutMs}ms.`
        )
      );
    }, timeoutMs);

    let cleanupAbort: (() => void) | undefined;
    if (options.signal) {
      const onAbort = (): void => {
        cleanupAndRemove();
        reject(new Error(`UI command "${input.type}" was aborted.`));
      };
      options.signal.addEventListener("abort", onAbort, { once: true });
      cleanupAbort = () => {
        options.signal?.removeEventListener("abort", onAbort);
      };
    }

    this.pending.set(correlationId, {
      cleanupAbort,
      reject,
      resolve: resolve as (value: unknown) => void,
      timer,
    });

    try {
      this.sender(command);
    } catch (error) {
      cleanupAndRemove();
      reject(
        error instanceof Error
          ? error
          : new Error(`Failed to dispatch UI command "${input.type}".`)
      );
    }

    return promise;
  }

  replyAgentCommand(
    correlationId: string,
    payload: AgentUiBridgeReply
  ): boolean {
    const entry = this.pending.get(correlationId);
    if (!entry) {
      return false;
    }

    clearTimeout(entry.timer);
    entry.cleanupAbort?.();
    this.pending.delete(correlationId);

    if (payload.ok) {
      entry.resolve(payload.data);
    } else {
      entry.reject(
        new Error(payload.error ?? "Renderer rejected agent UI command.")
      );
    }
    return true;
  }

  cancelAll(reason = "Agent UI bridge closed."): void {
    for (const [correlationId, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.cleanupAbort?.();
      this.pending.delete(correlationId);
      entry.reject(new Error(reason));
    }
  }
}
