import type { CSSProperties, ReactNode } from "react";
import { useEffect, useState } from "react";

import { useIsMac } from "@/components/ui/key-hint";
import { cn } from "@/lib/utils";

import type { WindowChromeState } from "../../../shared/ipc";

const MAC_TRAFFIC_LIGHT_INSET_PX = 80;
const EDGE_PADDING_PX = 14;
const WINDOWS_OVERLAY_FALLBACK_PX = 140;

export const useWindowChromeState = (): WindowChromeState => {
  const guessedMac = useIsMac();
  const [chromeState, setChromeState] = useState<WindowChromeState>(() => ({
    isFullScreen: false,
    isMaximized: false,
    platform: guessedMac ? "darwin" : "linux",
  }));

  useEffect(() => {
    if (!window.desktop?.getWindowState) {
      return;
    }
    let active = true;

    const loadInitial = async (): Promise<void> => {
      try {
        const state = await window.desktop.getWindowState();
        if (active) {
          setChromeState(state);
        }
      } catch {
        // Keep platform fallback
      }
    };

    void loadInitial();

    const unsub = window.desktop.onWindowState?.((nextState) => {
      if (active) {
        setChromeState(nextState);
      }
    });

    return () => {
      active = false;
      unsub?.();
    };
  }, []);

  return chromeState;
};

export interface WindowTitleBarProps {
  center?: ReactNode;
  className?: string;
  left?: ReactNode;
  right?: ReactNode;
}

/**
 * Cross-platform custom window chrome bar (`38px` tall).
 *
 * - macOS (`darwin`): Reserves `80px` on the left for native traffic lights
 *   (`trafficLightPosition: { x: 14, y: 13 }`), collapsing smoothly to `14px`
 *   in native fullscreen mode when macOS hides the traffic lights.
 * - Windows & Linux: Reserves the right-side overlay inset for native
 *   `titleBarOverlay` minimize/maximize/close buttons using CSS
 *   `env(titlebar-area-*)` with a safe `140px` fallback.
 */
export const WindowTitleBar = ({
  center,
  className,
  left,
  right,
}: WindowTitleBarProps) => {
  const { isFullScreen, platform } = useWindowChromeState();
  const isMac = platform === "darwin";

  const paddingLeft =
    isMac && !isFullScreen
      ? `${MAC_TRAFFIC_LIGHT_INSET_PX}px`
      : `${EDGE_PADDING_PX}px`;

  const paddingRight = isMac
    ? `${EDGE_PADDING_PX}px`
    : `max(${WINDOWS_OVERLAY_FALLBACK_PX}px, calc(100vw - env(titlebar-area-width, calc(100vw - ${WINDOWS_OVERLAY_FALLBACK_PX}px)) - env(titlebar-area-x, 0px)))`;

  const style: CSSProperties = {
    paddingLeft,
    paddingRight,
  };

  return (
    <div
      className={cn(
        "mac-rail flex h-[38px] shrink-0 items-center justify-between gap-3 border-b border-white/[0.06] transition-[padding] duration-150 select-none [app-region:drag]",
        className
      )}
      data-fullscreen={isFullScreen ? "true" : "false"}
      data-platform={platform}
      style={style}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        {left}
      </div>

      {center ? (
        <div className="flex shrink-0 items-center justify-center [app-region:no-drag]">
          {center}
        </div>
      ) : null}

      <div className="flex shrink-0 items-center justify-end gap-1.5 [app-region:no-drag]">
        {right}
      </div>
    </div>
  );
};
