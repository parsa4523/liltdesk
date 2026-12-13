import { useCallback, useEffect } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { Toaster, toast } from "sonner";
import { tinykeys } from "tinykeys";

import type { AgentUiCommand } from "../shared/ipc";
import type { ReadingContextSnapshot } from "../shared/types/ai";
import type {
  CanvasElementUpsertInput,
  CanvasMermaidInput,
  CanvasSceneSummary,
} from "../shared/types/canvas";
import { ConceptCanvas } from "./components/canvas/concept-canvas";
import { FloatingCanvasOverlay } from "./components/canvas/floating-canvas-overlay";
import { AiChatPanel } from "./components/chat/ai-chat-panel";
import { CommandPalette } from "./components/layout/command-palette";
import { ExportDialog } from "./components/layout/export-dialog";
import { IconRail } from "./components/layout/icon-rail";
import { SettingsDialog } from "./components/layout/settings-dialog";
import { TopBar } from "./components/layout/top-bar";
import { TtsTransportBar } from "./components/layout/tts-transport-bar";
import { WindowTitleBar } from "./components/layout/window-title-bar";
import { PdfViewport } from "./components/pdf/pdf-viewport";
import { TocSidebar } from "./components/pdf/toc-sidebar";
import { TooltipProvider } from "./components/ui/tooltip";
import { useCanvasStore } from "./store/canvas-store";
import { useChatStore } from "./store/chat-store";
import { useTtsStore } from "./store/tts-store";
import { useWorkspaceStore } from "./store/workspace-store";

const DETACHED_NAV_CHANNEL = "pdf-reader:detached-nav";

const isTypingTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    target.isContentEditable
  );
};

const buildLiveReadingContext = (): ReadingContextSnapshot | null => {
  const workspace = useWorkspaceStore.getState();
  const tts = useTtsStore.getState();
  const canvas = useCanvasStore.getState();
  const doc = workspace.document;
  if (!doc) {
    return null;
  }

  let activeSentenceText: string | undefined;
  let surroundingSentences:
    | { id: string; pageNumber: number; text: string }[]
    | undefined;

  if (tts.playback.activeSentenceId) {
    const idx = doc.sentences.findIndex(
      (s) => s.id === tts.playback.activeSentenceId
    );
    if (idx !== -1) {
      activeSentenceText = doc.sentences[idx]?.rawText;
      const start = Math.max(0, idx - 2);
      const end = Math.min(doc.sentences.length, idx + 3);
      surroundingSentences = doc.sentences.slice(start, end).map((s) => ({
        id: s.id,
        pageNumber: s.pageNumber,
        text: s.rawText,
      }));
    }
  }

  const activeBoard = canvas.canvasState?.boards.find(
    (b) => b.id === canvas.canvasState?.activeBoardId
  );

  return workspace.buildReadingContextSnapshot({
    canvas: activeBoard
      ? {
          boardId: activeBoard.id,
          boardName: activeBoard.name,
          isOpen: canvas.isOpen,
          selectedElementIds: canvas.selectedElementIds,
          selectedLabels: [],
          totalElements: activeBoard.elements.filter((el) => !el.isDeleted)
            .length,
        }
      : undefined,
    tts: {
      activePageNumber: tts.playback.activePageNumber ?? undefined,
      activeSentenceId: tts.playback.activeSentenceId ?? undefined,
      activeSentenceText,
      isPlaying: tts.playback.isPlaying,
      surroundingSentences,
    },
  });
};

const waitMs = async (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<null>();
  setTimeout(() => {
    resolve(null);
  }, ms);
  await promise;
};

const refreshLocalModels = async (): Promise<void> => {
  const models = await window.desktop.listLocalModels();
  useTtsStore.getState().setLocalModels(models);
};

const handleControlTtsCommand = async (
  command: Extract<AgentUiCommand, { type: "control_tts" }>
): Promise<{ action: string; ok: true }> => {
  const tts = useTtsStore.getState();
  switch (command.action) {
    case "pause": {
      await tts.pause();
      break;
    }
    case "resume": {
      await tts.resume();
      break;
    }
    case "play":
    case "jump": {
      await tts.playFromSentence(command.sentenceId);
      break;
    }
    case "speak_explanation": {
      if (command.text) {
        await tts.speakExplanationAndResume(command.text);
      }
      break;
    }
    default: {
      break;
    }
  }
  return { action: command.action, ok: true };
};

const handleCanvasGetSceneCommand = (
  includeSnapshot: boolean
): Promise<CanvasSceneSummary> => {
  const canvas = useCanvasStore.getState();
  if (canvas.controller) {
    return canvas.controller.getSceneSummary(includeSnapshot);
  }
  const activeBoard = canvas.canvasState?.boards.find(
    (b) => b.id === canvas.canvasState?.activeBoardId
  );
  return Promise.resolve({
    boardId: activeBoard?.id ?? "main",
    boardName: activeBoard?.name ?? "Main Concept Map",
    edges: [],
    nodes: [],
    selectedElementIds: canvas.selectedElementIds,
    totalElements:
      activeBoard?.elements.filter((el) => !el.isDeleted).length ?? 0,
  });
};

const revealCanvasAndGetController = async (reveal?: boolean) => {
  const workspace = useWorkspaceStore.getState();
  const canvas = useCanvasStore.getState();
  const shouldReveal = reveal ?? workspace.settings.canvas.autoRevealOnAiWrite;
  if (shouldReveal) {
    if (workspace.settings.canvas.preferredRevealMode === "detached") {
      const docHash = workspace.document?.metadata.documentHash;
      if (docHash) {
        await window.desktop.openDetachedCanvas(docHash);
      }
    } else {
      canvas.openCanvas(workspace.settings.canvas.preferredRevealMode);
    }
  }

  // Give freshly revealed canvas a micro-tick to mount Excalidraw handle if needed
  let ctrl = useCanvasStore.getState().controller;
  if (!ctrl) {
    await waitMs(120);
    ctrl = useCanvasStore.getState().controller;
  }
  return ctrl;
};

const handleCanvasUpsertCommand = async (input: CanvasElementUpsertInput) => {
  const ctrl = await revealCanvasAndGetController(input.reveal);
  if (!ctrl) {
    return { addedIds: [], totalElements: 0 };
  }
  const result = await ctrl.upsertElements(input);
  useCanvasStore.setState({ updatedByAi: true });
  return result;
};

const handleCanvasMermaidCommand = async (input: CanvasMermaidInput) => {
  const ctrl = await revealCanvasAndGetController(input.reveal);
  if (!ctrl) {
    return { addedIds: [], totalElements: 0 };
  }
  const result = await ctrl.createFromMermaid(input);
  useCanvasStore.setState({ updatedByAi: true });
  return result;
};

const handleAgentUiCommand = async (
  command: AgentUiCommand
): Promise<unknown> => {
  const workspace = useWorkspaceStore.getState();

  switch (command.type) {
    case "get_reading_context": {
      return buildLiveReadingContext();
    }

    case "inspect_page_visual": {
      if (!workspace.viewportController) {
        throw new Error("PDF viewport is not ready for visual inspection.");
      }
      const imageBase64 = await workspace.viewportController.capturePageVisual(
        command.pageNumber,
        command.regionBbox
      );
      return { imageBase64 };
    }

    case "navigate_to_location": {
      workspace.navigateToLocation(
        command.pageNumber,
        command.sentenceId,
        command.flashHighlight ?? true
      );
      return { navigated: true, pageNumber: command.pageNumber };
    }

    case "annotation_created": {
      workspace.addAnnotation(command.annotation);
      toast.success(
        `AI highlighted passage on page ${command.annotation.pageNumber}`
      );
      return { added: true };
    }

    case "control_tts": {
      return handleControlTtsCommand(command);
    }

    case "canvas_get_scene": {
      return handleCanvasGetSceneCommand(command.includeSnapshot);
    }

    case "canvas_upsert_elements": {
      return handleCanvasUpsertCommand(command.input);
    }

    case "canvas_create_from_mermaid": {
      return handleCanvasMermaidCommand(command.input);
    }

    default: {
      return null;
    }
  }
};

export const App = () => {
  const tocOpen = useWorkspaceStore((s) => s.tocOpen);
  const aiPanelOpen = useWorkspaceStore((s) => s.aiPanelOpen);
  const activeDocument = useWorkspaceStore((s) => s.document);
  const currentPage = useWorkspaceStore((s) => s.currentPage);
  const canvasOpen = useCanvasStore((s) => s.isOpen);
  const canvasDisplayMode = useCanvasStore((s) => s.displayMode);

  const openDocumentByPath = useCallback(
    async (filePath: string, preferredThreadId?: string) => {
      const workspace = useWorkspaceStore.getState();
      workspace.setIsOpeningDocument(true);
      try {
        const [parsed, bytes] = await Promise.all([
          window.desktop.openDocument(filePath),
          window.desktop.readDocumentBytes(filePath),
        ]);

        workspace.setDocument(parsed, bytes);
        useChatStore.getState().resetForDocument();

        const [
          recentDocs,
          annotations,
          skipRules,
          canvasState,
          threads,
          ragStatus,
          recentChatThreads,
        ] = await Promise.all([
          window.desktop.listRecentDocuments(),
          window.desktop.listAnnotations(parsed.metadata.documentHash),
          window.desktop.getDocumentSkipRules(parsed.metadata.documentHash),
          window.desktop.loadCanvas(parsed.metadata.documentHash),
          window.desktop.listChatThreads(parsed.metadata.documentHash),
          window.desktop.getRagStatus(parsed.metadata.documentHash),
          window.desktop.listRecentChatThreads(30),
        ]);

        workspace.setRecentDocuments(recentDocs);
        workspace.setAnnotations(annotations);
        workspace.setRagStatus(ragStatus);
        useCanvasStore.getState().setCanvasState(canvasState);
        useTtsStore
          .getState()
          .loadDocumentSentences(
            parsed.metadata.documentHash,
            parsed.sentences,
            skipRules
          );

        let activeThread = preferredThreadId
          ? threads.find((t) => t.id === preferredThreadId)
          : undefined;
        if (!activeThread) {
          [activeThread] = threads;
        }
        if (!activeThread) {
          activeThread = await window.desktop.createChatThread(
            parsed.metadata.documentHash,
            "Reading Session"
          );
        }
        const finalThreads = threads.length > 0 ? threads : [activeThread];
        useChatStore.getState().setThreads(finalThreads);
        useChatStore.getState().setRecentThreads(recentChatThreads);
        useChatStore.getState().setActiveThreadId(activeThread.id);
        const messages = await window.desktop.listChatMessages(
          parsed.metadata.documentHash,
          activeThread.id
        );
        useChatStore.getState().setMessages(messages);

        const recentEntry = recentDocs.find(
          (item) => item.documentHash === parsed.metadata.documentHash
        );
        if (recentEntry && recentEntry.lastPage > 1) {
          workspace.setCurrentPage(recentEntry.lastPage);
        }

        toast.success(`Opened "${parsed.metadata.title}"`);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "Failed to open PDF document"
        );
      } finally {
        workspace.setIsOpeningDocument(false);
      }
    },
    []
  );

  const handleOpenPdfPicker = useCallback(async () => {
    const filePath = await window.desktop.pickPdfFile();
    if (filePath) {
      await openDocumentByPath(filePath);
    }
  }, [openDocumentByPath]);

  // Initial bootstrap: fast local state first, then voices asynchronously
  useEffect(() => {
    if (!window.desktop) {
      return;
    }
    let active = true;
    const bootstrapFast = async () => {
      try {
        const [settings, secretStatuses, recentDocs, localModels] =
          await Promise.all([
            window.desktop.getSettings(),
            window.desktop.getSecretStatuses(),
            window.desktop.listRecentDocuments(),
            window.desktop.listLocalModels(),
          ]);

        if (!active) {
          return;
        }
        const workspace = useWorkspaceStore.getState();
        workspace.setSettings(settings);
        workspace.setSecretStatuses(secretStatuses);
        workspace.setRecentDocuments(recentDocs);

        const tts = useTtsStore.getState();
        tts.setLocalModels(localModels);
        tts.setVoice(settings.tts.providerId, settings.tts.voiceId);
        tts.setSpeed(settings.tts.speed);
        tts.setSkipRules(settings.tts.defaultSkipRules);

        useCanvasStore
          .getState()
          .setDisplayMode(settings.canvas.preferredRevealMode);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "Failed to initialize app"
        );
      }
    };

    const bootstrapVoices = async () => {
      try {
        const voices = await window.desktop.listVoices();
        if (active) {
          useTtsStore.getState().setVoices(voices);
        }
      } catch {
        // Non-blocking: voice picker can retry on demand
      }
    };

    const bootstrapLocalModelsAndChats = async () => {
      try {
        const [discovered, remoteModels, recentChats] = await Promise.all([
          window.desktop.discoverLocalModels().catch(() => []),
          window.desktop.fetchProviderModels().catch(() => []),
          window.desktop.listRecentChatThreads(30).catch(() => []),
        ]);
        if (!active) {
          return;
        }
        const workspace = useWorkspaceStore.getState();
        workspace.setDiscoveredLocalModels(discovered);
        workspace.setRemoteProviderModels(remoteModels);
        useChatStore.getState().setRecentThreads(recentChats);
      } catch {
        // Non-blocking background discovery
      }
    };

    void bootstrapFast();
    void bootstrapVoices();
    void bootstrapLocalModelsAndChats();
    return () => {
      active = false;
    };
  }, []);

  // Main -> Renderer push event subscriptions + Agent UI command bridge
  useEffect(() => {
    if (!window.desktop) {
      return;
    }
    const unsubs: (() => void)[] = [
      window.desktop.onDocumentUpdated((updatedDoc) => {
        const workspace = useWorkspaceStore.getState();
        if (
          workspace.document?.metadata.documentHash ===
          updatedDoc.metadata.documentHash
        ) {
          workspace.updateParsedDocument(updatedDoc);
          useTtsStore
            .getState()
            .refreshDocumentSentences(
              updatedDoc.metadata.documentHash,
              updatedDoc.sentences
            );
        }
      }),

      window.desktop.onIngestionProgress((progress) => {
        useWorkspaceStore.getState().setIngestionProgress(progress);
        if (progress.stage === "complete") {
          setTimeout(() => {
            useWorkspaceStore.getState().setIngestionProgress(null);
          }, 1500);
        }
      }),

      window.desktop.onRagStatus((status) => {
        if (
          status.documentHash &&
          status.documentHash ===
            useWorkspaceStore.getState().document?.metadata.documentHash
        ) {
          useWorkspaceStore.getState().setRagStatus(status);
        }
      }),

      window.desktop.onAiStream((event) => {
        useChatStore.getState().handleStreamEvent(event);
      }),

      window.desktop.onModelDownload((progress) => {
        useTtsStore.getState().setDownloadProgress(progress);
        if (progress.status === "complete") {
          void refreshLocalModels();
        }
      }),

      window.desktop.onTtsLiveRange((event) => {
        useTtsStore.getState().handleLiveRangeEvent(event);
      }),

      window.desktop.onCanvasSync((event) => {
        const preferredMode =
          useWorkspaceStore.getState().settings.canvas.preferredRevealMode;
        useCanvasStore.getState().applySyncEvent(event, preferredMode);
      }),

      window.desktop.onAgentCommand((command: AgentUiCommand) => {
        const executeCommand = async () => {
          try {
            const data = await handleAgentUiCommand(command);
            await window.desktop.replyAgentCommand(command.correlationId, {
              data,
              ok: true,
            });
          } catch (error) {
            await window.desktop.replyAgentCommand(command.correlationId, {
              error:
                error instanceof Error
                  ? error.message
                  : "Renderer command failed",
              ok: false,
            });
          }
        };
        void executeCommand();
      }),
    ];

    return () => {
      for (const unsub of unsubs) {
        unsub();
      }
    };
  }, []);

  // Persist reading progress when page changes
  useEffect(() => {
    if (!activeDocument) {
      return;
    }
    const unsubscribe = useWorkspaceStore.subscribe((state, prev) => {
      if (
        state.document &&
        state.currentPage !== prev.currentPage &&
        state.currentPage >= 1
      ) {
        void window.desktop.updateReadingProgress({
          documentHash: state.document.metadata.documentHash,
          lastPage: state.currentPage,
          lastSentenceId:
            useTtsStore.getState().playback.activeSentenceId ?? undefined,
        });
      }
    });
    return unsubscribe;
  }, [activeDocument]);

  // Listen for anchor jump events from detached canvas window
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") {
      return;
    }
    const channel = new BroadcastChannel(DETACHED_NAV_CHANNEL);
    const handleMessage = (event: MessageEvent) => {
      const payload = event.data as
        | { documentHash?: string; pageNumber?: number; sentenceId?: string }
        | undefined;
      const currentHash =
        useWorkspaceStore.getState().document?.metadata.documentHash;
      if (
        payload?.pageNumber &&
        (!payload.documentHash || payload.documentHash === currentHash)
      ) {
        useWorkspaceStore
          .getState()
          .navigateToLocation(payload.pageNumber, payload.sentenceId, true);
      }
    };
    channel.addEventListener("message", handleMessage);
    return () => {
      channel.removeEventListener("message", handleMessage);
      channel.close();
    };
  }, []);

  // Cross-platform keyboard shortcuts via tinykeys
  useEffect(() => {
    const unsubscribe = tinykeys(window, {
      "$mod+,": (event) => {
        event.preventDefault();
        useWorkspaceStore.getState().setSettingsOpen(true);
      },
      "$mod+Shift+A": (event) => {
        event.preventDefault();
        useWorkspaceStore.getState().toggleAiPanel();
      },
      "$mod+Shift+C": (event) => {
        event.preventDefault();
        const preferredMode =
          useWorkspaceStore.getState().settings.canvas.preferredRevealMode;
        useCanvasStore.getState().toggleCanvas(preferredMode);
      },
      "$mod+\\": (event) => {
        event.preventDefault();
        useWorkspaceStore.getState().toggleToc();
      },
      "$mod+k": (event) => {
        event.preventDefault();
        const ws = useWorkspaceStore.getState();
        ws.setCommandPaletteOpen(!ws.commandPaletteOpen);
      },
      "$mod+o": (event) => {
        event.preventDefault();
        void handleOpenPdfPicker();
      },
      f: (event) => {
        if (isTypingTarget(event.target)) {
          return;
        }
        const tts = useTtsStore.getState();
        if (tts.playback.activeSentenceId && !tts.playback.autoFollow) {
          event.preventDefault();
          tts.setAutoFollow(true);
          useWorkspaceStore
            .getState()
            .navigateToLocation(
              tts.playback.activePageNumber ?? 1,
              tts.playback.activeSentenceId,
              false
            );
        }
      },
    });
    return unsubscribe;
  }, [handleOpenPdfPicker]);

  const handleCanvasNavigatePdf = useCallback(
    (pageNumber: number, sentenceId?: string) => {
      useWorkspaceStore
        .getState()
        .navigateToLocation(pageNumber, sentenceId, true);
    },
    []
  );

  const showDockedCanvas = canvasOpen && canvasDisplayMode === "docked";
  let centerPanelDefaultSize = "100%";
  if (aiPanelOpen && tocOpen) {
    centerPanelDefaultSize = "53%";
  } else if (aiPanelOpen || tocOpen) {
    centerPanelDefaultSize = "74%";
  }

  return (
    <TooltipProvider delay={260}>
      <div className="mac-window-shell text-foreground flex h-screen w-screen flex-col overflow-hidden">
        {/* Cross-platform unified titlebar accounting for macOS traffic lights and Windows/Linux window controls */}
        <WindowTitleBar
          left={
            <div className="flex min-w-0 items-center gap-2">
              <div
                aria-hidden="true"
                className="text-foreground/85 flex size-5 shrink-0 items-center justify-center rounded-full border border-white/[0.14] bg-white/[0.04]"
              >
                <svg className="size-3" fill="none" viewBox="0 0 24 24">
                  <circle
                    cx="12"
                    cy="12"
                    r="8.5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  />
                  <circle cx="12" cy="12" fill="currentColor" r="2.2" />
                </svg>
              </div>
              <span className="text-foreground/90 truncate text-xs font-medium tracking-tight">
                {activeDocument ? activeDocument.metadata.title : "PDF Reader"}
              </span>
              {activeDocument ? (
                <span className="text-muted-foreground/75 hidden shrink-0 font-mono text-[10px] sm:inline">
                  p. {currentPage} / {activeDocument.metadata.pageCount}
                </span>
              ) : null}
            </div>
          }
        />

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Far-left workspace icon rail */}
          <IconRail
            onOpenPdf={() => {
              void handleOpenPdfPicker();
            }}
          />

          {/* Main 3-zone spatial workspace: Left Outline & Inspector | Center Paper Studio | Right AI Companion */}
          <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <Group className="h-full w-full" orientation="horizontal">
              {tocOpen ? (
                <>
                  <Panel
                    defaultSize="20%"
                    id="left-inspector"
                    maxSize="32%"
                    minSize="14%"
                  >
                    <TocSidebar
                      onOpenFilePath={openDocumentByPath}
                      onOpenFilePicker={handleOpenPdfPicker}
                    />
                  </Panel>
                  <Separator className="group relative w-1.5 cursor-col-resize bg-transparent transition-colors">
                    <div className="mx-auto h-full w-px bg-white/[0.06] transition-colors group-hover:bg-white/[0.22]" />
                  </Separator>
                </>
              ) : null}

              <Panel
                defaultSize={centerPanelDefaultSize}
                id="center-paper"
                minSize="34%"
              >
                <div className="flex h-full w-full flex-col px-1.5 pt-1.5 pb-2">
                  <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl bg-[#f4f4f2] text-zinc-900 shadow-2xl ring-1 shadow-black/45 ring-white/[0.1]">
                    <TopBar
                      onOpenPdf={() => {
                        void handleOpenPdfPicker();
                      }}
                    />

                    <div className="relative min-h-0 flex-1 overflow-hidden">
                      <PdfViewport
                        onOpenFilePath={openDocumentByPath}
                        onOpenFilePicker={handleOpenPdfPicker}
                      />
                      <FloatingCanvasOverlay
                        onNavigatePdf={handleCanvasNavigatePdf}
                      />
                      <TtsTransportBar />
                    </div>
                  </div>
                </div>
              </Panel>

              {showDockedCanvas ? (
                <>
                  <Separator className="group relative w-1.5 cursor-col-resize bg-transparent transition-colors">
                    <div className="mx-auto h-full w-px bg-white/[0.06] transition-colors group-hover:bg-white/[0.22]" />
                  </Separator>
                  <Panel
                    defaultSize="30%"
                    id="docked-canvas"
                    maxSize="50%"
                    minSize="20%"
                  >
                    <div className="h-full w-full pt-1.5 pr-1.5 pb-2">
                      <div className="bg-surface-inset h-full w-full overflow-hidden rounded-2xl border border-white/[0.08] shadow-xl shadow-black/35">
                        <ConceptCanvas
                          onNavigatePdf={handleCanvasNavigatePdf}
                          windowMode="main"
                        />
                      </div>
                    </div>
                  </Panel>
                </>
              ) : null}

              {aiPanelOpen ? (
                <>
                  <Separator className="group relative w-1.5 cursor-col-resize bg-transparent transition-colors">
                    <div className="mx-auto h-full w-px bg-white/[0.06] transition-colors group-hover:bg-white/[0.22]" />
                  </Separator>
                  <Panel
                    defaultSize="27%"
                    id="right-ai"
                    maxSize="44%"
                    minSize="20%"
                  >
                    <AiChatPanel onOpenDocumentAndThread={openDocumentByPath} />
                  </Panel>
                </>
              ) : null}
            </Group>
          </div>
        </div>

        <CommandPalette onOpenFilePath={openDocumentByPath} />
        <SettingsDialog />
        <ExportDialog />
        <Toaster position="bottom-right" richColors theme="dark" />
      </div>
    </TooltipProvider>
  );
};
