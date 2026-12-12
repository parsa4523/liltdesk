import type { ChatMessagePart, ChatMessageRecord } from "./types/ai";

export type AssistantThreadPartLike =
  | { readonly type: "reasoning"; readonly text: string }
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "tool-call";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly args: Record<string, never>;
      readonly result?: unknown;
      readonly isError?: boolean;
    };

/**
 * Appends a reasoning delta chronologically to `parts`.
 * Merges into the trailing reasoning part if contiguous; otherwise starts a new
 * reasoning block right after whatever text or tool call preceded it.
 */
export const appendReasoningPart = (
  parts: readonly ChatMessagePart[],
  delta: string
): ChatMessagePart[] => {
  if (!delta) {
    return [...parts];
  }
  const last = parts.at(-1);
  if (last?.type === "reasoning") {
    return [
      ...parts.slice(0, -1),
      { text: `${last.text}${delta}`, type: "reasoning" },
    ];
  }
  return [...parts, { text: delta, type: "reasoning" }];
};

/**
 * Appends a text delta chronologically to `parts`.
 * Merges into the trailing text part if contiguous; otherwise starts a new
 * text block right after whatever reasoning or tool call preceded it.
 */
export const appendTextPart = (
  parts: readonly ChatMessagePart[],
  delta: string
): ChatMessagePart[] => {
  if (!delta) {
    return [...parts];
  }
  const last = parts.at(-1);
  if (last?.type === "text") {
    return [
      ...parts.slice(0, -1),
      { text: `${last.text}${delta}`, type: "text" },
    ];
  }
  return [...parts, { text: delta, type: "text" }];
};

/**
 * Appends a tool-call reference chronologically at the exact moment the tool
 * is invoked, avoiding duplicates if already recorded.
 */
export const appendToolCallPart = (
  parts: readonly ChatMessagePart[],
  toolCallId: string
): ChatMessagePart[] => {
  if (
    parts.some(
      (part) => part.type === "tool-call" && part.toolCallId === toolCallId
    )
  ) {
    return [...parts];
  }
  return [...parts, { toolCallId, type: "tool-call" }];
};

/**
 * Removes whitespace-only text/reasoning entries while preserving exact order.
 */
export const compactMessageParts = (
  parts: readonly ChatMessagePart[]
): ChatMessagePart[] =>
  parts.filter((part) => {
    if (part.type === "tool-call") {
      return true;
    }
    return part.text.trim().length > 0;
  });

const toToolCallPartLike = (
  tc: ChatMessageRecord["toolCalls"][number]
): AssistantThreadPartLike => ({
  args: tc.args as unknown as Record<string, never>,
  isError: tc.status === "error",
  result: tc.result,
  toolCallId: tc.toolCallId,
  toolName: tc.toolName,
  type: "tool-call",
});

/**
 * Converts a `ChatMessageRecord` into an interleaved chronological array of
 * `@assistant-ui/react` parts so reasoning, text, and tool calls appear in the
 * exact order they were invoked. Falls back cleanly for legacy messages.
 */
export const buildAssistantMessageParts = (
  message: ChatMessageRecord
): AssistantThreadPartLike[] => {
  const parts: AssistantThreadPartLike[] = [];

  if (message.parts && message.parts.length > 0) {
    const toolCallMap = new Map(
      message.toolCalls.map((tc) => [tc.toolCallId, tc])
    );
    const emittedToolIds = new Set<string>();

    for (const part of message.parts) {
      if (part.type === "reasoning") {
        if (part.text.trim().length > 0) {
          parts.push({ text: part.text, type: "reasoning" });
        }
      } else if (part.type === "text") {
        if (part.text.trim().length > 0) {
          parts.push({ text: part.text, type: "text" });
        }
      } else {
        const tc = toolCallMap.get(part.toolCallId);
        if (tc && !emittedToolIds.has(tc.toolCallId)) {
          emittedToolIds.add(tc.toolCallId);
          parts.push(toToolCallPartLike(tc));
        }
      }
    }

    for (const tc of message.toolCalls) {
      if (!emittedToolIds.has(tc.toolCallId)) {
        parts.push(toToolCallPartLike(tc));
      }
    }

    return parts;
  }

  if (message.reasoning && message.reasoning.trim().length > 0) {
    parts.push({
      text: message.reasoning,
      type: "reasoning",
    });
  }

  for (const tc of message.toolCalls) {
    parts.push(toToolCallPartLike(tc));
  }

  if (message.content.trim().length > 0) {
    parts.push({
      text: message.content,
      type: "text",
    });
  }

  return parts;
};
