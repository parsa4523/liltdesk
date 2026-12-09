import {
  AlertTriangle,
  BookMarked,
  Check,
  Download,
  FileCode2,
  FileText,
  Image as ImageIcon,
  Loader2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import type { ExportFormat } from "../../../shared/types/settings";
import { cn } from "../../lib/cn";
import { useCanvasStore } from "../../store/canvas-store";
import { useChatStore } from "../../store/chat-store";
import { useWorkspaceStore } from "../../store/workspace-store";
import { Badge, Button, ModalDialog, ToggleSwitch } from "../ui/primitives";

interface FormatOption {
  id: ExportFormat;
  label: string;
  extension: string;
  description: string;
}

const FORMAT_OPTIONS: readonly FormatOption[] = [
  {
    description:
      "Clean Markdown document with metadata, highlights, margin notes, and chat transcript.",
    extension: ".md",
    id: "markdown",
    label: "Markdown",
  },
  {
    description:
      "Obsidian-ready note with YAML frontmatter, callout blocks, and structured citations.",
    extension: ".md",
    id: "obsidian",
    label: "Obsidian Vault Note",
  },
  {
    description:
      "High-resolution raster PNG snapshot of the active Concept Canvas board.",
    extension: ".png",
    id: "png",
    label: "Concept Canvas PNG",
  },
  {
    description:
      "Scalable vector SVG graphic of the active Concept Canvas board.",
    extension: ".svg",
    id: "svg",
    label: "Concept Canvas SVG",
  },
];

const PATH_SPLIT_REGEX = /[\\/]/u;

const formatByteSize = (bytes?: number): string => {
  if (!bytes || bytes <= 0) {
    return "";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const FormatIcon = ({ format }: { format: ExportFormat }) => {
  switch (format) {
    case "markdown": {
      return <FileText className="h-4 w-4 text-amber-400" />;
    }
    case "obsidian": {
      return <BookMarked className="h-4 w-4 text-violet-400" />;
    }
    case "png": {
      return <ImageIcon className="h-4 w-4 text-sky-400" />;
    }
    case "svg": {
      return <FileCode2 className="h-4 w-4 text-emerald-400" />;
    }
    default: {
      return null;
    }
  }
};

export const ExportDialog = () => {
  const open = useWorkspaceStore((s) => s.exportDialogOpen);
  const setOpen = useWorkspaceStore((s) => s.setExportDialogOpen);
  const document = useWorkspaceStore((s) => s.document);
  const annotations = useWorkspaceStore((s) => s.annotations);

  const messages = useChatStore((s) => s.messages);
  const canvasState = useCanvasStore((s) => s.canvasState);
  const canvasController = useCanvasStore((s) => s.controller);

  const [format, setFormat] = useState<ExportFormat>("markdown");
  const [includeAnnotations, setIncludeAnnotations] = useState(true);
  const [includeChatHistory, setIncludeChatHistory] = useState(true);
  const [includeCanvas, setIncludeCanvas] = useState(true);
  const [isExporting, setIsExporting] = useState(false);

  const activeBoardInfo = useMemo(() => {
    if (!canvasState) {
      return { boardName: "Main Concept Map", elementCount: 0 };
    }
    const activeBoard =
      canvasState.boards.find((b) => b.id === canvasState.activeBoardId) ??
      canvasState.boards[0];
    if (!activeBoard) {
      return { boardName: "Main Concept Map", elementCount: 0 };
    }
    let count = 0;
    for (const el of activeBoard.elements) {
      if (!el.isDeleted) {
        count += 1;
      }
    }
    return { boardName: activeBoard.name, elementCount: count };
  }, [canvasState]);

  const isCanvasImageExport = format === "png" || format === "svg";

  const handleExport = async () => {
    if (!document) {
      toast.error("Open a PDF document before exporting");
      return;
    }

    setIsExporting(true);
    try {
      let canvasSvgOrPngBase64: string | undefined;

      if (isCanvasImageExport) {
        const { controller } = useCanvasStore.getState();
        if (!controller) {
          toast.error(
            "Open the Concept Canvas first so it can be rendered for PNG/SVG export."
          );
          return;
        }
        const exported = await controller.exportImage(format);
        if (!exported) {
          toast.error(
            "Concept Canvas appears empty or could not be rendered to an image."
          );
          return;
        }
        canvasSvgOrPngBase64 = exported;
      }

      const result = await window.desktop.exportDocument({
        canvasSvgOrPngBase64,
        documentHash: document.metadata.documentHash,
        format,
        includeAnnotations: isCanvasImageExport ? false : includeAnnotations,
        includeCanvas: isCanvasImageExport ? true : includeCanvas,
        includeChatHistory: isCanvasImageExport ? false : includeChatHistory,
      });

      if (result.canceled) {
        return;
      }

      const sizeText = formatByteSize(result.bytesWritten);
      const fileLabel = result.outputPath
        ? (result.outputPath.split(PATH_SPLIT_REGEX).pop() ?? result.outputPath)
        : `export.${format}`;
      toast.success(
        sizeText
          ? `Exported ${fileLabel} (${sizeText})`
          : `Exported ${fileLabel}`
      );
      setOpen(false);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Export failed unexpectedly";
      toast.error(message);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <ModalDialog
      description={
        document
          ? `Export study artifacts for "${document.metadata.title}"`
          : "Export document notes, annotations, chat history, and concept canvas."
      }
      maxWidthClassName="max-w-xl"
      onOpenChange={setOpen}
      open={open}
      title="Export Notes & Canvas"
    >
      <div className="space-y-5 p-5">
        {/* Format selection */}
        <fieldset className="space-y-2">
          <legend className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
            Export Format
          </legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {FORMAT_OPTIONS.map((option) => {
              const selected = format === option.id;
              return (
                <button
                  aria-pressed={selected}
                  className={cn(
                    "flex cursor-pointer flex-col gap-1.5 rounded-xl border p-3 text-left transition-colors",
                    selected
                      ? "border-amber-400/60 bg-amber-400/10"
                      : "border-zinc-800 bg-zinc-900/50 hover:border-zinc-700 hover:bg-zinc-900"
                  )}
                  key={option.id}
                  onClick={() => setFormat(option.id)}
                  type="button"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FormatIcon format={option.id} />
                      <span className="text-xs font-semibold text-zinc-100">
                        {option.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge variant={selected ? "amber" : "default"}>
                        {option.extension}
                      </Badge>
                      {selected ? (
                        <Check className="h-3.5 w-3.5 text-amber-400" />
                      ) : null}
                    </div>
                  </div>
                  <p className="text-[11px] leading-relaxed text-zinc-400">
                    {option.description}
                  </p>
                </button>
              );
            })}
          </div>
        </fieldset>

        {/* Content inclusion toggles or canvas status */}
        {isCanvasImageExport ? (
          <div className="space-y-2 rounded-xl border border-zinc-800/90 bg-zinc-900/45 p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-200">
                Active Board: {activeBoardInfo.boardName}
              </span>
              <Badge variant="default">
                {activeBoardInfo.elementCount} element
                {activeBoardInfo.elementCount === 1 ? "" : "s"}
              </Badge>
            </div>
            {canvasController ? (
              <p className="text-[11px] text-zinc-400">
                Exports the active board directly from the live Concept Canvas
                scene.
              </p>
            ) : (
              <div className="flex items-start gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 p-2.5 text-[11px] text-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  The Concept Canvas is currently hidden. Open the canvas first
                  (⌘⇧C) so Excalidraw can render the {format.toUpperCase()}{" "}
                  snapshot.
                </span>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3 rounded-xl border border-zinc-800/90 bg-zinc-900/45 p-3.5">
            <div className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
              Included Sections
            </div>

            <ToggleSwitch
              checked={includeAnnotations}
              description={`${annotations.length} saved highlight${annotations.length === 1 ? "" : "s"} and margin notes`}
              id="export-include-annotations"
              label="Include annotations & highlights"
              onCheckedChange={setIncludeAnnotations}
            />

            <ToggleSwitch
              checked={includeChatHistory}
              description={`${messages.length} message${messages.length === 1 ? "" : "s"} in the active AI conversation`}
              id="export-include-chat"
              label="Include AI chat transcript"
              onCheckedChange={setIncludeChatHistory}
            />

            <ToggleSwitch
              checked={includeCanvas}
              description={`Structured summary of "${activeBoardInfo.boardName}" (${activeBoardInfo.elementCount} elements)`}
              id="export-include-canvas"
              label="Include Concept Canvas summary"
              onCheckedChange={setIncludeCanvas}
            />
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2 border-t border-zinc-800/90 pt-4">
          <Button
            disabled={isExporting}
            onClick={() => setOpen(false)}
            size="md"
            variant="ghost"
          >
            Cancel
          </Button>
          <Button
            disabled={!document || isExporting}
            onClick={() => {
              handleExport();
            }}
            size="md"
            variant="primary"
          >
            {isExporting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            Export {format.toUpperCase()}
          </Button>
        </div>
      </div>
    </ModalDialog>
  );
};
