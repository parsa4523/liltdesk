// Adapted from TuffUI Segmented control (https://tuffui.com)
import { MotionConfig, motion } from "motion/react";
import type { KeyboardEvent, ReactNode } from "react";
import { useId, useRef, useState } from "react";

import { spring } from "@/lib/motion-tokens";
import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

export interface SegmentedProps<T extends string = string> {
  options: readonly SegmentedOption<T>[];
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  /** Accessible name for the group. */
  label: string;
  size?: "xs" | "sm" | "md";
  fullWidth?: boolean;
  className?: string;
}

const SIZE_CLASSES = {
  md: { btn: "px-3.5 text-[13px]", root: "h-9" },
  sm: { btn: "px-3 text-xs", root: "h-8" },
  xs: { btn: "px-2.5 text-[11px]", root: "h-7" },
} as const;

/**
 * Segmented control with a bounce-free spring sliding pill.
 */
export const Segmented = <T extends string = string>({
  options,
  value: valueProp,
  defaultValue,
  onValueChange,
  label,
  size = "sm",
  fullWidth = false,
  className,
}: SegmentedProps<T>) => {
  const [inner, setInner] = useState<T | undefined>(
    defaultValue ?? options[0]?.value
  );
  const value = valueProp ?? inner;
  const [instant, setInstant] = useState(false);
  const pillId = useId();
  const ref = useRef<HTMLDivElement>(null);

  const select = (next: T, fromKeyboard: boolean): void => {
    setInstant(fromKeyboard);
    if (valueProp === undefined) {
      setInner(next);
    }
    onValueChange?.(next);
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    const stepMap: Record<string, number | undefined> = {
      ArrowDown: 1,
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -1,
    };
    const step = stepMap[event.key];
    if (!step) {
      return;
    }
    event.preventDefault();
    const enabled = options.filter((o) => !o.disabled);
    const at = enabled.findIndex((o) => o.value === value);
    const next = enabled[(at + step + enabled.length) % enabled.length];
    if (!next) {
      return;
    }
    select(next.value, true);
    ref.current
      ?.querySelector<HTMLButtonElement>(`[data-value="${next.value}"]`)
      ?.focus();
  };

  return (
    <MotionConfig reducedMotion="user">
      <div
        aria-label={label}
        className={cn(
          "bg-foreground/[0.06] inline-flex items-center rounded-full p-0.5",
          SIZE_CLASSES[size].root,
          fullWidth && "flex w-full",
          className
        )}
        onKeyDown={handleKeyDown}
        ref={ref}
        role="radiogroup"
      >
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              aria-checked={active}
              className={cn(
                "relative inline-flex h-full cursor-pointer items-center justify-center rounded-full font-medium transition-[color,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] select-none active:scale-[0.97] disabled:opacity-40",
                SIZE_CLASSES[size].btn,
                fullWidth && "flex-1",
                active
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
              data-value={option.value}
              disabled={option.disabled}
              key={option.value}
              onClick={(event) => {
                select(option.value, event.detail === 0);
              }}
              role="radio"
              tabIndex={active ? 0 : -1}
              type="button"
            >
              {active ? (
                <motion.span
                  className="bg-surface-raised absolute inset-0 rounded-full shadow-xs shadow-black/25"
                  layoutId={pillId}
                  transition={instant ? { duration: 0 } : spring}
                />
              ) : null}
              <span className="relative z-10 inline-flex items-center gap-1.5">
                {option.label}
              </span>
            </button>
          );
        })}
      </div>
    </MotionConfig>
  );
};
