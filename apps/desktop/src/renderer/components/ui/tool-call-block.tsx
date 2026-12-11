// Adapted from TuffUI ToolCallBlock (https://tuffui.com)
import { Check, ChevronRight, Clock, Copy, Loader2, X } from "lucide-react";
import {
  AnimatePresence,
  MotionConfig,
  motion,
  useReducedMotion,
} from "motion/react";
import type { ComponentType, ReactNode } from "react";
import { useEffect, useId, useState } from "react";

import { Inset, SurfacePanel } from "@/components/ui/surface";
import {
  EASE_OUT,
  exit as exitFast,
  instant,
  spring as morph,
} from "@/lib/motion-tokens";
import { cn } from "@/lib/utils";

export type ToolBlockStatus = "pending" | "running" | "success" | "error";

export interface ToolCallBlockProps {
  id: string;
  label: string;
  subtitle?: string | null;
  icon?: ComponentType<{ className?: string }>;
  status: ToolBlockStatus;
  args: Record<string, unknown>;
  result?: unknown;
  error?: string;
  extras?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
}

const REVEAL = {
  height: morph,
  opacity: { duration: 0.2, ease: EASE_OUT },
} as const;

const JSON_TOKEN_RE =
  /(?<str>"(?:\\.|[^"\\])*")(?<colon>\s*:)?|\b(?<literal>true|false|null)\b|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gu;

const formatMs = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;

const Elapsed = () => {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const timer = setInterval(() => setMs(performance.now() - start), 100);
    return () => clearInterval(timer);
  }, []);
  return <>{formatMs(ms)}</>;
};

const SyntaxJson = ({ value }: { value: unknown }) => {
  const text = JSON.stringify(value, null, 2) ?? "";
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(JSON_TOKEN_RE)) {
    const index = match.index ?? 0;
    if (index > last) {
      parts.push(text.slice(last, index));
    }
    const [token, str, colon, literal] = match;
    let colorClass = "text-warning";
    if (colon) {
      colorClass = "text-muted-foreground";
    } else if (str) {
      colorClass = "text-positive";
    } else if (literal) {
      colorClass = "text-brand";
    }
    parts.push(
      <span className={colorClass} key={index}>
        {colon ? str : token}
      </span>
    );
    if (colon) {
      parts.push(colon);
    }
    last = index + token.length;
  }
  parts.push(text.slice(last));
  return (
    <pre className="text-foreground/90 max-h-40 overflow-auto font-mono text-[11px] leading-5 break-words whitespace-pre-wrap">
      {parts}
    </pre>
  );
};

const InspectorSection = ({
  title,
  copyText,
  children,
}: {
  title: string;
  copyText: string;
  children: ReactNode;
}) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <div>
      <div className="mb-1 flex items-center justify-between px-0.5">
        <span className="text-muted-foreground text-[11px] font-medium">
          {title}
        </span>
        <button
          aria-label={`Copy ${title.toLowerCase()}`}
          className={cn(
            "text-muted-foreground hover:text-foreground inline-flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-white/[0.06]",
            copied && "text-positive hover:text-positive"
          )}
          onClick={() => {
            void navigator.clipboard.writeText(copyText);
            setCopied(true);
          }}
          type="button"
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
        </button>
      </div>
      <Inset className="px-2.5 py-2">{children}</Inset>
    </div>
  );
};

const STATUS_BADGE_STYLE: Record<ToolBlockStatus, string> = {
  error: "bg-negative/15 text-negative",
  pending: "bg-white/[0.07] text-muted-foreground",
  running: "bg-brand/15 text-brand",
  success: "bg-white/[0.07] text-muted-foreground",
};

const StatusIcon = ({
  status,
  CustomIcon,
}: {
  status: ToolBlockStatus;
  CustomIcon?: ComponentType<{ className?: string }>;
}) => {
  if (status === "running") {
    return (
      <Loader2
        aria-hidden="true"
        className="size-3 animate-spin motion-reduce:animate-none"
      />
    );
  }
  if (status === "error") {
    return <X aria-hidden="true" className="size-3" />;
  }
  if (status === "pending") {
    return <Clock aria-hidden="true" className="size-3" />;
  }
  if (CustomIcon) {
    return <CustomIcon className="size-3" />;
  }
  return <Check aria-hidden="true" className="size-3" />;
};

export const ToolCallBlock = ({
  id,
  label,
  subtitle,
  icon,
  status,
  args,
  result,
  error,
  extras,
  defaultOpen = false,
  className,
}: ToolCallBlockProps) => {
  const [open, setOpen] = useState(defaultOpen);
  const [viaKeys, setViaKeys] = useState(false);
  const reduce = useReducedMotion();
  const still = viaKeys || Boolean(reduce);
  const panelId = useId();
  const running = status === "running";

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={cn(
          "w-full overflow-hidden rounded-xl bg-white/[0.035] transition-colors",
          className
        )}
      >
        <button
          aria-controls={panelId}
          aria-expanded={open}
          className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-2 py-1.5 text-left text-xs transition-[background-color,scale] duration-150 ease-out hover:bg-white/[0.04] active:scale-[0.995]"
          onClick={(event) => {
            setViaKeys(event.detail === 0);
            setOpen((prev) => !prev);
          }}
          type="button"
        >
          <span
            className={cn(
              "flex size-5 shrink-0 items-center justify-center rounded-full",
              STATUS_BADGE_STYLE[status]
            )}
          >
            <StatusIcon CustomIcon={icon} status={status} />
          </span>

          <span
            className={cn(
              "shrink-0 font-medium",
              running
                ? "shimmer text-foreground motion-reduce:animate-none"
                : "text-foreground/85"
            )}
          >
            {label}
          </span>

          {subtitle ? (
            <span className="text-muted-foreground min-w-0 flex-1 truncate text-[11px]">
              {subtitle}
            </span>
          ) : (
            <span className="flex-1" />
          )}

          {running ? (
            <span className="text-muted-foreground shrink-0 font-mono text-[10px] tabular-nums">
              <Elapsed key={id} />
            </span>
          ) : null}

          <motion.span
            animate={{ rotate: open ? 90 : 0 }}
            className="text-muted-foreground/70 flex shrink-0"
            transition={still ? instant : morph}
          >
            <ChevronRight aria-hidden="true" className="size-3.5" />
          </motion.span>
        </button>

        {extras ? <div className="px-2 pb-2">{extras}</div> : null}

        {error ? (
          <div className="bg-negative/10 text-negative mx-2 mb-2 flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px]">
            <X className="mt-0.5 size-3 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{error}</span>
          </div>
        ) : null}

        <AnimatePresence initial={false}>
          {open ? (
            <motion.div
              animate={{ height: "auto", opacity: 1 }}
              className="overflow-hidden"
              exit={{
                height: 0,
                opacity: 0,
                transition: still ? instant : exitFast,
              }}
              id={panelId}
              initial={{ height: 0, opacity: 0 }}
              transition={still ? instant : REVEAL}
            >
              <SurfacePanel className="mx-1.5 mb-1.5 flex flex-col gap-2.5 rounded-lg p-2.5">
                <InspectorSection
                  copyText={JSON.stringify(args, null, 2)}
                  title="Arguments"
                >
                  <SyntaxJson value={args} />
                </InspectorSection>

                {result === undefined ? null : (
                  <InspectorSection
                    copyText={
                      typeof result === "string"
                        ? result
                        : JSON.stringify(result, null, 2)
                    }
                    title="Result"
                  >
                    {typeof result === "string" ? (
                      <p className="text-foreground/85 max-h-40 overflow-auto font-mono text-[11px] leading-5 whitespace-pre-wrap">
                        {result}
                      </p>
                    ) : (
                      <SyntaxJson value={result} />
                    )}
                  </InspectorSection>
                )}
              </SurfacePanel>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
};
