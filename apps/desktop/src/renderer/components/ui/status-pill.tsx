// Adapted from TuffUI StatusPill & Tag (https://tuffui.com)
import type { ComponentProps, ComponentType } from "react";

import { cn } from "@/lib/utils";

export type StatusTone =
  | "neutral"
  | "brand"
  | "warm"
  | "positive"
  | "negative"
  | "warning";

const TONE_CLASSES: Record<StatusTone, string> = {
  brand: "bg-brand/15 text-brand",
  negative: "bg-negative/15 text-negative",
  neutral: "bg-foreground/[0.07] text-muted-foreground",
  positive: "bg-positive/15 text-positive",
  warm: "bg-warm/15 text-warm",
  warning: "bg-warning/15 text-warning",
};

const SIZE_CLASSES = {
  md: { gap: "gap-1.5", icon: "size-3", pill: "h-6 gap-1.5 px-2.5 text-xs" },
  sm: {
    gap: "gap-1",
    icon: "size-2.5",
    pill: "h-5 gap-1 px-2 text-[11px]",
  },
} as const;

export type StatusPillProps = ComponentProps<"span"> & {
  tone?: StatusTone;
  size?: keyof typeof SIZE_CLASSES;
  icon?: ComponentType<{ className?: string }>;
  pulse?: boolean;
};

export const StatusPill = ({
  tone = "neutral",
  size = "sm",
  icon: IconComponent,
  pulse = false,
  className,
  children,
  ...props
}: StatusPillProps) => (
  <span
    className={cn(
      "inline-flex shrink-0 items-center rounded-full font-medium whitespace-nowrap",
      SIZE_CLASSES[size].pill,
      TONE_CLASSES[tone],
      className
    )}
    {...props}
  >
    {pulse ? (
      <span
        aria-hidden="true"
        className="size-1.5 animate-pulse rounded-full bg-current motion-reduce:animate-none"
      />
    ) : null}
    {IconComponent ? (
      <IconComponent
        aria-hidden="true"
        className={cn("shrink-0", SIZE_CLASSES[size].icon)}
      />
    ) : null}
    <span className={cn("inline-flex items-center", SIZE_CLASSES[size].gap)}>
      {children}
    </span>
  </span>
);

/** Small mono chip for identifiers: pages, models, sections, file types. */
export const Tag = ({ className, ...props }: ComponentProps<"span">) => (
  <span
    className={cn(
      "bg-foreground/[0.07] text-muted-foreground inline-flex h-5 shrink-0 items-center rounded-md px-1.5 font-mono text-[11px]",
      className
    )}
    {...props}
  />
);
