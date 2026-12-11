import { useVirtualizer } from "@tanstack/react-virtual";
import {
  BookOpen,
  FileText,
  FolderOpen,
  Loader2,
  Play,
  ScanText,
  Sparkles,
  Upload,
} from "lucide-react";
import {
  GlobalWorkerOptions,
  getDocument,
  RenderingCancelledException,
  TextLayer,
} from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent } from "react";
import { toast } from "sonner";

import type {
  AnnotationColor,
  NormalizedRect,
  PageRecord,
  PdfAnnotation,
  RecentDocument,
  SentenceSpan,
} from "../../../shared/types/document";
import { cn } from "../../lib/cn";
import { useChatStore } from "../../store/chat-store";
import { useTtsStore } from "../../store/tts-store";
import { useWorkspaceStore } from "../../store/workspace-store";
import type {
  PdfViewportController,
  UserTextSelection,
} from "../../store/workspace-store";
import {
  ANNOTATION_COLOR_STYLES,
  ANNOTATION_COLORS,
} from "./annotation-styles";
import { FollowAudioPill } from "./follow-audio-pill";
import { PdfOverlayLayer } from "./pdf-overlay-layer";

import "./pdf-text-layer.css";

GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

export interface PdfViewportProps {
  className?: string;
  onOpenFilePath?: (filePath: string) => void | Promise<void>;
  onOpenFilePicker?: () => void | Promise<void>;
}

interface PageDimensions {
  height: number;
  width: number;
}

interface FloatingSelectionState {
  anchorX: number;
  anchorY: number;
  selection: UserTextSelection;
}

const DEFAULT_PAGE_WIDTH = 612;
const DEFAULT_PAGE_HEIGHT = 792;
const PAGE_GAP_PX = 20;
const VIEWPORT_PADDING_Y = 24;
const OCR_CAPTURE_SCALE = 2;
const VISUAL_CAPTURE_SCALE = 2;
const COMFORT_BAND_TOP_RATIO = 0.25;
const COMFORT_BAND_BOTTOM_RATIO = 0.55;
const COMFORT_TARGET_RATIO = 0.38;
const MAX_DEVICE_PIXEL_RATIO = 2.5;
const PNG_DATA_URL_PREFIX = "data:image/png;base64,";
const PDF_FILE_RE = /\.pdf$/iu;
const WHITESPACE_COLLAPSE_RE = /\s+/gu;

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

const getBasePageDimensions = (
  pageRecord: PageRecord | undefined
): PageDimensions => {
  if (!pageRecord) {
    return { height: DEFAULT_PAGE_HEIGHT, width: DEFAULT_PAGE_WIDTH };
  }
  const rotated = Math.abs(pageRecord.rotation) % 180 !== 0;
  const width = rotated ? pageRecord.height : pageRecord.width;
  const height = rotated ? pageRecord.width : pageRecord.height;
  return {
    height: height > 0 ? height : DEFAULT_PAGE_HEIGHT,
    width: width > 0 ? width : DEFAULT_PAGE_WIDTH,
  };
};

const SELECTION_HIT_TOLERANCE = 0.006;

const rectsIntersect = (
  a: NormalizedRect,
  b: NormalizedRect,
  pad = 0
): boolean =>
  a.x - pad < b.x + b.w &&
  a.x + a.w + pad > b.x &&
  a.y - pad < b.y + b.h &&
  a.y + a.h + pad > b.y;

const findOverlappingSentenceIds = (
  sentences: readonly SentenceSpan[],
  selectionRects: readonly NormalizedRect[],
  selectedText?: string
): string[] => {
  const matched: string[] = [];
  for (const sentence of sentences) {
    let overlaps = false;
    for (const sRect of sentence.rects) {
      for (const selRect of selectionRects) {
        if (rectsIntersect(sRect, selRect, SELECTION_HIT_TOLERANCE)) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) {
        break;
      }
    }
    if (overlaps) {
      matched.push(sentence.id);
    }
  }

  if (matched.length > 0 || sentences.length === 0) {
    return matched;
  }

  // Fallback 1: text substring match on the same page
  const normalizedSelected = (selectedText ?? "")
    .toLowerCase()
    .replaceAll(WHITESPACE_COLLAPSE_RE, " ")
    .trim();
  if (normalizedSelected.length >= 4) {
    const snippet = normalizedSelected.slice(0, 40);
    const byText = sentences.find((s) =>
      s.rawText
        .toLowerCase()
        .replaceAll(WHITESPACE_COLLAPSE_RE, " ")
        .includes(snippet)
    );
    if (byText) {
      return [byText.id];
    }
  }

  // Fallback 2: vertically closest sentence on the page
  const [firstSel] = selectionRects;
  if (!firstSel) {
    return [];
  }
  const selCenterY = firstSel.y + firstSel.h / 2;
  let closestId: string | null = null;
  let closestDist = Number.POSITIVE_INFINITY;
  for (const sentence of sentences) {
    const [sRect] = sentence.rects;
    if (!sRect) {
      continue;
    }
    const dist = Math.abs(sRect.y + sRect.h / 2 - selCenterY);
    if (dist < closestDist) {
      closestDist = dist;
      closestId = sentence.id;
    }
  }
  return closestId ? [closestId] : [];
};

const canvasToPngBytes = (canvas: HTMLCanvasElement): Uint8Array => {
  const dataUrl = canvas.toDataURL("image/png");
  const base64 = dataUrl.startsWith(PNG_DATA_URL_PREFIX)
    ? dataUrl.slice(PNG_DATA_URL_PREFIX.length)
    : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.codePointAt(i) ?? 0;
  }
  return bytes;
};

const renderPageToOffscreenCanvas = async (
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  scale: number
): Promise<HTMLCanvasElement> => {
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const renderTask = page.render({ canvas, viewport });
  await renderTask.promise;
  return canvas;
};

const cropCanvasToRegion = (
  sourceCanvas: HTMLCanvasElement,
  regionBbox: NormalizedRect
): HTMLCanvasElement => {
  const sx = Math.floor(clamp01(regionBbox.x) * sourceCanvas.width);
  const sy = Math.floor(clamp01(regionBbox.y) * sourceCanvas.height);
  const sw = Math.max(
    1,
    Math.min(
      sourceCanvas.width - sx,
      Math.ceil(clamp01(regionBbox.w) * sourceCanvas.width)
    )
  );
  const sh = Math.max(
    1,
    Math.min(
      sourceCanvas.height - sy,
      Math.ceil(clamp01(regionBbox.h) * sourceCanvas.height)
    )
  );

  const cropped = document.createElement("canvas");
  cropped.width = sw;
  cropped.height = sh;
  const ctx = cropped.getContext("2d");
  if (!ctx) {
    throw new Error("Failed to acquire 2D canvas context for visual crop.");
  }
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return cropped;
};

const isRenderingCancelled = (error: unknown): boolean =>
  error instanceof RenderingCancelledException ||
  (error instanceof Error &&
    (error.name === "RenderingCancelledException" ||
      error.name === "AbortException"));

const isEditableElement = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
};

const computeSelectionPopoverAnchor = (
  rangeBounds: DOMRect,
  viewportBounds: DOMRect
): { anchorX: number; anchorY: number } => {
  const anchorX = Math.max(
    140,
    Math.min(
      viewportBounds.width - 140,
      rangeBounds.left + rangeBounds.width / 2 - viewportBounds.left
    )
  );
  const aboveY = rangeBounds.top - viewportBounds.top - 48;
  const belowY = rangeBounds.bottom - viewportBounds.top + 10;
  const anchorY =
    aboveY >= 12
      ? aboveY
      : Math.min(Math.max(12, viewportBounds.height - 56), belowY);
  return { anchorX, anchorY };
};

const normalizeRangeRects = (
  clientRects: readonly DOMRect[],
  pageBounds: DOMRect
): NormalizedRect[] => {
  const normalizedRects: NormalizedRect[] = [];
  for (const rect of clientRects) {
    if (rect.width < 1 || rect.height < 1) {
      continue;
    }
    const left = clamp01((rect.left - pageBounds.left) / pageBounds.width);
    const top = clamp01((rect.top - pageBounds.top) / pageBounds.height);
    const right = clamp01((rect.right - pageBounds.left) / pageBounds.width);
    const bottom = clamp01((rect.bottom - pageBounds.top) / pageBounds.height);
    if (right - left > 0.001 && bottom - top > 0.001) {
      normalizedRects.push({
        h: bottom - top,
        w: right - left,
        x: left,
        y: top,
      });
    }
  }
  return normalizedRects;
};

const extractSelectionFromDom = (
  viewportEl: HTMLElement,
  sentencesByPage: ReadonlyMap<number, SentenceSpan[]>
): FloatingSelectionState | null => {
  const domSelection = window.getSelection();
  if (
    !domSelection ||
    domSelection.isCollapsed ||
    domSelection.rangeCount === 0
  ) {
    return null;
  }

  const selectedText = domSelection.toString().trim();
  if (!selectedText) {
    return null;
  }

  const range = domSelection.getRangeAt(0);
  const anchorNode = range.commonAncestorContainer;
  const anchorEl =
    anchorNode instanceof HTMLElement ? anchorNode : anchorNode.parentElement;
  if (!anchorEl || !viewportEl.contains(anchorEl)) {
    return null;
  }

  const pageEl = anchorEl.closest<HTMLElement>("[data-pdf-page-number]");
  if (!pageEl) {
    return null;
  }

  const pageNumber = Number(pageEl.dataset.pdfPageNumber);
  if (!Number.isInteger(pageNumber) || pageNumber < 1) {
    return null;
  }

  const pageBounds = pageEl.getBoundingClientRect();
  if (pageBounds.width <= 0 || pageBounds.height <= 0) {
    return null;
  }

  const normalizedRects = normalizeRangeRects(
    [...range.getClientRects()],
    pageBounds
  );
  if (normalizedRects.length === 0) {
    return null;
  }

  const { anchorX, anchorY } = computeSelectionPopoverAnchor(
    range.getBoundingClientRect(),
    viewportEl.getBoundingClientRect()
  );

  const pageSentences = sentencesByPage.get(pageNumber) ?? [];
  const sentenceIds = findOverlappingSentenceIds(
    pageSentences,
    normalizedRects,
    selectedText
  );

  return {
    anchorX,
    anchorY,
    selection: {
      pageNumber,
      rects: normalizedRects,
      selectedText,
      sentenceIds,
    },
  };
};

interface EmptyViewportStateProps {
  isOpening: boolean;
  onOpenFilePath?: (filePath: string) => void | Promise<void>;
  onOpenFilePicker: () => void | Promise<void>;
  recentDocuments: readonly RecentDocument[];
}

const EmptyViewportState = ({
  isOpening,
  onOpenFilePath,
  onOpenFilePicker,
  recentDocuments,
}: EmptyViewportStateProps) => {
  const [isDragging, setIsDragging] = useState(false);

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!isDragging) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    if (event.currentTarget === event.target) {
      setIsDragging(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setIsDragging(false);

    const files = [...event.dataTransfer.files];
    const pdfFile = files.find(
      (file) => file.type === "application/pdf" || PDF_FILE_RE.test(file.name)
    );
    if (!pdfFile) {
      toast.error("Please drop a PDF file.");
      return;
    }

    const fileWithPath = pdfFile as File & { path?: string };
    if (fileWithPath.path && onOpenFilePath) {
      void onOpenFilePath(fileWithPath.path);
      return;
    }

    void onOpenFilePicker();
  };

  return (
    <div
      className="paper-scroll flex h-full w-full flex-col items-center justify-center overflow-y-auto bg-[#f4f4f2] px-6 py-10 text-zinc-900"
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <div className="w-full max-w-lg space-y-6">
        <div
          className={cn(
            "flex flex-col items-center rounded-2xl border border-dashed px-8 py-11 text-center transition-all duration-150",
            isDragging
              ? "border-zinc-900 bg-white shadow-lg"
              : "border-zinc-300/90 bg-white/80 shadow-xs"
          )}
        >
          <div className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-zinc-900/[0.06] text-zinc-800">
            {isDragging ? (
              <Upload className="size-5" />
            ) : (
              <BookOpen className="size-5" />
            )}
          </div>
          <h1 className="text-[17px] font-semibold tracking-tight text-zinc-900">
            Open a document to begin
          </h1>
          <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-zinc-500">
            Read papers and books with synchronized audio playback,
            page-grounded AI companion, and interactive concept mapping.
          </p>

          <button
            className="mt-5 inline-flex cursor-pointer items-center gap-2 rounded-full bg-zinc-900 px-5 py-2 text-xs font-medium text-white shadow-sm transition-[background-color,transform] duration-150 hover:bg-zinc-800 active:scale-[0.97] disabled:opacity-60"
            disabled={isOpening}
            onClick={() => {
              void onOpenFilePicker();
            }}
            type="button"
          >
            {isOpening ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <FolderOpen className="size-3.5" />
            )}
            <span>{isOpening ? "Opening PDF…" : "Open PDF"}</span>
          </button>

          <p className="mt-3 text-[11px] text-zinc-400">
            or drop a <span className="font-mono text-zinc-500">.pdf</span> file
            anywhere here
          </p>
        </div>

        {recentDocuments.length > 0 ? (
          <div className="space-y-2">
            <h2 className="px-1 text-[11px] font-medium tracking-wider text-zinc-400 uppercase">
              Recent Documents
            </h2>
            <div className="divide-y divide-black/[0.05] overflow-hidden rounded-2xl bg-white shadow-xs ring-1 ring-black/[0.05]">
              {recentDocuments.slice(0, 6).map((doc) => (
                <button
                  className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-zinc-50"
                  key={doc.documentHash}
                  onClick={() => {
                    void onOpenFilePath?.(doc.filePath);
                  }}
                  type="button"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-zinc-900/[0.05] text-zinc-500">
                      <FileText className="size-3.5" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-zinc-900">
                        {doc.title}
                      </p>
                      <p className="truncate text-[11px] text-zinc-400">
                        {doc.author ?? doc.fileName}
                      </p>
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md bg-zinc-900/[0.05] px-2 py-0.5 font-mono text-[10px] text-zinc-500">
                    p. {doc.lastPage} / {doc.pageCount}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
};

interface SelectionActionPopoverProps {
  floating: FloatingSelectionState;
  onAskAi: (selection: UserTextSelection) => void;
  onHighlight: (selection: UserTextSelection, color: AnnotationColor) => void;
  onReadSelection: (selection: UserTextSelection) => void;
}

const SelectionActionPopover = ({
  floating,
  onAskAi,
  onHighlight,
  onReadSelection,
}: SelectionActionPopoverProps) => (
  <div
    aria-label="Selection actions"
    className="mac-glass text-foreground absolute z-40 flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/[0.14] px-2.5 py-1.5 shadow-2xl shadow-black/45"
    data-selection-popover="true"
    onMouseDown={(event) => {
      event.preventDefault();
      event.stopPropagation();
    }}
    onPointerDown={(event) => {
      event.preventDefault();
      event.stopPropagation();
    }}
    role="toolbar"
    style={{
      left: floating.anchorX,
      top: floating.anchorY,
    }}
  >
    <div className="flex items-center gap-1.5 pr-1">
      {ANNOTATION_COLORS.map((color) => {
        const style = ANNOTATION_COLOR_STYLES[color];
        return (
          <button
            aria-label={`Highlight in ${style.label}`}
            className={cn(
              "focus-visible:outline-ring size-4 cursor-pointer rounded-full border border-white/25 transition-transform hover:scale-125 focus-visible:outline-2 focus-visible:outline-offset-1",
              style.dot
            )}
            key={color}
            onClick={() => {
              onHighlight(floating.selection, color);
            }}
            title={`Highlight (${style.label})`}
            type="button"
          />
        );
      })}
    </div>

    <div className="h-4 w-px bg-white/[0.12]" />

    <button
      className="text-foreground inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors hover:bg-white/[0.12]"
      onClick={() => {
        onAskAi(floating.selection);
      }}
      type="button"
    >
      <Sparkles className="text-warm size-3" />
      <span>Ask AI</span>
    </button>

    <button
      className="text-foreground inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors hover:bg-white/[0.12] disabled:opacity-40"
      disabled={floating.selection.sentenceIds.length === 0}
      onClick={(event) => {
        event.stopPropagation();
        onReadSelection(floating.selection);
      }}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      type="button"
    >
      <Play className="size-3 fill-current" />
      <span>Play</span>
    </button>
  </div>
);

interface PdfPageItemProps {
  activeSentenceId: string | null;
  activeWordRange: { endChar: number; startChar: number } | null;
  annotations: PdfAnnotation[];
  documentHash: string;
  flashedSentenceId: string | null;
  height: number;
  listenMode: boolean;
  onDeleteAnnotation: (annotationId: string) => void;
  onPlaySentence: (sentenceId: string) => void;
  onRunOcr: (pageNumber: number) => Promise<void>;
  pageNumber: number;
  pageRecord: PageRecord | undefined;
  pdfDoc: PDFDocumentProxy;
  sentences: SentenceSpan[];
  width: number;
  zoom: number;
}

const PdfPageItem = ({
  activeSentenceId,
  activeWordRange,
  annotations,
  flashedSentenceId,
  height,
  listenMode,
  onDeleteAnnotation,
  onPlaySentence,
  onRunOcr,
  pageNumber,
  pageRecord,
  pdfDoc,
  sentences,
  width,
  zoom,
}: PdfPageItemProps) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [renderedSize, setRenderedSize] = useState<PageDimensions>({
    height,
    width,
  });
  const [isRunningOcr, setIsRunningOcr] = useState(false);

  useEffect(() => {
    setRenderedSize({ height, width });
  }, [height, width]);

  useEffect(() => {
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;

    const renderPage = async (): Promise<void> => {
      try {
        const page: PDFPageProxy = await pdfDoc.getPage(pageNumber);
        if (cancelled) {
          return;
        }

        const viewport = page.getViewport({ scale: zoom });
        setRenderedSize({
          height: viewport.height,
          width: viewport.width,
        });

        const canvas = canvasRef.current;
        if (canvas) {
          const dpr = Math.min(
            window.devicePixelRatio || 1,
            MAX_DEVICE_PIXEL_RATIO
          );
          canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
          canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
          canvas.style.width = `${viewport.width}px`;
          canvas.style.height = `${viewport.height}px`;

          renderTask = page.render({
            canvas,
            transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
            viewport,
          });
          await renderTask.promise;
        }

        if (cancelled) {
          return;
        }

        const textContainer = textLayerRef.current;
        if (textContainer) {
          textContainer.replaceChildren();
          textContainer.style.setProperty(
            "--total-scale-factor",
            String(viewport.scale)
          );
          textContainer.style.setProperty(
            "--scale-factor",
            String(viewport.scale)
          );

          const textContent = await page.getTextContent();
          if (cancelled) {
            return;
          }

          textLayer = new TextLayer({
            container: textContainer,
            textContentSource: textContent,
            viewport,
          });
          await textLayer.render();
        }
      } catch (error) {
        if (!cancelled && !isRenderingCancelled(error)) {
          toast.error(`Failed to render page ${pageNumber}.`);
        }
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [pageNumber, pdfDoc, zoom]);

  const showOcrBadge = Boolean(
    pageRecord?.needsOcr && !pageRecord.ocrCompleted
  );

  const handleOcrClick = async (): Promise<void> => {
    if (isRunningOcr) {
      return;
    }
    setIsRunningOcr(true);
    try {
      await onRunOcr(pageNumber);
    } finally {
      setIsRunningOcr(false);
    }
  };

  return (
    <div
      className="relative mx-auto overflow-hidden rounded-[6px] bg-white shadow-[0_6px_28px_rgba(0,0,0,0.08)] ring-1 ring-black/[0.06]"
      data-pdf-page-number={pageNumber}
      style={{
        height: renderedSize.height,
        width: renderedSize.width,
      }}
    >
      <canvas
        className="relative z-0 block"
        ref={canvasRef}
        style={{
          height: renderedSize.height,
          width: renderedSize.width,
        }}
      />

      <div className="pdf-text-layer" ref={textLayerRef} />

      <PdfOverlayLayer
        activeSentenceId={activeSentenceId}
        activeWordRange={activeWordRange}
        annotations={annotations}
        flashedSentenceId={flashedSentenceId}
        height={renderedSize.height}
        listenMode={listenMode}
        onDeleteAnnotation={onDeleteAnnotation}
        onPlaySentence={onPlaySentence}
        pageNumber={pageNumber}
        sentences={sentences}
        width={renderedSize.width}
      />

      {showOcrBadge ? (
        <button
          aria-label={`Run OCR on scanned page ${pageNumber}`}
          className="absolute top-2.5 right-2.5 z-30 inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-zinc-900/90 px-2.5 py-1 text-[11px] font-medium text-amber-200 shadow-md backdrop-blur-sm transition-colors hover:border-amber-400 hover:bg-zinc-900 disabled:opacity-70"
          data-overlay-interactive="true"
          disabled={isRunningOcr}
          onClick={(event) => {
            event.stopPropagation();
            void handleOcrClick();
          }}
          type="button"
        >
          {isRunningOcr ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <ScanText className="size-3" />
          )}
          <span>
            {isRunningOcr ? "Running OCR..." : "Scanned page · Run OCR"}
          </span>
        </button>
      ) : null}
    </div>
  );
};

export const PdfViewport = ({
  className,
  onOpenFilePath,
  onOpenFilePicker,
}: PdfViewportProps) => {
  const document = useWorkspaceStore((state) => state.document);
  const pdfBytes = useWorkspaceStore((state) => state.pdfBytes);
  const zoom = useWorkspaceStore((state) => state.zoom);
  const annotations = useWorkspaceStore((state) => state.annotations);
  const flashedSentenceId = useWorkspaceStore(
    (state) => state.flashedSentenceId
  );
  const recentDocuments = useWorkspaceStore((state) => state.recentDocuments);
  const isOpeningDocument = useWorkspaceStore(
    (state) => state.isOpeningDocument
  );
  const setCurrentPage = useWorkspaceStore((state) => state.setCurrentPage);
  const setVisiblePages = useWorkspaceStore((state) => state.setVisiblePages);
  const setSelection = useWorkspaceStore((state) => state.setSelection);
  const addAnnotation = useWorkspaceStore((state) => state.addAnnotation);
  const removeAnnotation = useWorkspaceStore((state) => state.removeAnnotation);
  const updateParsedDocument = useWorkspaceStore(
    (state) => state.updateParsedDocument
  );
  const setAiPanelOpen = useWorkspaceStore((state) => state.setAiPanelOpen);
  const registerViewportController = useWorkspaceStore(
    (state) => state.registerViewportController
  );

  const playback = useTtsStore((state) => state.playback);
  const playFromSentence = useTtsStore((state) => state.playFromSentence);
  const setAutoFollow = useTtsStore((state) => state.setAutoFollow);
  const loadDocumentSentences = useTtsStore(
    (state) => state.loadDocumentSentences
  );

  const setPendingPromptDraft = useChatStore(
    (state) => state.setPendingPromptDraft
  );

  const viewportWrapperRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pdfDocRef = useRef<PDFDocumentProxy | null>(null);
  const lastReportedPageRef = useRef<number>(1);
  const lastReportedVisibleKeyRef = useRef<string>("");
  const lastAutoScrolledSentenceRef = useRef<string | null>(null);

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [readerReady, setReaderReady] = useState(false);
  const [floatingSelection, setFloatingSelection] =
    useState<FloatingSelectionState | null>(null);

  // Load PDF.js document whenever active pdfBytes change
  useEffect(() => {
    if (!pdfBytes) {
      pdfDocRef.current = null;
      setPdfDoc(null);
      setPdfError(null);
      return;
    }

    let cancelled = false;
    setPdfError(null);
    const loadingTask = getDocument({ data: new Uint8Array(pdfBytes) });

    const loadPdf = async (): Promise<void> => {
      try {
        const loaded = await loadingTask.promise;
        if (cancelled) {
          return;
        }
        pdfDocRef.current = loaded;
        setPdfDoc(loaded);
      } catch (error) {
        if (!cancelled) {
          const message =
            error instanceof Error ? error.message : "Failed to load PDF.";
          setPdfError(message);
        }
      }
    };

    void loadPdf();

    return () => {
      cancelled = true;
      pdfDocRef.current = null;
      void loadingTask.destroy();
    };
  }, [pdfBytes]);

  // Index sentences & annotations per page and by sentenceId for O(1) lookup
  const sentencesByPage = useMemo(() => {
    const map = new Map<number, SentenceSpan[]>();
    if (!document) {
      return map;
    }
    for (const sentence of document.sentences) {
      const list = map.get(sentence.pageNumber);
      if (list) {
        list.push(sentence);
      } else {
        map.set(sentence.pageNumber, [sentence]);
      }
    }
    return map;
  }, [document]);

  const sentenceById = useMemo(() => {
    const map = new Map<string, SentenceSpan>();
    if (!document) {
      return map;
    }
    for (const sentence of document.sentences) {
      map.set(sentence.id, sentence);
    }
    return map;
  }, [document]);

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, PdfAnnotation[]>();
    for (const annotation of annotations) {
      const list = map.get(annotation.pageNumber);
      if (list) {
        list.push(annotation);
      } else {
        map.set(annotation.pageNumber, [annotation]);
      }
    }
    return map;
  }, [annotations]);

  const pageCount = pdfDoc?.numPages ?? document?.metadata.pageCount ?? 0;

  // Precompute scaled page dimensions and cumulative vertical offsets
  const pageLayout = useMemo(() => {
    const dims: PageDimensions[] = [];
    const offsets: number[] = [];
    let cursor = VIEWPORT_PADDING_Y;

    for (let index = 0; index < pageCount; index += 1) {
      const base = getBasePageDimensions(document?.pages[index]);
      const scaledWidth = base.width * zoom;
      const scaledHeight = base.height * zoom;
      dims.push({ height: scaledHeight, width: scaledWidth });
      offsets.push(cursor);
      cursor += scaledHeight + PAGE_GAP_PX;
    }

    return { dims, offsets };
  }, [document?.pages, pageCount, zoom]);

  const virtualizer = useVirtualizer({
    count: pageCount,
    estimateSize: (index) =>
      (pageLayout.dims[index]?.height ?? DEFAULT_PAGE_HEIGHT * zoom) +
      PAGE_GAP_PX,
    getScrollElement: () => scrollContainerRef.current,
    overscan: 2,
    paddingEnd: VIEWPORT_PADDING_Y + 68,
    paddingStart: VIEWPORT_PADDING_Y,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [document?.metadata.documentHash, virtualizer, zoom]);

  // Helper to scroll to a specific page or sentence smoothly
  const scrollToPage = useCallback(
    (pageNumber: number, smooth = true): void => {
      const container = scrollContainerRef.current;
      if (!container || pageCount === 0) {
        return;
      }
      const clampedIndex = Math.max(0, Math.min(pageCount - 1, pageNumber - 1));
      const targetTop = Math.max(
        0,
        (pageLayout.offsets[clampedIndex] ?? VIEWPORT_PADDING_Y) - 16
      );
      container.scrollTo({
        behavior: smooth ? "smooth" : "auto",
        top: targetTop,
      });
    },
    [pageCount, pageLayout.offsets]
  );

  const computeSentenceScrollY = useCallback(
    (sentence: SentenceSpan): number | null => {
      const pageIndex = sentence.pageNumber - 1;
      const pageTop = pageLayout.offsets[pageIndex];
      const pageDim = pageLayout.dims[pageIndex];
      if (pageTop === undefined || !pageDim) {
        return null;
      }
      const [firstRect] = sentence.rects;
      const rectTopRatio = firstRect ? firstRect.y : 0.1;
      return pageTop + rectTopRatio * pageDim.height;
    },
    [pageLayout.dims, pageLayout.offsets]
  );

  const scrollToSentence = useCallback(
    (sentenceId: string, smooth = true): void => {
      const container = scrollContainerRef.current;
      const sentence = sentenceById.get(sentenceId);
      if (!(container && sentence)) {
        return;
      }
      const sentenceY = computeSentenceScrollY(sentence);
      if (sentenceY === null) {
        scrollToPage(sentence.pageNumber, smooth);
        return;
      }
      const targetTop = Math.max(
        0,
        sentenceY - container.clientHeight * COMFORT_TARGET_RATIO
      );
      container.scrollTo({
        behavior: smooth ? "smooth" : "auto",
        top: targetTop,
      });
    },
    [computeSentenceScrollY, scrollToPage, sentenceById]
  );

  const capturePageVisual = useCallback(
    async (
      pageNumber: number,
      regionBbox?: NormalizedRect
    ): Promise<string> => {
      const activePdf = pdfDocRef.current;
      if (!activePdf) {
        throw new Error("No PDF document is currently loaded.");
      }
      const clampedPage = Math.max(1, Math.min(activePdf.numPages, pageNumber));
      const fullCanvas = await renderPageToOffscreenCanvas(
        activePdf,
        clampedPage,
        VISUAL_CAPTURE_SCALE
      );
      const outputCanvas = regionBbox
        ? cropCanvasToRegion(fullCanvas, regionBbox)
        : fullCanvas;
      const dataUrl = outputCanvas.toDataURL("image/png");
      return dataUrl.startsWith(PNG_DATA_URL_PREFIX)
        ? dataUrl.slice(PNG_DATA_URL_PREFIX.length)
        : dataUrl;
    },
    []
  );

  // Register imperative PdfViewportController in workspace store
  useEffect(() => {
    const controller: PdfViewportController = {
      capturePageVisual,
      scrollToPage,
      scrollToSentence,
    };
    registerViewportController(controller);
    setReaderReady(true);
    return () => {
      registerViewportController(null);
      setReaderReady(false);
    };
  }, [
    capturePageVisual,
    registerViewportController,
    scrollToPage,
    scrollToSentence,
  ]);

  // Smart Auto-Scroll when active TTS sentence changes (SPEC §5.4)
  useEffect(() => {
    if (!playback.autoFollow || !playback.activeSentenceId) {
      return;
    }
    if (lastAutoScrolledSentenceRef.current === playback.activeSentenceId) {
      return;
    }

    const container = scrollContainerRef.current;
    const sentence = sentenceById.get(playback.activeSentenceId);
    if (!(container && sentence)) {
      return;
    }

    const sentenceY = computeSentenceScrollY(sentence);
    if (sentenceY === null) {
      return;
    }

    lastAutoScrolledSentenceRef.current = playback.activeSentenceId;

    const viewportHeight = container.clientHeight;
    const bandTop =
      container.scrollTop + viewportHeight * COMFORT_BAND_TOP_RATIO;
    const bandBottom =
      container.scrollTop + viewportHeight * COMFORT_BAND_BOTTOM_RATIO;

    if (sentenceY < bandTop || sentenceY > bandBottom) {
      const targetTop = Math.max(
        0,
        sentenceY - viewportHeight * COMFORT_TARGET_RATIO
      );
      container.scrollTo({
        behavior: "smooth",
        top: targetTop,
      });
    }
  }, [
    computeSentenceScrollY,
    playback.activeSentenceId,
    playback.autoFollow,
    sentenceById,
  ]);

  // Disable autoFollow immediately on any user-initiated scroll without interrupting audio
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }

    const disableAutoFollowIfActive = (): void => {
      if (useTtsStore.getState().playback.autoFollow) {
        setAutoFollow(false);
      }
    };

    const handlePointerDown = (event: PointerEvent): void => {
      if (event.target !== container) {
        return;
      }
      const isOnVerticalScrollbar = event.offsetX >= container.clientWidth;
      const isOnHorizontalScrollbar = event.offsetY >= container.clientHeight;
      if (isOnVerticalScrollbar || isOnHorizontalScrollbar) {
        disableAutoFollowIfActive();
      }
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (isEditableElement(event.target)) {
        return;
      }
      if (
        event.key === "PageUp" ||
        event.key === "PageDown" ||
        event.key === "Home" ||
        event.key === "End"
      ) {
        disableAutoFollowIfActive();
      }
    };

    container.addEventListener("wheel", disableAutoFollowIfActive, {
      passive: true,
    });
    container.addEventListener("touchstart", disableAutoFollowIfActive, {
      passive: true,
    });
    container.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      container.removeEventListener("wheel", disableAutoFollowIfActive);
      container.removeEventListener("touchstart", disableAutoFollowIfActive);
      container.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [setAutoFollow]);

  // Track visible pages and active currentPage from virtual items
  const virtualItems = virtualizer.getVirtualItems();

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || virtualItems.length === 0) {
      return;
    }

    const viewTop = container.scrollTop;
    const viewBottom = viewTop + container.clientHeight;
    const focusY = viewTop + container.clientHeight * 0.35;

    const visible: number[] = [];
    let closestPage = virtualItems[0] ? virtualItems[0].index + 1 : 1;
    let closestDistance = Number.POSITIVE_INFINITY;

    for (const item of virtualItems) {
      const pageNum = item.index + 1;
      const itemTop = item.start;
      const itemBottom = item.end - PAGE_GAP_PX;
      if (itemBottom >= viewTop && itemTop <= viewBottom) {
        visible.push(pageNum);
      }

      const distance =
        focusY >= itemTop && focusY <= itemBottom
          ? 0
          : Math.min(Math.abs(focusY - itemTop), Math.abs(focusY - itemBottom));
      if (distance < closestDistance) {
        closestDistance = distance;
        closestPage = pageNum;
      }
    }

    const visibleKey = visible.join(",");
    if (
      visible.length > 0 &&
      visibleKey !== lastReportedVisibleKeyRef.current
    ) {
      lastReportedVisibleKeyRef.current = visibleKey;
      setVisiblePages(visible);
    }

    if (closestPage !== lastReportedPageRef.current) {
      lastReportedPageRef.current = closestPage;
      setCurrentPage(closestPage);
    }
  }, [setCurrentPage, setVisiblePages, virtualItems]);

  // Persist reading progress with debounce
  const currentPage = useWorkspaceStore((state) => state.currentPage);
  const activeDocHash = document?.metadata.documentHash ?? null;

  useEffect(() => {
    if (!activeDocHash) {
      return;
    }
    const persistProgress = async (): Promise<void> => {
      try {
        await window.desktop.updateReadingProgress({
          documentHash: activeDocHash,
          lastPage: currentPage,
          lastSentenceId: playback.activeSentenceId ?? undefined,
        });
      } catch {
        // Best-effort reading progress persistence
      }
    };
    const timer = setTimeout(() => {
      void persistProgress();
    }, 600);
    return () => {
      clearTimeout(timer);
    };
  }, [activeDocHash, currentPage, playback.activeSentenceId]);

  // Listen to native text selection inside the viewport for the floating action bar
  useEffect(() => {
    const wrapper = viewportWrapperRef.current;
    if (!wrapper) {
      return;
    }

    const syncSelection = (): void => {
      const extracted = extractSelectionFromDom(wrapper, sentencesByPage);
      setFloatingSelection(extracted);
      setSelection(extracted?.selection ?? null);
    };

    const handleMouseUp = (event: MouseEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-selection-popover='true']")) {
        return;
      }
      requestAnimationFrame(syncSelection);
    };

    const handleSelectionChange = (): void => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setFloatingSelection(null);
        setSelection(null);
      }
    };

    wrapper.addEventListener("mouseup", handleMouseUp);
    window.document.addEventListener("selectionchange", handleSelectionChange);

    return () => {
      wrapper.removeEventListener("mouseup", handleMouseUp);
      window.document.removeEventListener(
        "selectionchange",
        handleSelectionChange
      );
    };
  }, [sentencesByPage, setSelection]);

  const handleOpenFilePicker = useCallback(async (): Promise<void> => {
    if (onOpenFilePicker) {
      await onOpenFilePicker();
      return;
    }
    const pickedPath = await window.desktop.pickPdfFile();
    if (pickedPath && onOpenFilePath) {
      await onOpenFilePath(pickedPath);
    }
  }, [onOpenFilePath, onOpenFilePicker]);

  const handleDeleteAnnotation = useCallback(
    async (annotationId: string): Promise<void> => {
      if (!activeDocHash) {
        return;
      }
      try {
        await window.desktop.deleteAnnotation(activeDocHash, annotationId);
        removeAnnotation(annotationId);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "Failed to delete highlight."
        );
      }
    },
    [activeDocHash, removeAnnotation]
  );

  const handlePlaySentence = useCallback(
    (sentenceId: string): void => {
      lastAutoScrolledSentenceRef.current = null;
      void playFromSentence(sentenceId);
    },
    [playFromSentence]
  );

  const handleRunOcr = useCallback(
    async (pageNumber: number): Promise<void> => {
      const activePdf = pdfDocRef.current;
      if (!(activePdf && activeDocHash)) {
        return;
      }
      try {
        const canvas = await renderPageToOffscreenCanvas(
          activePdf,
          pageNumber,
          OCR_CAPTURE_SCALE
        );
        const imagePngBytes = canvasToPngBytes(canvas);
        const updatedDoc = await window.desktop.runOcrForPage({
          documentHash: activeDocHash,
          imagePngBytes,
          pageNumber,
        });
        updateParsedDocument(updatedDoc);
        loadDocumentSentences(
          updatedDoc.metadata.documentHash,
          updatedDoc.sentences,
          useTtsStore.getState().skipRules
        );
        toast.success(`OCR completed for page ${pageNumber}.`);
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : `OCR failed for page ${pageNumber}.`
        );
      }
    },
    [activeDocHash, loadDocumentSentences, updateParsedDocument]
  );

  const handleHighlightSelection = useCallback(
    async (
      selection: UserTextSelection,
      color: AnnotationColor
    ): Promise<void> => {
      if (!activeDocHash) {
        return;
      }
      try {
        const created = await window.desktop.createAnnotation({
          author: "user",
          color,
          documentHash: activeDocHash,
          pageNumber: selection.pageNumber,
          quote: selection.selectedText,
          rects: selection.rects,
          sentenceIds: selection.sentenceIds,
        });
        addAnnotation(created);
        window.getSelection()?.removeAllRanges();
        setFloatingSelection(null);
        setSelection(null);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "Failed to save highlight."
        );
      }
    },
    [activeDocHash, addAnnotation, setSelection]
  );

  const handleAskAiSelection = useCallback(
    (selection: UserTextSelection): void => {
      const excerpt =
        selection.selectedText.length > 320
          ? `${selection.selectedText.slice(0, 317)}...`
          : selection.selectedText;
      setPendingPromptDraft(
        `Explain this passage from page ${selection.pageNumber}:\n\n> ${excerpt}\n\n`
      );
      setAiPanelOpen(true);
      setFloatingSelection(null);
    },
    [setAiPanelOpen, setPendingPromptDraft]
  );

  const handleReadSelection = useCallback(
    (selection: UserTextSelection): void => {
      const [firstSentenceId] = selection.sentenceIds;
      if (!firstSentenceId) {
        return;
      }
      window.getSelection()?.removeAllRanges();
      setFloatingSelection(null);
      setSelection(null);
      handlePlaySentence(firstSentenceId);
    },
    [handlePlaySentence, setSelection]
  );

  const handleFollowAudio = useCallback((): void => {
    setAutoFollow(true);
    lastAutoScrolledSentenceRef.current = null;
    if (playback.activeSentenceId) {
      scrollToSentence(playback.activeSentenceId, true);
    } else if (playback.activePageNumber !== null) {
      scrollToPage(playback.activePageNumber, true);
    }
  }, [
    playback.activePageNumber,
    playback.activeSentenceId,
    scrollToPage,
    scrollToSentence,
    setAutoFollow,
  ]);

  if (!(document && pdfBytes)) {
    return (
      <EmptyViewportState
        isOpening={isOpeningDocument}
        onOpenFilePath={onOpenFilePath}
        onOpenFilePicker={handleOpenFilePicker}
        recentDocuments={recentDocuments}
      />
    );
  }

  return (
    <div
      className={cn(
        "relative flex h-full w-full flex-col overflow-hidden bg-[#f4f4f2]",
        className
      )}
      ref={viewportWrapperRef}
    >
      {pdfError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <p className="text-sm font-medium text-rose-600">
            Unable to display PDF
          </p>
          <p className="max-w-md text-xs text-zinc-500">{pdfError}</p>
        </div>
      ) : null}

      {!pdfError && !pdfDoc ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-zinc-500">
          <Loader2 className="size-4 animate-spin text-zinc-700" />
          <span>Loading document…</span>
        </div>
      ) : null}

      {!pdfError && pdfDoc ? (
        <div
          aria-label={`${document.metadata.title} PDF viewer`}
          className="paper-scroll h-full w-full overflow-auto"
          data-reader-ready={readerReady ? "true" : "false"}
          ref={scrollContainerRef}
        >
          <div
            className="relative mx-auto w-full min-w-fit px-6"
            style={{ height: virtualizer.getTotalSize() }}
          >
            {virtualItems.map((virtualRow) => {
              const pageNumber = virtualRow.index + 1;
              const pageDims = pageLayout.dims[virtualRow.index] ?? {
                height: DEFAULT_PAGE_HEIGHT * zoom,
                width: DEFAULT_PAGE_WIDTH * zoom,
              };
              const pageSentences = sentencesByPage.get(pageNumber) ?? [];
              const pageAnnotations = annotationsByPage.get(pageNumber) ?? [];
              const isActivePage = playback.activePageNumber === pageNumber;

              return (
                <div
                  className="absolute inset-x-0 top-0 flex justify-center"
                  key={`page-${pageNumber}`}
                  style={{
                    height: virtualRow.size,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  <PdfPageItem
                    activeSentenceId={
                      isActivePage ? playback.activeSentenceId : null
                    }
                    activeWordRange={
                      isActivePage ? playback.activeWordRange : null
                    }
                    annotations={pageAnnotations}
                    documentHash={document.metadata.documentHash}
                    flashedSentenceId={flashedSentenceId}
                    height={pageDims.height}
                    listenMode={playback.listenMode}
                    onDeleteAnnotation={(annotationId) => {
                      void handleDeleteAnnotation(annotationId);
                    }}
                    onPlaySentence={handlePlaySentence}
                    onRunOcr={handleRunOcr}
                    pageNumber={pageNumber}
                    pageRecord={document.pages[virtualRow.index]}
                    pdfDoc={pdfDoc}
                    sentences={pageSentences}
                    width={pageDims.width}
                    zoom={zoom}
                  />
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {floatingSelection ? (
        <SelectionActionPopover
          floating={floatingSelection}
          onAskAi={handleAskAiSelection}
          onHighlight={(selection, color) => {
            void handleHighlightSelection(selection, color);
          }}
          onReadSelection={handleReadSelection}
        />
      ) : null}

      <FollowAudioPill
        activePageNumber={playback.activePageNumber}
        autoFollow={playback.autoFollow}
        isPlaying={playback.isPlaying}
        onFollowAudio={handleFollowAudio}
      />
    </div>
  );
};
