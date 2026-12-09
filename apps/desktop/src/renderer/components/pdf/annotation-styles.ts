import type { AnnotationColor } from "../../../shared/types/document";

export interface AnnotationColorStyle {
  badge: string;
  border: string;
  dot: string;
  fill: string;
  label: string;
  ring: string;
}

export const ANNOTATION_COLORS: readonly AnnotationColor[] = [
  "amber",
  "sky",
  "emerald",
  "rose",
  "violet",
] as const;

export const ANNOTATION_COLOR_STYLES: Record<
  AnnotationColor,
  AnnotationColorStyle
> = {
  amber: {
    badge: "bg-amber-500/15 text-amber-800 border-amber-500/30",
    border: "border-amber-500",
    dot: "bg-amber-400",
    fill: "bg-amber-300/40",
    label: "Amber",
    ring: "ring-amber-400/70",
  },
  emerald: {
    badge: "bg-emerald-500/15 text-emerald-800 border-emerald-500/30",
    border: "border-emerald-500",
    dot: "bg-emerald-400",
    fill: "bg-emerald-300/35",
    label: "Emerald",
    ring: "ring-emerald-400/70",
  },
  rose: {
    badge: "bg-rose-500/15 text-rose-800 border-rose-500/30",
    border: "border-rose-500",
    dot: "bg-rose-400",
    fill: "bg-rose-300/35",
    label: "Rose",
    ring: "ring-rose-400/70",
  },
  sky: {
    badge: "bg-sky-500/15 text-sky-800 border-sky-500/30",
    border: "border-sky-500",
    dot: "bg-sky-400",
    fill: "bg-sky-300/35",
    label: "Sky",
    ring: "ring-sky-400/70",
  },
  violet: {
    badge: "bg-violet-500/15 text-violet-800 border-violet-500/30",
    border: "border-violet-500",
    dot: "bg-violet-400",
    fill: "bg-violet-300/35",
    label: "Violet",
    ring: "ring-violet-400/70",
  },
};
