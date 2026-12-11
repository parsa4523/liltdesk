import {
  Download,
  FolderOpen,
  Headphones,
  Loader2,
  PanelRight,
  Search,
  Settings,
  Shapes,
  Sparkles,
} from "lucide-react";
import type { ReactNode } from "react";

import { KeyCombo, useIsMac } from "@/components/ui/key-hint";
import { TooltipHint } from "@/components/ui/tooltip-hint";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/store/canvas-store";
import { useTtsStore } from "@/store/tts-store";
import { useWorkspaceStore } from "@/store/workspace-store";

export interface IconRailProps {
  onOpenPdf: () => void;
}

interface RailButtonProps {
  active?: boolean;
  badge?: number;
  disabled?: boolean;
  highlightDot?: boolean;
  icon: ReactNode;
  label: string;
  onClick: () => void;
  shortcut?: string;
}

const RailButton = ({
  active = false,
  badge,
  disabled = false,
  highlightDot = false,
  icon,
  label,
  onClick,
  shortcut,
}: RailButtonProps) => (
  <TooltipHint
    content={
      <span className="inline-flex items-center gap-2">
        <span>{label}</span>
        {shortcut ? <KeyCombo keys={shortcut} /> : null}
      </span>
    }
    side="right"
  >
    <button
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "relative flex size-9 cursor-pointer items-center justify-center rounded-xl transition-[background-color,color,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] select-none active:scale-[0.94] disabled:pointer-events-none disabled:opacity-35",
        active
          ? "text-foreground bg-white/[0.11] shadow-xs shadow-black/20"
          : "text-muted-foreground hover:text-foreground hover:bg-white/[0.06]"
      )}
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {icon}
      {highlightDot ? (
        <span className="absolute top-1.5 right-1.5 flex size-2">
          <span className="bg-warm absolute inline-flex size-full animate-ping rounded-full opacity-75" />
          <span className="bg-warm relative inline-flex size-2 rounded-full" />
        </span>
      ) : null}
      {!highlightDot && badge !== undefined && badge > 0 ? (
        <span className="text-foreground absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-white/[0.16] px-1 font-mono text-[9px] font-semibold">
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </button>
  </TooltipHint>
);

export const IconRail = ({ onOpenPdf }: IconRailProps) => {
  const isMac = useIsMac();
  const document = useWorkspaceStore((s) => s.document);
  const isOpeningDocument = useWorkspaceStore((s) => s.isOpeningDocument);
  const aiPanelOpen = useWorkspaceStore((s) => s.aiPanelOpen);
  const tocOpen = useWorkspaceStore((s) => s.tocOpen);
  const audioBarOpen = useWorkspaceStore((s) => s.audioBarOpen);
  const settings = useWorkspaceStore((s) => s.settings);
  const toggleAiPanel = useWorkspaceStore((s) => s.toggleAiPanel);
  const toggleToc = useWorkspaceStore((s) => s.toggleToc);
  const toggleAudioBar = useWorkspaceStore((s) => s.toggleAudioBar);
  const setCommandPaletteOpen = useWorkspaceStore(
    (s) => s.setCommandPaletteOpen
  );
  const setExportDialogOpen = useWorkspaceStore((s) => s.setExportDialogOpen);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);

  const canvasOpen = useCanvasStore((s) => s.isOpen);
  const updatedByAi = useCanvasStore((s) => s.updatedByAi);
  const toggleCanvas = useCanvasStore((s) => s.toggleCanvas);

  const playback = useTtsStore((s) => s.playback);
  const isPlayingActively = playback.isPlaying && !playback.isPaused;

  return (
    <nav
      aria-label="Workspace navigation"
      className={cn(
        "mac-rail flex w-[54px] shrink-0 flex-col items-center border-r border-white/[0.06] pb-3 select-none [app-region:drag]",
        isMac ? "pt-11" : "pt-3"
      )}
    >
      {/* Minimalist studio emblem */}
      <div
        aria-hidden="true"
        className="text-foreground/90 mb-4 flex size-8 items-center justify-center rounded-full border border-white/[0.14] bg-white/[0.04]"
      >
        <svg className="size-4" fill="none" viewBox="0 0 24 24">
          <circle
            cx="12"
            cy="12"
            r="8.5"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <circle cx="12" cy="12" fill="currentColor" r="2.2" />
        </svg>
      </div>

      {/* Primary workspace controls */}
      <div className="flex flex-col items-center gap-1.5 [app-region:no-drag]">
        <RailButton
          disabled={isOpeningDocument}
          icon={
            isOpeningDocument ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <FolderOpen className="size-4" />
            )
          }
          label="Open PDF"
          onClick={onOpenPdf}
          shortcut="mod+o"
        />

        <RailButton
          active={aiPanelOpen}
          icon={<Sparkles className="size-4" />}
          label="AI Companion"
          onClick={toggleAiPanel}
          shortcut="mod+shift+a"
        />

        <RailButton
          active={tocOpen}
          icon={<PanelRight className="size-4" />}
          label="Document Outline & Notes"
          onClick={toggleToc}
          shortcut="mod+\\"
        />

        <RailButton
          active={canvasOpen}
          disabled={!document}
          highlightDot={updatedByAi}
          icon={<Shapes className="size-4" />}
          label="Concept Canvas"
          onClick={() => toggleCanvas(settings.canvas.preferredRevealMode)}
          shortcut="mod+shift+c"
        />

        <RailButton
          icon={<Search className="size-4" />}
          label="Search & Commands"
          onClick={() => setCommandPaletteOpen(true)}
          shortcut="mod+k"
        />

        <RailButton
          disabled={!document}
          icon={<Download className="size-4" />}
          label="Export Study Bundle"
          onClick={() => setExportDialogOpen(true)}
        />
      </div>

      {/* Bottom utility actions */}
      <div className="mt-auto flex flex-col items-center gap-1.5 [app-region:no-drag]">
        <RailButton
          active={audioBarOpen && Boolean(document)}
          disabled={!document}
          highlightDot={isPlayingActively}
          icon={<Headphones className="size-4" />}
          label={audioBarOpen ? "Hide Audio Dock" : "Show Audio Dock"}
          onClick={toggleAudioBar}
        />

        <RailButton
          icon={<Settings className="size-4" />}
          label="Settings"
          onClick={() => setSettingsOpen(true)}
          shortcut="mod+,"
        />
      </div>
    </nav>
  );
};
