import { ArrowDown, Volume2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { useTtsStore } from "@/store/tts-store";
import { useWorkspaceStore } from "@/store/workspace-store";

export interface FollowAudioPillProps {
  activePageNumber?: number | null;
  autoFollow?: boolean;
  isPlaying?: boolean;
  onFollowAudio?: () => void;
  className?: string;
}

export const FollowAudioPill = ({
  activePageNumber: activePageNumberProp,
  autoFollow: autoFollowProp,
  isPlaying: isPlayingProp,
  onFollowAudio,
  className,
}: FollowAudioPillProps) => {
  const playback = useTtsStore((state) => state.playback);
  const setAutoFollow = useTtsStore((state) => state.setAutoFollow);
  const audioBarOpen = useWorkspaceStore((state) => state.audioBarOpen);
  const viewportController = useWorkspaceStore(
    (state) => state.viewportController
  );

  const activePageNumber =
    activePageNumberProp === undefined
      ? playback.activePageNumber
      : activePageNumberProp;
  const autoFollow =
    autoFollowProp === undefined ? playback.autoFollow : autoFollowProp;
  const isPlaying =
    isPlayingProp === undefined ? playback.isPlaying : isPlayingProp;

  if (activePageNumber === null || autoFollow) {
    return null;
  }

  const handleClick = (): void => {
    if (onFollowAudio) {
      onFollowAudio();
      return;
    }
    setAutoFollow(true);
    if (playback.activeSentenceId) {
      viewportController?.scrollToSentence(playback.activeSentenceId, true);
    } else {
      viewportController?.scrollToPage(activePageNumber, true);
    }
  };

  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 z-30 flex justify-center",
        audioBarOpen ? "bottom-17" : "bottom-5",
        className
      )}
    >
      <button
        aria-label={`Follow audio on page ${activePageNumber}`}
        className={cn(
          "mac-glass text-foreground pointer-events-auto inline-flex cursor-pointer items-center gap-2 rounded-full border border-white/[0.14] px-4 py-1.5 text-xs font-medium shadow-xl shadow-black/35 transition-[background-color,transform] duration-150",
          "hover:bg-[#232327] active:scale-[0.97]"
        )}
        onClick={handleClick}
        type="button"
      >
        <span className="relative flex size-2 items-center justify-center">
          {isPlaying ? (
            <span className="bg-warm absolute inline-flex size-full animate-ping rounded-full opacity-75" />
          ) : null}
          <span className="bg-warm relative inline-flex size-2 rounded-full" />
        </span>
        <Volume2 className="text-foreground/85 size-3.5" />
        <span>Follow Audio (p. {activePageNumber})</span>
        <ArrowDown className="text-muted-foreground size-3.5" />
      </button>
    </div>
  );
};
