import { MessageSquareText, Play, Sparkles, Trash2, User } from "lucide-react";
import RBush from "rbush";
import type { BBox } from "rbush";
import { useEffect, useMemo, useRef, useState } from "react";

import type {
  NormalizedRect,
  PdfAnnotation,
  SentenceSpan,
} from "../../../shared/types/document";
import { cn } from "../../lib/cn";
import { ANNOTATION_COLOR_STYLES } from "./annotation-styles";

export interface ActiveWordRange {
  endChar: number;
  startChar: number;
}

export interface PdfOverlayLayerProps {
  activeSentenceId: string | null;
  activeWordRange: ActiveWordRange | null;
  annotations: PdfAnnotation[];
  flashedSentenceId: string | null;
  height: number;
  listenMode: boolean;
  onDeleteAnnotation: (annotationId: string) => void;
  onPlaySentence: (sentenceId: string) => void;
  pageNumber: number;
  sentences: SentenceSpan[];
  width: number;
}

interface SentenceRTreeItem extends BBox {
  area: number;
  sentence: SentenceSpan;
}

interface AnnotationRTreeItem extends BBox {
  annotation: PdfAnnotation;
  area: number;
}

const HIT_PADDING_PX = 3;
const MARGIN_PLAY_BUTTON_SIZE = 26;
const HOVER_CLEAR_DELAY_MS = 320;
const PLAY_CORRIDOR_PAD_Y = 14;
const PLAY_CORRIDOR_PAD_X = 10;
const TOOLTIP_WIDTH_PX = 256;

const getTargetSentenceHighlightClass = (
  isPinned: boolean,
  listenMode: boolean
): string => {
  if (isPinned) {
    return "bg-amber-300/20 ring-1 ring-amber-400/45";
  }
  return listenMode ? "bg-amber-300/20" : "bg-zinc-900/[0.045]";
};

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const computePlayButtonPosition = (
  sentence: SentenceSpan,
  width: number,
  height: number
): { left: number; top: number } | null => {
  const [firstRect] = sentence.rects;
  if (!firstRect) {
    return null;
  }
  const left = clamp(
    firstRect.x * width - MARGIN_PLAY_BUTTON_SIZE - 4,
    4,
    Math.max(4, width - MARGIN_PLAY_BUTTON_SIZE - 4)
  );
  const top = clamp(
    firstRect.y * height +
      (firstRect.h * height) / 2 -
      MARGIN_PLAY_BUTTON_SIZE / 2,
    4,
    Math.max(4, height - MARGIN_PLAY_BUTTON_SIZE - 4)
  );
  return { left, top };
};

const isPointInPlayCorridor = (
  x: number,
  y: number,
  sentence: SentenceSpan,
  width: number,
  height: number
): boolean => {
  const playPos = computePlayButtonPosition(sentence, width, height);
  const [firstRect] = sentence.rects;
  if (!(playPos && firstRect)) {
    return false;
  }
  const rectLeft = firstRect.x * width;
  const rectTop = firstRect.y * height;
  const rectBottom = (firstRect.y + firstRect.h) * height;
  const minX = playPos.left - PLAY_CORRIDOR_PAD_X;
  const maxX = Math.max(
    rectLeft + 16,
    playPos.left + MARGIN_PLAY_BUTTON_SIZE + PLAY_CORRIDOR_PAD_X
  );
  const minY = Math.min(playPos.top, rectTop) - PLAY_CORRIDOR_PAD_Y;
  const maxY =
    Math.max(playPos.top + MARGIN_PLAY_BUTTON_SIZE, rectBottom) +
    PLAY_CORRIDOR_PAD_Y;

  return x >= minX && x <= maxX && y >= minY && y <= maxY;
};

const buildSentenceTree = (
  sentences: readonly SentenceSpan[],
  width: number,
  height: number
): RBush<SentenceRTreeItem> => {
  const tree = new RBush<SentenceRTreeItem>();
  if (width <= 0 || height <= 0) {
    return tree;
  }

  const items: SentenceRTreeItem[] = [];
  for (const sentence of sentences) {
    for (const rect of sentence.rects) {
      const minX = rect.x * width - HIT_PADDING_PX;
      const minY = rect.y * height - HIT_PADDING_PX;
      const maxX = (rect.x + rect.w) * width + HIT_PADDING_PX;
      const maxY = (rect.y + rect.h) * height + HIT_PADDING_PX;
      items.push({
        area: Math.max(1, (maxX - minX) * (maxY - minY)),
        maxX,
        maxY,
        minX,
        minY,
        sentence,
      });
    }
  }

  tree.load(items);
  return tree;
};

const buildAnnotationTree = (
  annotations: readonly PdfAnnotation[],
  width: number,
  height: number
): RBush<AnnotationRTreeItem> => {
  const tree = new RBush<AnnotationRTreeItem>();
  if (width <= 0 || height <= 0) {
    return tree;
  }

  const items: AnnotationRTreeItem[] = [];
  for (const annotation of annotations) {
    for (const rect of annotation.rects) {
      const minX = rect.x * width;
      const minY = rect.y * height;
      const maxX = (rect.x + rect.w) * width;
      const maxY = (rect.y + rect.h) * height;
      items.push({
        annotation,
        area: Math.max(1, (maxX - minX) * (maxY - minY)),
        maxX,
        maxY,
        minX,
        minY,
      });
    }
  }

  tree.load(items);
  return tree;
};

const pickSmallestHit = <T extends { area: number }>(
  hits: readonly T[]
): T | null => {
  let best: T | null = null;
  for (const hit of hits) {
    if (!best || hit.area < best.area) {
      best = hit;
    }
  }
  return best;
};

/**
 * Computes normalized highlight rectangles for the active word range inside a
 * sentence. Uses exact `SentenceSpan.words` tokens when available and falls
 * back to proportional interpolation across `SentenceSpan.rects`.
 */
const computeWordHighlightRects = (
  sentence: SentenceSpan,
  wordRange: ActiveWordRange
): NormalizedRect[] => {
  if (wordRange.endChar <= wordRange.startChar) {
    return [];
  }

  if (sentence.words && sentence.words.length > 0) {
    const matched: NormalizedRect[] = [];
    for (const token of sentence.words) {
      if (
        token.endChar > wordRange.startChar &&
        token.startChar < wordRange.endChar
      ) {
        matched.push(token.rect);
      }
    }
    if (matched.length > 0) {
      return matched;
    }
  }

  if (sentence.rects.length === 0) {
    return [];
  }

  const textLength = Math.max(1, sentence.rawText.length);
  const startFrac = clamp(wordRange.startChar / textLength, 0, 1);
  const endFrac = clamp(
    Math.max(wordRange.endChar, wordRange.startChar + 1) / textLength,
    startFrac,
    1
  );

  let totalWidth = 0;
  for (const rect of sentence.rects) {
    totalWidth += Math.max(0.001, rect.w);
  }

  const targetStart = startFrac * totalWidth;
  const targetEnd = Math.max(targetStart + 0.004, endFrac * totalWidth);
  const result: NormalizedRect[] = [];
  let cursor = 0;

  for (const rect of sentence.rects) {
    const rectWidth = Math.max(0.001, rect.w);
    const segStart = cursor;
    const segEnd = cursor + rectWidth;
    cursor = segEnd;

    const overlapStart = Math.max(segStart, targetStart);
    const overlapEnd = Math.min(segEnd, targetEnd);
    if (overlapEnd > overlapStart) {
      result.push({
        h: rect.h,
        w: Math.max(0.004, overlapEnd - overlapStart),
        x: rect.x + (overlapStart - segStart),
        y: rect.y,
      });
    }
  }

  return result;
};

const getAnnotationAnchorRect = (
  annotation: PdfAnnotation
): NormalizedRect | null => {
  const [first] = annotation.rects;
  if (!first) {
    return null;
  }
  return first;
};

interface AnnotationTooltipCardProps {
  annotation: PdfAnnotation;
  onClose: () => void;
  onDelete: (annotationId: string) => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  pageHeight: number;
  pageWidth: number;
}

const AnnotationTooltipCard = ({
  annotation,
  onClose,
  onDelete,
  onMouseEnter,
  onMouseLeave,
  pageHeight,
  pageWidth,
}: AnnotationTooltipCardProps) => {
  const anchor = getAnnotationAnchorRect(annotation);
  if (!anchor) {
    return null;
  }

  const colorStyle = ANNOTATION_COLOR_STYLES[annotation.color];
  const anchorLeft = anchor.x * pageWidth;
  const anchorTop = anchor.y * pageHeight;
  const anchorBottom = (anchor.y + anchor.h) * pageHeight;
  const showAbove = anchorTop > 132;
  const top = showAbove
    ? Math.max(8, anchorTop - 124)
    : Math.min(pageHeight - 110, anchorBottom + 8);
  const left = clamp(
    anchorLeft,
    8,
    Math.max(8, pageWidth - TOOLTIP_WIDTH_PX - 8)
  );

  return (
    <div
      className="pointer-events-auto absolute z-40 w-64 rounded-lg border border-zinc-700/90 bg-zinc-900/95 p-2.5 text-zinc-100 shadow-xl shadow-black/40 backdrop-blur-md"
      data-overlay-interactive="true"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      role="dialog"
      style={{ left, top }}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className={cn("size-2 rounded-full", colorStyle.dot)} />
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase",
              annotation.author === "agent"
                ? "border-violet-500/35 bg-violet-500/15 text-violet-300"
                : "border-zinc-700 bg-zinc-800 text-zinc-300"
            )}
          >
            {annotation.author === "agent" ? (
              <Sparkles className="size-2.5" />
            ) : (
              <User className="size-2.5" />
            )}
            {annotation.author === "agent" ? "AI" : "You"}
          </span>
        </div>

        <button
          aria-label="Delete highlight"
          className="inline-flex size-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-rose-500/15 hover:text-rose-400"
          onClick={(event) => {
            event.stopPropagation();
            onDelete(annotation.id);
            onClose();
          }}
          title="Delete highlight"
          type="button"
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>

      {annotation.note ? (
        <p className="text-xs leading-relaxed text-zinc-100">
          {annotation.note}
        </p>
      ) : null}

      {annotation.quote ? (
        <p
          className={cn(
            "line-clamp-3 border-l-2 pl-2 text-[11px] leading-snug text-zinc-400 italic",
            colorStyle.border,
            annotation.note ? "mt-1.5" : ""
          )}
        >
          &ldquo;{annotation.quote}&rdquo;
        </p>
      ) : null}
    </div>
  );
};

export const PdfOverlayLayer = ({
  activeSentenceId,
  activeWordRange,
  annotations,
  flashedSentenceId,
  height,
  listenMode,
  onDeleteAnnotation,
  onPlaySentence,
  pageNumber,
  sentences,
  width,
}: PdfOverlayLayerProps) => {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [hoveredSentence, setHoveredSentence] = useState<SentenceSpan | null>(
    null
  );
  const [pinnedSentenceId, setPinnedSentenceId] = useState<string | null>(null);
  const [hoveredAnnotationId, setHoveredAnnotationId] = useState<string | null>(
    null
  );
  const [pinnedAnnotationId, setPinnedAnnotationId] = useState<string | null>(
    null
  );
  const tooltipHoveredRef = useRef(false);
  const playButtonHoveredRef = useRef(false);
  const hoveredSentenceRef = useRef<SentenceSpan | null>(null);
  const hoverClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  hoveredSentenceRef.current = hoveredSentence;

  const cancelHoverClear = (): void => {
    if (hoverClearTimerRef.current) {
      clearTimeout(hoverClearTimerRef.current);
      hoverClearTimerRef.current = null;
    }
  };

  const scheduleHoverClear = (): void => {
    if (hoverClearTimerRef.current) {
      return;
    }
    hoverClearTimerRef.current = setTimeout(() => {
      hoverClearTimerRef.current = null;
      if (!playButtonHoveredRef.current) {
        setHoveredSentence(null);
      }
    }, HOVER_CLEAR_DELAY_MS);
  };

  const sentenceTree = useMemo(
    () => buildSentenceTree(sentences, width, height),
    [sentences, width, height]
  );

  const annotationTree = useMemo(
    () => buildAnnotationTree(annotations, width, height),
    [annotations, width, height]
  );

  const activeSentence = useMemo(() => {
    if (!activeSentenceId) {
      return null;
    }
    return sentences.find((item) => item.id === activeSentenceId) ?? null;
  }, [activeSentenceId, sentences]);

  const flashedSentence = useMemo(() => {
    if (!flashedSentenceId) {
      return null;
    }
    return sentences.find((item) => item.id === flashedSentenceId) ?? null;
  }, [flashedSentenceId, sentences]);

  const wordHighlightRects = useMemo(() => {
    if (!(activeSentence && activeWordRange)) {
      return [];
    }
    return computeWordHighlightRects(activeSentence, activeWordRange);
  }, [activeSentence, activeWordRange]);

  const activeTooltipAnnotation = useMemo(() => {
    const targetId = pinnedAnnotationId ?? hoveredAnnotationId;
    if (!targetId) {
      return null;
    }
    return annotations.find((item) => item.id === targetId) ?? null;
  }, [annotations, hoveredAnnotationId, pinnedAnnotationId]);

  const pinnedSentence = useMemo(() => {
    if (!pinnedSentenceId) {
      return null;
    }
    return sentences.find((item) => item.id === pinnedSentenceId) ?? null;
  }, [pinnedSentenceId, sentences]);

  const targetPlaySentence = pinnedSentence ?? hoveredSentence;

  useEffect(() => {
    const parent = overlayRef.current?.parentElement;
    if (!parent) {
      return;
    }

    const handleMouseMove = (event: MouseEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-overlay-interactive='true']")) {
        cancelHoverClear();
        return;
      }

      const bounds = parent.getBoundingClientRect();
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;

      if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) {
        if (!playButtonHoveredRef.current) {
          scheduleHoverClear();
        }
        if (!tooltipHoveredRef.current) {
          setHoveredAnnotationId(null);
        }
        return;
      }

      const currentHovered = hoveredSentenceRef.current;
      if (
        currentHovered &&
        isPointInPlayCorridor(x, y, currentHovered, width, height)
      ) {
        cancelHoverClear();
        return;
      }

      const queryBox: BBox = { maxX: x, maxY: y, minX: x, minY: y };
      const sentenceHit = pickSmallestHit(sentenceTree.search(queryBox));
      if (sentenceHit) {
        cancelHoverClear();
        setHoveredSentence((prev) =>
          prev?.id === sentenceHit.sentence.id ? prev : sentenceHit.sentence
        );
      } else if (!playButtonHoveredRef.current) {
        scheduleHoverClear();
      }

      if (!tooltipHoveredRef.current) {
        const annotationHit = pickSmallestHit(annotationTree.search(queryBox));
        const nextAnnId = annotationHit?.annotation.id ?? null;
        setHoveredAnnotationId((prev) =>
          prev === nextAnnId ? prev : nextAnnId
        );
      }
    };

    const handleMouseLeave = (): void => {
      if (!playButtonHoveredRef.current) {
        scheduleHoverClear();
      }
      if (!tooltipHoveredRef.current) {
        setHoveredAnnotationId(null);
      }
    };

    const handleClick = (event: MouseEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-overlay-interactive='true']")) {
        return;
      }

      setPinnedAnnotationId(null);

      const selectedText = window.getSelection()?.toString().trim() ?? "";
      const bounds = parent.getBoundingClientRect();
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      const sentenceHit = pickSmallestHit(
        sentenceTree.search({ maxX: x, maxY: y, minX: x, minY: y })
      );

      const shouldTriggerPlay = event.altKey || listenMode;
      if (shouldTriggerPlay) {
        if (selectedText.length > 0 && !event.altKey) {
          return;
        }
        if (sentenceHit) {
          event.preventDefault();
          setPinnedSentenceId(null);
          onPlaySentence(sentenceHit.sentence.id);
        }
        return;
      }

      // In normal reading mode, clicking a sentence pins its play button so
      // the user can move the cursor to it reliably without it vanishing.
      if (selectedText.length === 0) {
        setPinnedSentenceId((prev) => {
          const nextId = sentenceHit?.sentence.id ?? null;
          return prev === nextId ? null : nextId;
        });
      }
    };

    parent.addEventListener("mousemove", handleMouseMove);
    parent.addEventListener("mouseleave", handleMouseLeave);
    parent.addEventListener("click", handleClick);

    return () => {
      cancelHoverClear();
      parent.removeEventListener("mousemove", handleMouseMove);
      parent.removeEventListener("mouseleave", handleMouseLeave);
      parent.removeEventListener("click", handleClick);
    };
  }, [annotationTree, height, listenMode, onPlaySentence, sentenceTree, width]);

  useEffect(() => {
    if (!(pinnedAnnotationId || pinnedSentenceId)) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setPinnedAnnotationId(null);
        setPinnedSentenceId(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [pinnedAnnotationId, pinnedSentenceId]);

  const hoverPlayPosition = useMemo(() => {
    if (!targetPlaySentence || targetPlaySentence.rects.length === 0) {
      return null;
    }
    return computePlayButtonPosition(targetPlaySentence, width, height);
  }, [height, targetPlaySentence, width]);

  return (
    <div
      aria-label={`Page ${pageNumber} interactive overlay`}
      className={cn(
        "pointer-events-none absolute inset-0 z-20 select-none",
        listenMode ? "cursor-pointer" : ""
      )}
      data-pdf-overlay-page={pageNumber}
      data-active-sentence-id={activeSentence?.id}
      ref={overlayRef}
      style={{ height, width }}
    >
      {/* Persistent user and agent highlights */}
      {annotations.map((annotation) => {
        const style = ANNOTATION_COLOR_STYLES[annotation.color];
        const anchor = getAnnotationAnchorRect(annotation);
        const isActive = activeTooltipAnnotation?.id === annotation.id;

        return (
          <div key={annotation.id}>
            {annotation.rects.map((rect, rectIdx) => (
              <div
                className={cn(
                  "pointer-events-none absolute rounded-[2px] mix-blend-multiply transition-opacity duration-150",
                  style.fill,
                  isActive ? cn("ring-1", style.ring) : ""
                )}
                key={`${annotation.id}-r-${rect.x}-${rect.y}-${rectIdx}`}
                style={{
                  height: rect.h * height,
                  left: rect.x * width,
                  top: rect.y * height,
                  width: rect.w * width,
                }}
              />
            ))}

            {anchor ? (
              <button
                aria-label={
                  annotation.note
                    ? `View ${annotation.author === "agent" ? "AI" : "user"} note: ${annotation.note}`
                    : `View ${annotation.author === "agent" ? "AI" : "user"} highlight`
                }
                className={cn(
                  "pointer-events-auto absolute right-1.5 z-30 flex size-5 items-center justify-center rounded-full border border-white/80 shadow-sm transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-amber-500",
                  style.dot,
                  isActive ? "scale-110 ring-2 ring-zinc-900/20" : ""
                )}
                data-overlay-interactive="true"
                onClick={(event) => {
                  event.stopPropagation();
                  setPinnedAnnotationId((prev) =>
                    prev === annotation.id ? null : annotation.id
                  );
                }}
                onMouseEnter={() => {
                  setHoveredAnnotationId(annotation.id);
                }}
                style={{
                  top: clamp(anchor.y * height, 6, Math.max(6, height - 24)),
                }}
                title={annotation.note ?? "Highlight"}
                type="button"
              >
                {annotation.note ? (
                  <MessageSquareText className="size-2.5 text-zinc-900/80" />
                ) : (
                  <span className="size-1.5 rounded-full bg-white/85" />
                )}
              </button>
            ) : null}
          </div>
        );
      })}

      {/* Subtle hover/pinned outline for sentence hit-testing */}
      {targetPlaySentence && targetPlaySentence.id !== activeSentenceId
        ? targetPlaySentence.rects.map((rect, rectIdx) => (
            <div
              className={cn(
                "pointer-events-none absolute rounded-[2px] transition-colors duration-100",
                getTargetSentenceHighlightClass(
                  pinnedSentence?.id === targetPlaySentence.id,
                  listenMode
                )
              )}
              key={`hover-${targetPlaySentence.id}-${rect.x}-${rect.y}-${rectIdx}`}
              style={{
                height: rect.h * height,
                left: rect.x * width,
                top: rect.y * height,
                width: rect.w * width,
              }}
            />
          ))
        : null}

      {/* Active TTS sentence highlight */}
      {activeSentence
        ? activeSentence.rects.map((rect, rectIdx) => (
            <div
              className="pointer-events-none absolute rounded-[3px] bg-amber-300/35 mix-blend-multiply ring-1 ring-amber-400/55 transition-all duration-150"
              data-tts-sentence-highlight={rectIdx}
              key={`tts-sent-${activeSentence.id}-${rect.x}-${rect.y}-${rectIdx}`}
              style={{
                height: rect.h * height,
                left: rect.x * width,
                top: rect.y * height,
                width: rect.w * width,
              }}
            />
          ))
        : null}

      {/* Active TTS word highlight pill/underline */}
      {wordHighlightRects.map((rect, rectIdx) => (
        <div
          className="pointer-events-none absolute rounded-[2px] border-b-2 border-amber-600 bg-amber-400/45 mix-blend-multiply transition-all duration-75"
          key={`tts-word-${rect.x}-${rect.y}-${rectIdx}`}
          style={{
            height: rect.h * height,
            left: rect.x * width,
            top: rect.y * height,
            width: rect.w * width,
          }}
        />
      ))}

      {/* Flash-highlight pulse animation */}
      {flashedSentence
        ? flashedSentence.rects.map((rect, rectIdx) => (
            <div
              className="animate-flash-highlight pointer-events-none absolute rounded-[3px] bg-amber-400/60 ring-2 ring-amber-500/80"
              key={`flash-${flashedSentence.id}-${rect.x}-${rect.y}-${rectIdx}`}
              style={{
                height: rect.h * height,
                left: rect.x * width,
                top: rect.y * height,
                width: rect.w * width,
              }}
            />
          ))
        : null}

      {/* Inline left-margin Play from here button on sentence hover or pin */}
      {targetPlaySentence && hoverPlayPosition ? (
        <button
          aria-label="Play from here"
          className={cn(
            "pointer-events-auto absolute z-30 flex size-[26px] cursor-pointer items-center justify-center rounded-full border bg-white/95 text-zinc-700 shadow-md transition-all duration-100",
            pinnedSentence?.id === targetPlaySentence.id
              ? "border-amber-400 bg-amber-50 text-amber-700 ring-2 ring-amber-400/30"
              : "border-zinc-200/90 hover:border-amber-400 hover:bg-amber-50 hover:text-amber-700",
            "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-amber-500"
          )}
          data-overlay-interactive="true"
          onClick={(event) => {
            event.stopPropagation();
            onPlaySentence(targetPlaySentence.id);
            setPinnedSentenceId(null);
          }}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onMouseEnter={() => {
            playButtonHoveredRef.current = true;
            cancelHoverClear();
          }}
          onMouseLeave={() => {
            playButtonHoveredRef.current = false;
            scheduleHoverClear();
          }}
          style={{
            left: hoverPlayPosition.left,
            top: hoverPlayPosition.top,
          }}
          title={
            listenMode
              ? "Play from here (Click)"
              : "Play from here (Click or Option/Alt + Click)"
          }
          type="button"
        >
          <Play className="ml-0.5 size-3 fill-current" />
        </button>
      ) : null}

      {/* Annotation hover/pinned tooltip */}
      {activeTooltipAnnotation ? (
        <AnnotationTooltipCard
          annotation={activeTooltipAnnotation}
          onClose={() => {
            setPinnedAnnotationId(null);
            setHoveredAnnotationId(null);
          }}
          onDelete={onDeleteAnnotation}
          onMouseEnter={() => {
            tooltipHoveredRef.current = true;
          }}
          onMouseLeave={() => {
            tooltipHoveredRef.current = false;
            setHoveredAnnotationId(null);
          }}
          pageHeight={height}
          pageWidth={width}
        />
      ) : null}
    </div>
  );
};
