import { useEffect, useRef } from "react";
import { Rnd } from "react-rnd";

import { useCanvasStore } from "../../store/canvas-store";
import { ConceptCanvas } from "./concept-canvas";

const DRAG_HANDLE_CLASS = "floating-canvas-drag-handle";
const DEFAULT_FLOAT_X = 32;
const DEFAULT_FLOAT_Y = 24;
const DEFAULT_FLOAT_WIDTH = 700;
const DEFAULT_FLOAT_HEIGHT = 480;
const MIN_FLOAT_WIDTH = 420;
const MIN_FLOAT_HEIGHT = 300;

export interface FloatingCanvasOverlayProps {
  onNavigatePdf?: (pageNumber: number, sentenceId?: string) => void;
}

const isEditableElement = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    return true;
  }
  return target.isContentEditable;
};

export const FloatingCanvasOverlay = ({
  onNavigatePdf,
}: FloatingCanvasOverlayProps) => {
  const isOpen = useCanvasStore((s) => s.isOpen);
  const displayMode = useCanvasStore((s) => s.displayMode);
  const overlayRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen || displayMode !== "floating") {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") {
        return;
      }
      if (isEditableElement(event.target)) {
        return;
      }
      event.preventDefault();
      useCanvasStore.getState().hideCanvas();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [displayMode, isOpen]);

  if (!isOpen || displayMode !== "floating") {
    return null;
  }

  return (
    <div
      className="pointer-events-none absolute inset-0 z-40 overflow-hidden"
      ref={overlayRef}
    >
      <Rnd
        bounds="parent"
        cancel="button, input, select, textarea"
        className="pointer-events-auto"
        default={{
          height: DEFAULT_FLOAT_HEIGHT,
          width: DEFAULT_FLOAT_WIDTH,
          x: DEFAULT_FLOAT_X,
          y: DEFAULT_FLOAT_Y,
        }}
        dragHandleClassName={DRAG_HANDLE_CLASS}
        minHeight={MIN_FLOAT_HEIGHT}
        minWidth={MIN_FLOAT_WIDTH}
      >
        <div className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-zinc-600/60 bg-zinc-950/95 shadow-2xl ring-1 ring-white/10 backdrop-blur-md">
          <ConceptCanvas
            dragHandleClassName={DRAG_HANDLE_CLASS}
            onNavigatePdf={onNavigatePdf}
            windowMode="main"
          />
        </div>
      </Rnd>
    </div>
  );
};
