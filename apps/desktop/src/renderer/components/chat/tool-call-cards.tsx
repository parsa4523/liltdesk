import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Eye,
  FileText,
  Highlighter,
  Layers,
  ListTree,
  Loader2,
  Navigation,
  Search,
  Sparkles,
  Volume2,
  Wrench,
} from "lucide-react";
import type { ComponentType } from "react";
import { useState } from "react";

import type {
  ChatToolCallState,
  SearchResultChunk,
} from "../../../shared/types/ai";
import type { AnnotationColor } from "../../../shared/types/document";
import { cn } from "../../lib/cn";
import { useCanvasStore } from "../../store/canvas-store";
import { useWorkspaceStore } from "../../store/workspace-store";

interface ToolVisualMeta {
  label: string;
  icon: ComponentType<{ className?: string }>;
}

const TOOL_METADATA: Record<string, ToolVisualMeta> = {
  canvas_create_from_mermaid: {
    icon: Sparkles,
    label: "Generate Canvas Diagram",
  },
  canvas_get_scene: {
    icon: Layers,
    label: "Inspect Concept Canvas",
  },
  canvas_upsert_elements: {
    icon: Layers,
    label: "Update Concept Canvas",
  },
  control_tts: {
    icon: Volume2,
    label: "Audio Playback Control",
  },
  create_pdf_annotation: {
    icon: Highlighter,
    label: "Create PDF Highlight",
  },
  get_document_outline: {
    icon: ListTree,
    label: "Read Document Outline",
  },
  get_reading_context: {
    icon: Compass,
    label: "Read Live Context",
  },
  inspect_page_visual: {
    icon: Eye,
    label: "Visual Page Inspection",
  },
  navigate_to_location: {
    icon: Navigation,
    label: "Navigate PDF",
  },
  read_pages: {
    icon: BookOpen,
    label: "Read Pages",
  },
  read_section: {
    icon: FileText,
    label: "Read Section",
  },
  search_document: {
    icon: Search,
    label: "Search Document",
  },
};

const ANNOTATION_DOT_CLASSES: Record<AnnotationColor, string> = {
  amber: "bg-amber-400",
  emerald: "bg-emerald-400",
  rose: "bg-rose-400",
  sky: "bg-sky-400",
  violet: "bg-violet-400",
};

const BASE64_DATA_URI_PREFIX = /^data:image\/[a-zA-Z0-9.+-]+;base64,/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value : undefined;

const extractStringArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
};

const isBase64ImageField = (key: string, value: unknown): value is string =>
  (key === "thumbnailPngBase64" ||
    key === "snapshotPngBase64" ||
    key === "pngBase64") &&
  typeof value === "string";

const sanitizeForInspector = (value: unknown): unknown => {
  if (typeof value === "string") {
    return value.length > 600
      ? `${value.slice(0, 200)}… [${value.length} chars truncated]`
      : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForInspector(item));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isBase64ImageField(k, v)
        ? `<base64 PNG image: ${v.length} chars>`
        : sanitizeForInspector(v);
    }
    return out;
  }
  return value;
};

const formatToolSubtitle = (
  toolName: string,
  args: Record<string, unknown>
): string | null => {
  switch (toolName) {
    case "search_document": {
      const query = asString(args.query);
      const mode = asString(args.mode);
      if (!query) {
        return null;
      }
      return mode ? `"${query}" (${mode})` : `"${query}"`;
    }
    case "read_pages": {
      const start = asNumber(args.startPage);
      const end = asNumber(args.endPage);
      if (start === undefined) {
        return null;
      }
      return end && end !== start ? `pp. ${start}–${end}` : `p. ${start}`;
    }
    case "read_section": {
      return asString(args.sectionId) ?? null;
    }
    case "inspect_page_visual":
    case "navigate_to_location":
    case "create_pdf_annotation": {
      const page = asNumber(args.pageNumber);
      return page === undefined ? null : `p. ${page}`;
    }
    case "control_tts": {
      return asString(args.action) ?? null;
    }
    case "canvas_create_from_mermaid":
    case "canvas_upsert_elements": {
      return asString(args.title) ?? null;
    }
    default: {
      return null;
    }
  }
};

const toImageDataUrl = (rawBase64: string): string => {
  if (BASE64_DATA_URI_PREFIX.test(rawBase64)) {
    return rawBase64;
  }
  return `data:image/png;base64,${rawBase64}`;
};

const extractSearchHits = (result: unknown): SearchResultChunk[] => {
  if (!isRecord(result) || !Array.isArray(result.results)) {
    return [];
  }
  const hits: SearchResultChunk[] = [];
  for (const item of result.results) {
    if (
      isRecord(item) &&
      typeof item.chunkId === "string" &&
      typeof item.pageStart === "number"
    ) {
      hits.push(item as unknown as SearchResultChunk);
    }
  }
  return hits;
};

const handleOpenCanvas = (): void => {
  const { preferredRevealMode } = useWorkspaceStore.getState().settings.canvas;
  useCanvasStore.getState().openCanvas(preferredRevealMode);
};

interface CanvasToolExtrasProps {
  toolCall: ChatToolCallState;
}

const CanvasToolExtras = ({ toolCall }: CanvasToolExtrasProps) => {
  const anchorPage = asNumber(toolCall.args.anchorPage);

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 px-2.5 pb-2">
      <button
        className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-200 transition-colors hover:bg-sky-500/25 hover:text-white"
        onClick={handleOpenCanvas}
        type="button"
      >
        <Layers className="h-3 w-3" />
        <span>Open Canvas ↗</span>
      </button>

      {anchorPage === undefined ? null : (
        <button
          className="inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-800/70 px-1.5 py-0.5 text-[11px] text-zinc-300 transition-colors hover:border-amber-500/50 hover:text-amber-200"
          onClick={() =>
            useWorkspaceStore.getState().navigateToLocation(anchorPage)
          }
          type="button"
        >
          <span>Anchored p. {anchorPage}</span>
        </button>
      )}
    </div>
  );
};

interface VisualInspectionExtrasProps {
  toolCall: ChatToolCallState;
}

const VisualInspectionExtras = ({ toolCall }: VisualInspectionExtrasProps) => {
  const result = isRecord(toolCall.result) ? toolCall.result : null;
  const pageNumber =
    asNumber(result?.pageNumber) ?? asNumber(toolCall.args.pageNumber);
  const thumbnailBase64 = asString(result?.thumbnailPngBase64);
  const warning = asString(result?.warning);

  if (!thumbnailBase64 && !warning) {
    return null;
  }

  return (
    <div className="space-y-1.5 px-2.5 pb-2">
      {warning ? (
        <p className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200">
          {warning}
        </p>
      ) : null}

      {thumbnailBase64 ? (
        <div className="relative overflow-hidden rounded-md border border-zinc-700/80 bg-zinc-950">
          <img
            alt={`PDF page ${pageNumber ?? ""} visual crop`}
            className="max-h-40 w-full object-contain"
            src={toImageDataUrl(thumbnailBase64)}
          />
          {pageNumber === undefined ? null : (
            <button
              className="absolute right-1.5 bottom-1.5 inline-flex items-center gap-1 rounded-full border border-zinc-600/80 bg-zinc-900/90 px-2 py-0.5 text-[10px] font-medium text-sky-200 shadow hover:border-sky-400 hover:text-white"
              onClick={() =>
                useWorkspaceStore.getState().navigateToLocation(pageNumber)
              }
              type="button"
            >
              <span>Jump to p. {pageNumber} ↗</span>
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
};

interface SearchHitsExtrasProps {
  toolCall: ChatToolCallState;
}

const SearchHitsExtras = ({ toolCall }: SearchHitsExtrasProps) => {
  const hits = extractSearchHits(toolCall.result);
  if (hits.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center gap-1 px-2.5 pb-2">
      {hits.slice(0, 8).map((hit) => (
        <button
          className="inline-flex items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-800/80 px-2 py-0.5 text-[10px] font-medium text-zinc-200 transition-colors hover:border-sky-500/50 hover:bg-sky-500/15 hover:text-sky-200"
          key={hit.chunkId}
          onClick={() =>
            useWorkspaceStore
              .getState()
              .navigateToLocation(hit.pageStart, hit.sentenceIds[0], true)
          }
          title={`${hit.sectionPath || "Passage"}: ${hit.text.slice(0, 140)}`}
          type="button"
        >
          <span>p. {hit.pageStart}</span>
          {hit.sectionPath ? (
            <span className="max-w-[90px] truncate text-zinc-400">
              · {hit.sectionPath}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
};

interface AnnotationToolExtrasProps {
  toolCall: ChatToolCallState;
}

const AnnotationToolExtras = ({ toolCall }: AnnotationToolExtrasProps) => {
  const result = isRecord(toolCall.result) ? toolCall.result : null;
  const annotation = isRecord(result?.annotation) ? result.annotation : null;
  const pageNumber =
    asNumber(annotation?.pageNumber) ?? asNumber(toolCall.args.pageNumber);
  const rawColor =
    asString(annotation?.color) ?? asString(toolCall.args.color) ?? "amber";
  const color: AnnotationColor =
    rawColor in ANNOTATION_DOT_CLASSES
      ? (rawColor as AnnotationColor)
      : "amber";
  const note = asString(annotation?.note) ?? asString(toolCall.args.note);
  const fromAnnotation = extractStringArray(annotation?.sentenceIds);
  const sentenceIds =
    fromAnnotation.length > 0
      ? fromAnnotation
      : extractStringArray(toolCall.args.sentenceIds);

  return (
    <div className="flex flex-wrap items-center gap-2 px-2.5 pb-2 text-[11px] text-zinc-300">
      <span className="inline-flex items-center gap-1.5">
        <span
          className={cn(
            "inline-block h-2.5 w-2.5 rounded-full",
            ANNOTATION_DOT_CLASSES[color]
          )}
        />
        <span className="text-zinc-400 capitalize">{color}</span>
      </span>

      {note ? (
        <span className="max-w-[180px] truncate text-zinc-300" title={note}>
          “{note}”
        </span>
      ) : null}

      {pageNumber === undefined ? null : (
        <button
          className="inline-flex items-center gap-1 rounded border border-zinc-700/80 bg-zinc-800/80 px-1.5 py-0.5 text-[10px] font-medium text-sky-200 hover:border-sky-500/50 hover:bg-sky-500/15"
          onClick={() =>
            useWorkspaceStore
              .getState()
              .navigateToLocation(pageNumber, sentenceIds[0], true)
          }
          type="button"
        >
          <span>Jump to p. {pageNumber} ↗</span>
        </button>
      )}
    </div>
  );
};

interface NavigateToolExtrasProps {
  toolCall: ChatToolCallState;
}

const NavigateToolExtras = ({ toolCall }: NavigateToolExtrasProps) => {
  const pageNumber = asNumber(toolCall.args.pageNumber);
  const sentenceId = asString(toolCall.args.sentenceId);
  if (pageNumber === undefined) {
    return null;
  }

  return (
    <div className="px-2.5 pb-2">
      <button
        className="inline-flex items-center gap-1 rounded border border-zinc-700/80 bg-zinc-800/80 px-2 py-0.5 text-[10px] font-medium text-sky-200 hover:border-sky-500/50 hover:bg-sky-500/15"
        onClick={() =>
          useWorkspaceStore
            .getState()
            .navigateToLocation(pageNumber, sentenceId, true)
        }
        type="button"
      >
        <span>Jump to p. {pageNumber} ↗</span>
      </button>
    </div>
  );
};

const ToolStatusBadge = ({
  status,
}: {
  status: ChatToolCallState["status"];
}) => {
  if (status === "running") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
        Running...
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
        <AlertCircle className="h-2.5 w-2.5" />
        Error
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
      <CheckCircle2 className="h-2.5 w-2.5" />
      Done
    </span>
  );
};

export interface ToolCallCardProps {
  toolCall: ChatToolCallState;
}

export const ToolCallCard = ({ toolCall }: ToolCallCardProps) => {
  const [expanded, setExpanded] = useState(false);

  const meta = TOOL_METADATA[toolCall.toolName] ?? {
    icon: Wrench,
    label: toolCall.toolName,
  };
  const Icon = meta.icon;
  const subtitle = formatToolSubtitle(toolCall.toolName, toolCall.args);

  const isCanvasWrite =
    toolCall.toolName === "canvas_create_from_mermaid" ||
    toolCall.toolName === "canvas_upsert_elements";

  return (
    <div className="my-1.5 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/80 text-xs">
      <button
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-zinc-800/60"
        onClick={() => setExpanded((prev) => !prev)}
        type="button"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
          )}
          <Icon className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          <span className="truncate font-medium text-zinc-200">
            {meta.label}
          </span>
          {subtitle ? (
            <span className="max-w-[160px] truncate text-[11px] text-zinc-400">
              {subtitle}
            </span>
          ) : null}
        </span>

        <span className="shrink-0">
          <ToolStatusBadge status={toolCall.status} />
        </span>
      </button>

      {isCanvasWrite ? <CanvasToolExtras toolCall={toolCall} /> : null}
      {toolCall.toolName === "inspect_page_visual" &&
      toolCall.status === "complete" ? (
        <VisualInspectionExtras toolCall={toolCall} />
      ) : null}
      {toolCall.toolName === "search_document" &&
      toolCall.status === "complete" ? (
        <SearchHitsExtras toolCall={toolCall} />
      ) : null}
      {toolCall.toolName === "create_pdf_annotation" ? (
        <AnnotationToolExtras toolCall={toolCall} />
      ) : null}
      {toolCall.toolName === "navigate_to_location" ? (
        <NavigateToolExtras toolCall={toolCall} />
      ) : null}

      {toolCall.error ? (
        <p className="px-2.5 pb-2 text-[11px] text-rose-300">
          {toolCall.error}
        </p>
      ) : null}

      {expanded ? (
        <div className="space-y-2 border-t border-zinc-800/90 bg-zinc-950/80 px-2.5 py-2 font-mono text-[10px] text-zinc-400">
          <div>
            <div className="mb-0.5 text-[9px] font-semibold tracking-wider text-zinc-500 uppercase">
              Arguments
            </div>
            <pre className="max-h-40 overflow-auto rounded bg-zinc-900/90 p-1.5 break-all whitespace-pre-wrap text-zinc-300">
              {JSON.stringify(sanitizeForInspector(toolCall.args), null, 2)}
            </pre>
          </div>
          {toolCall.result === undefined ? null : (
            <div>
              <div className="mb-0.5 text-[9px] font-semibold tracking-wider text-zinc-500 uppercase">
                Result
              </div>
              <pre className="max-h-48 overflow-auto rounded bg-zinc-900/90 p-1.5 break-all whitespace-pre-wrap text-zinc-300">
                {JSON.stringify(sanitizeForInspector(toolCall.result), null, 2)}
              </pre>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};

export interface ToolCallListProps {
  toolCalls: ChatToolCallState[];
}

export const ToolCallList = ({ toolCalls }: ToolCallListProps) => {
  if (toolCalls.length === 0) {
    return null;
  }
  return (
    <div className="my-1 space-y-1">
      {toolCalls.map((toolCall) => (
        <ToolCallCard key={toolCall.toolCallId} toolCall={toolCall} />
      ))}
    </div>
  );
};

const resolvePartStatus = (
  props: ToolCallMessagePartProps
): ChatToolCallState["status"] => {
  if (props.isError) {
    return "error";
  }
  if (props.result !== undefined || props.status.type === "complete") {
    return "complete";
  }
  return "running";
};

/**
 * Adapter component compatible with `@assistant-ui/react`'s
 * `<MessagePrimitive.Parts components={{ tools: { Fallback } }} />`.
 */
export const AssistantToolCallFallback = (props: ToolCallMessagePartProps) => {
  const args: Record<string, unknown> = isRecord(props.args) ? props.args : {};

  const toolCall: ChatToolCallState = {
    args,
    error: props.isError ? String(props.result ?? "Tool error") : undefined,
    result: props.result,
    status: resolvePartStatus(props),
    toolCallId: props.toolCallId,
    toolName: props.toolName,
  };

  return <ToolCallCard toolCall={toolCall} />;
};
