import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import {
  ArrowUpRight,
  BookOpen,
  Compass,
  Eye,
  FileText,
  Highlighter,
  Layers,
  ListTree,
  Navigation,
  Search,
  Sparkles,
  Volume2,
  Wrench,
} from "lucide-react";
import type { ComponentType } from "react";

import { ToolCallBlock } from "@/components/ui/tool-call-block";
import type { ToolBlockStatus } from "@/components/ui/tool-call-block";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/store/canvas-store";
import { useWorkspaceStore } from "@/store/workspace-store";

import type {
  ChatToolCallState,
  SearchResultChunk,
} from "../../../shared/types/ai";
import type { AnnotationColor } from "../../../shared/types/document";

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
    label: "Scanning Document Outline",
  },
  get_reading_context: {
    icon: Compass,
    label: "Reading Live Context",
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
    label: "Reading Pages",
  },
  read_section: {
    icon: FileText,
    label: "Reading Section",
  },
  search_document: {
    icon: Search,
    label: "Searching Document",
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
      if (!query) {
        return null;
      }
      return `"${query}"`;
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

const CanvasToolExtras = ({ toolCall }: { toolCall: ChatToolCallState }) => {
  const anchorPage = asNumber(toolCall.args.anchorPage);

  return (
    <div className="flex flex-wrap items-center gap-1.5 pl-7">
      <button
        className="text-foreground/90 inline-flex cursor-pointer items-center gap-1 rounded-full bg-white/[0.08] px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-white/[0.14]"
        onClick={handleOpenCanvas}
        type="button"
      >
        <Layers className="size-3" />
        <span>Open Canvas</span>
        <ArrowUpRight className="text-muted-foreground size-3" />
      </button>

      {anchorPage === undefined ? null : (
        <button
          className="text-muted-foreground hover:text-foreground inline-flex cursor-pointer items-center gap-1 rounded-full bg-white/[0.05] px-2 py-0.5 text-[11px] transition-colors hover:bg-white/[0.1]"
          onClick={() =>
            useWorkspaceStore.getState().navigateToLocation(anchorPage)
          }
          type="button"
        >
          <span>p. {anchorPage}</span>
        </button>
      )}
    </div>
  );
};

const VisualInspectionExtras = ({
  toolCall,
}: {
  toolCall: ChatToolCallState;
}) => {
  const result = isRecord(toolCall.result) ? toolCall.result : null;
  const pageNumber =
    asNumber(result?.pageNumber) ?? asNumber(toolCall.args.pageNumber);
  const thumbnailBase64 = asString(result?.thumbnailPngBase64);
  const warning = asString(result?.warning);

  if (!thumbnailBase64 && !warning) {
    return null;
  }

  return (
    <div className="space-y-1.5 pl-7">
      {warning ? (
        <p className="bg-warning/10 text-warning rounded-lg px-2.5 py-1.5 text-[11px]">
          {warning}
        </p>
      ) : null}

      {thumbnailBase64 ? (
        <div className="relative overflow-hidden rounded-xl border border-white/[0.08] bg-black/40">
          <img
            alt={`PDF page ${pageNumber ?? ""} visual crop`}
            className="max-h-36 w-full object-contain"
            src={toImageDataUrl(thumbnailBase64)}
          />
          {pageNumber === undefined ? null : (
            <button
              className="text-foreground absolute right-2 bottom-2 inline-flex cursor-pointer items-center gap-1 rounded-full bg-black/75 px-2.5 py-0.5 text-[10px] font-medium backdrop-blur-md transition-colors hover:bg-black/90"
              onClick={() =>
                useWorkspaceStore.getState().navigateToLocation(pageNumber)
              }
              type="button"
            >
              <span>p. {pageNumber}</span>
              <ArrowUpRight className="size-2.5" />
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
};

const SearchHitsExtras = ({ toolCall }: { toolCall: ChatToolCallState }) => {
  const hits = extractSearchHits(toolCall.result);
  if (hits.length === 0) {
    return null;
  }

  return (
    <div className="ml-2.5 flex flex-wrap items-center gap-1.5 border-l border-white/[0.08] pl-3">
      {hits.slice(0, 6).map((hit) => (
        <button
          className="text-foreground/85 hover:text-foreground inline-flex cursor-pointer items-center gap-1 rounded-md bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-white/[0.12]"
          key={hit.chunkId}
          onClick={() =>
            useWorkspaceStore
              .getState()
              .navigateToLocation(hit.pageStart, hit.sentenceIds[0], true)
          }
          title={`${hit.sectionPath || "Passage"}: ${hit.text.slice(0, 140)}`}
          type="button"
        >
          <span className="text-muted-foreground font-mono text-[10px]">
            p.{hit.pageStart}
          </span>
          {hit.sectionPath ? (
            <span className="max-w-[110px] truncate">{hit.sectionPath}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
};

const AnnotationToolExtras = ({
  toolCall,
}: {
  toolCall: ChatToolCallState;
}) => {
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
    <div className="text-muted-foreground flex flex-wrap items-center gap-2 pl-7 text-[11px]">
      <span className="inline-flex items-center gap-1.5">
        <span
          className={cn(
            "inline-block size-2 rounded-full",
            ANNOTATION_DOT_CLASSES[color]
          )}
        />
        <span className="capitalize">{color}</span>
      </span>

      {note ? (
        <span
          className="text-foreground/80 max-w-[160px] truncate"
          title={note}
        >
          “{note}”
        </span>
      ) : null}

      {pageNumber === undefined ? null : (
        <button
          className="text-foreground/85 inline-flex cursor-pointer items-center gap-0.5 rounded-md bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium transition-colors hover:bg-white/[0.12]"
          onClick={() =>
            useWorkspaceStore
              .getState()
              .navigateToLocation(pageNumber, sentenceIds[0], true)
          }
          type="button"
        >
          <span>p. {pageNumber}</span>
          <ArrowUpRight className="size-2.5" />
        </button>
      )}
    </div>
  );
};

const NavigateToolExtras = ({ toolCall }: { toolCall: ChatToolCallState }) => {
  const pageNumber = asNumber(toolCall.args.pageNumber);
  const sentenceId = asString(toolCall.args.sentenceId);
  if (pageNumber === undefined) {
    return null;
  }

  return (
    <div className="pl-7">
      <button
        className="text-foreground/85 inline-flex cursor-pointer items-center gap-1 rounded-md bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium transition-colors hover:bg-white/[0.12]"
        onClick={() =>
          useWorkspaceStore
            .getState()
            .navigateToLocation(pageNumber, sentenceId, true)
        }
        type="button"
      >
        <span>Jump to p. {pageNumber}</span>
        <ArrowUpRight className="size-2.5" />
      </button>
    </div>
  );
};

const mapToBlockStatus = (
  status: ChatToolCallState["status"]
): ToolBlockStatus => {
  if (status === "running") {
    return "running";
  }
  if (status === "error") {
    return "error";
  }
  return "success";
};

export interface ToolCallCardProps {
  toolCall: ChatToolCallState;
}

export const ToolCallCard = ({ toolCall }: ToolCallCardProps) => {
  const meta = TOOL_METADATA[toolCall.toolName] ?? {
    icon: Wrench,
    label: toolCall.toolName,
  };
  const subtitle = formatToolSubtitle(toolCall.toolName, toolCall.args);

  const isCanvasWrite =
    toolCall.toolName === "canvas_create_from_mermaid" ||
    toolCall.toolName === "canvas_upsert_elements";

  let extras = null;
  if (isCanvasWrite) {
    extras = <CanvasToolExtras toolCall={toolCall} />;
  } else if (
    toolCall.toolName === "inspect_page_visual" &&
    toolCall.status === "complete"
  ) {
    extras = <VisualInspectionExtras toolCall={toolCall} />;
  } else if (
    toolCall.toolName === "search_document" &&
    toolCall.status === "complete"
  ) {
    extras = <SearchHitsExtras toolCall={toolCall} />;
  } else if (toolCall.toolName === "create_pdf_annotation") {
    extras = <AnnotationToolExtras toolCall={toolCall} />;
  } else if (toolCall.toolName === "navigate_to_location") {
    extras = <NavigateToolExtras toolCall={toolCall} />;
  }

  return (
    <ToolCallBlock
      args={sanitizeForInspector(toolCall.args) as Record<string, unknown>}
      error={toolCall.error}
      extras={extras}
      icon={meta.icon}
      id={toolCall.toolCallId}
      label={meta.label}
      result={
        toolCall.result === undefined
          ? undefined
          : sanitizeForInspector(toolCall.result)
      }
      status={mapToBlockStatus(toolCall.status)}
      subtitle={subtitle}
    />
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
 * Adapter compatible with `@assistant-ui/react`'s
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
