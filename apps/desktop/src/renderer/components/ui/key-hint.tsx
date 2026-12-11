// Adapted from TuffUI KeyHint (https://tuffui.com)
import type { ComponentProps } from "react";
import { useSyncExternalStore } from "react";

import { cn } from "@/lib/utils";

const SIZES = {
  md: "h-6 min-w-6 px-1.5 text-xs rounded-lg",
  sm: "h-5 min-w-5 px-1 text-[10px] rounded-md",
} as const;

export type KbdProps = ComponentProps<"kbd"> & { size?: keyof typeof SIZES };

/** One key as a small raised chip. */
export const Kbd = ({ size = "sm", className, ...props }: KbdProps) => (
  <kbd
    className={cn(
      "bg-foreground/[0.08] text-muted-foreground inline-flex shrink-0 items-center justify-center font-sans font-medium tabular-nums",
      SIZES[size],
      className
    )}
    {...props}
  />
);

const MAC_PLATFORM_RE = /Mac|iPhone|iPad/u;
const subscribe = () => () => {
  // Platform never changes at runtime.
};
const detectIsMac = (): boolean =>
  typeof navigator !== "undefined" &&
  MAC_PLATFORM_RE.test(navigator.platform || navigator.userAgent);

/** True where the modifier key is Command (⌘). */
export const useIsMac = (): boolean =>
  useSyncExternalStore(subscribe, detectIsMac, () => true);

const MAC_KEYS: Record<string, string> = {
  alt: "⌥",
  cmd: "⌘",
  ctrl: "⌃",
  mod: "⌘",
  option: "⌥",
  shift: "⇧",
};

const OTHER_KEYS: Record<string, string> = {
  alt: "Alt",
  cmd: "Ctrl",
  ctrl: "Ctrl",
  mod: "Ctrl",
  option: "Alt",
  shift: "Shift",
};

const COMMON_KEYS: Record<string, string> = {
  backspace: "⌫",
  down: "↓",
  enter: "↵",
  esc: "Esc",
  escape: "Esc",
  left: "←",
  return: "↵",
  right: "→",
  space: "Space",
  tab: "Tab",
  up: "↑",
};

export const formatKeys = (combo: string, onMac: boolean): string[] =>
  combo
    .split("+")
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean)
    .map(
      (k) =>
        (onMac ? MAC_KEYS : OTHER_KEYS)[k] ?? COMMON_KEYS[k] ?? k.toUpperCase()
    );

export type KeyComboProps = Omit<ComponentProps<"span">, "children"> & {
  keys: string;
  size?: keyof typeof SIZES;
};

/** A shortcut as separate key chips, adapted to macOS / other platforms. */
export const KeyCombo = ({
  keys,
  size = "sm",
  className,
  ...props
}: KeyComboProps) => {
  const onMac = useIsMac();
  const parts = formatKeys(keys, onMac);
  return (
    <span
      className={cn("inline-flex items-center gap-0.5 align-middle", className)}
      {...props}
    >
      {parts.map((part, idx) => (
        <Kbd aria-hidden="true" key={`${part}-${idx}`} size={size}>
          {part}
        </Kbd>
      ))}
    </span>
  );
};
