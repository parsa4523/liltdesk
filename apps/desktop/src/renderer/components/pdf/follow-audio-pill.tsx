import { ArrowDown, Volume2 } from "lucide-react";

import { cn } from "../../lib/cn";
import { useTtsStore } from "../../store/tts-store";
import { useWorkspaceStore } from "../../store/workspace-store";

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
        "pointer-events-none absolute inset-x-0 bottom-5 z-30 flex justify-center",
        className
      )}
    >
      <button
        aria-label={`Follow audio on page ${activePageNumber}`}
        className={cn(
          "pointer-events-auto inline-flex items-center gap-2 rounded-full border border-zinc-700/80 bg-zinc-900/95 px-4 py-2 text-xs font-medium text-zinc-100 shadow-lg shadow-black/25 backdrop-blur-md transition-all duration-150",
          "hover:border-amber-400/60 hover:bg-zinc-900 hover:text-amber-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 active:scale-[0.98]"
        )}
        onClick={handleClick}
        type="button"
      >
        <span className="relative flex size-2 items-center justify-center">
          {isPlaying ? (
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-amber-400 opacity-75" />
          ) : null}
          <span className="relative inline-flex size-2 rounded-full bg-amber-400" />
        </span>
        <Volume2 className="size-3.5 text-amber-300" />
        <span>Follow Audio (p. {activePageNumber})</span>
        <ArrowDown className="size-3.5 text-zinc-400" />
      </button>
    </div>
  );
};
