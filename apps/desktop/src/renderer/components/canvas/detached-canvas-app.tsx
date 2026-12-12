import { Layers, Loader2, MapPin, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { WindowTitleBar } from "@/components/layout/window-title-bar";

import { useCanvasStore } from "../../store/canvas-store";
import { useWorkspaceStore } from "../../store/workspace-store";
import { ConceptCanvas } from "./concept-canvas";

export interface DetachedCanvasAppProps {
  documentHash?: string;
}

const resolveDocumentHash = (propHash?: string): string => {
  if (propHash) {
    return propHash;
  }
  if (typeof window === "undefined") {
    return "";
  }
  const params = new URLSearchParams(window.location.search);
  return params.get("doc") ?? "";
};

const handleCloseWindow = (): void => {
  void window.desktop.closeDetachedCanvas();
};

export const DetachedCanvasApp = ({
  documentHash: propHash,
}: DetachedCanvasAppProps) => {
  const documentHash = useMemo(() => resolveDocumentHash(propHash), [propHash]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [navFeedback, setNavFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!documentHash) {
      setErrorMessage("No document hash provided for detached canvas window.");
      setIsLoading(false);
      return;
    }

    let cancelled = false;

    const initialize = async (): Promise<void> => {
      try {
        const [settings, canvasState] = await Promise.all([
          window.desktop.getSettings(),
          window.desktop.loadCanvas(documentHash),
        ]);
        if (cancelled) {
          return;
        }
        useWorkspaceStore.getState().setSettings(settings);
        useCanvasStore.getState().setCanvasState(canvasState);
        useCanvasStore.getState().openCanvas("detached");
        setErrorMessage(null);
      } catch (error) {
        if (!cancelled) {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : "Failed to load concept canvas."
          );
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void initialize();

    const unsubscribeSync = window.desktop.onCanvasSync((event) => {
      if (event.documentHash !== documentHash) {
        return;
      }
      if (event.sourceWindow === "detached") {
        return;
      }
      useCanvasStore.getState().applySyncEvent(event, "detached");
    });

    return () => {
      cancelled = true;
      unsubscribeSync();
    };
  }, [documentHash]);

  const handleNavigatePdf = useCallback(
    (pageNumber: number, sentenceId?: string) => {
      if (!documentHash) {
        return;
      }

      if (typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel(
          `pdf-reader-navigate-${documentHash}`
        );
        const message = {
          flashHighlight: true,
          pageNumber,
          sentenceId,
          type: "navigate_to_location",
        };
        /* oxlint-disable-next-line unicorn/require-post-message-target-origin */
        channel.postMessage(message);
        channel.close();
      }

      void window.desktop.updateReadingProgress({
        documentHash,
        lastPage: pageNumber,
        lastSentenceId: sentenceId,
      });

      setNavFeedback(`Jumped main reader to p. ${pageNumber}`);
      setTimeout(() => {
        setNavFeedback((prev) =>
          prev === `Jumped main reader to p. ${pageNumber}` ? null : prev
        );
      }, 2200);
    },
    [documentHash]
  );

  if (isLoading) {
    return (
      <main className="flex h-screen w-screen flex-col items-center justify-center gap-3 bg-zinc-950 text-zinc-200">
        <Loader2 className="h-6 w-6 animate-spin text-sky-400" />
        <p className="text-sm text-zinc-400">Loading concept canvas...</p>
      </main>
    );
  }

  if (errorMessage) {
    return (
      <main className="flex h-screen w-screen flex-col items-center justify-center gap-3 bg-zinc-950 p-6 text-zinc-200">
        <Layers className="h-7 w-7 text-rose-400" />
        <p className="max-w-md text-center text-sm text-rose-300">
          {errorMessage}
        </p>
        <button
          className="rounded-md border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
          onClick={handleCloseWindow}
          type="button"
        >
          Close Window
        </button>
      </main>
    );
  }

  return (
    <main className="mac-window-shell text-foreground flex h-screen w-screen flex-col overflow-hidden">
      <WindowTitleBar
        left={
          <div className="text-muted-foreground flex min-w-0 items-center gap-2 text-[11px]">
            <span className="bg-positive inline-block h-2 w-2 shrink-0 rounded-full" />
            <span className="truncate">
              Detached Concept Canvas · Synced in real time
            </span>
          </div>
        }
        right={
          <div className="flex items-center gap-2">
            {navFeedback ? (
              <span className="bg-warm/15 text-warm inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-medium">
                <MapPin className="h-2.5 w-2.5" />
                {navFeedback}
              </span>
            ) : null}
            <button
              aria-label="Close detached canvas window"
              className="text-muted-foreground hover:text-foreground inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11px] transition-colors hover:bg-white/[0.08]"
              onClick={handleCloseWindow}
              type="button"
            >
              <span>Close</span>
              <X className="h-3 w-3" />
            </button>
          </div>
        }
      />

      <div className="min-h-0 flex-1">
        <ConceptCanvas
          onNavigatePdf={handleNavigatePdf}
          windowMode="detached"
        />
      </div>
    </main>
  );
};
