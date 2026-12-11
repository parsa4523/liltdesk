// Adapted from TuffUI Tooltip (https://tuffui.com)
import type { ReactElement, ReactNode } from "react";
import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { cn } from "@/lib/utils";

let lastClosedAt = 0;
const WARM_MS = 400;

export interface TooltipHintProps {
  content: ReactNode;
  children: ReactElement<{ "aria-describedby"?: string; title?: string }>;
  side?: "top" | "bottom" | "right" | "left";
  align?: "start" | "center" | "end";
  delay?: number;
  className?: string;
}

const PLACEMENT = {
  bottom: {
    center: "top-full left-1/2 mt-1.5 -translate-x-1/2 origin-top",
    end: "top-full end-0 mt-1.5 origin-top-right",
    start: "top-full start-0 mt-1.5 origin-top-left",
  },
  left: {
    center: "right-full top-1/2 mr-2 -translate-y-1/2 origin-right",
    end: "right-full bottom-0 mr-2 origin-bottom-right",
    start: "right-full top-0 mr-2 origin-top-right",
  },
  right: {
    center: "left-full top-1/2 ml-2 -translate-y-1/2 origin-left",
    end: "left-full bottom-0 ml-2 origin-bottom-left",
    start: "left-full top-0 ml-2 origin-top-left",
  },
  top: {
    center: "bottom-full left-1/2 mb-1.5 -translate-x-1/2 origin-bottom",
    end: "bottom-full end-0 mb-1.5 origin-bottom-right",
    start: "bottom-full start-0 mb-1.5 origin-bottom-left",
  },
} as const;

/** Native-feeling warm-delay tooltip anchored to its trigger. */
export const TooltipHint = ({
  content,
  children,
  side = "top",
  align = "center",
  delay = 280,
  className,
}: TooltipHintProps) => {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    []
  );

  const show = (fromFocus: boolean): void => {
    clearTimeout(timer.current);
    const warm = Date.now() - lastClosedAt < WARM_MS;
    if (fromFocus || warm) {
      setInstant(true);
      setOpen(true);
      return;
    }
    setInstant(false);
    timer.current = setTimeout(() => setOpen(true), delay);
  };

  const hide = (): void => {
    clearTimeout(timer.current);
    if (open) {
      lastClosedAt = Date.now();
    }
    setOpen(false);
  };

  const trigger = isValidElement(children)
    ? cloneElement(children, {
        "aria-describedby": open ? id : undefined,
        title: undefined,
      })
    : children;

  return (
    <span
      className="relative inline-flex"
      onBlur={hide}
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) {
          show(true);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          hide();
        }
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") {
          show(false);
        }
      }}
      onPointerLeave={hide}
    >
      {trigger}
      <span
        aria-hidden={!open}
        className={cn(
          "text-foreground pointer-events-none absolute z-50 flex w-max max-w-64 items-center gap-2 rounded-lg border border-white/10 bg-[#232327]/95 px-2.5 py-1.5 text-[11px] font-medium shadow-lg shadow-black/40 backdrop-blur-md",
          "scale-[0.96] opacity-0 transition-[opacity,scale] duration-125 ease-[cubic-bezier(0.23,1,0.32,1)] data-open:scale-100 data-open:opacity-100 motion-reduce:scale-100",
          instant && "duration-0",
          PLACEMENT[side][align],
          className
        )}
        data-open={open || undefined}
        id={id}
        role="tooltip"
      >
        {content}
      </span>
    </span>
  );
};
