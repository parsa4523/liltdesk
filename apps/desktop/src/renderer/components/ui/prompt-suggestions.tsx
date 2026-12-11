// Adapted from TuffUI PromptSuggestions (https://tuffui.com)
import { ArrowUpRight } from "lucide-react";
import { MotionConfig, motion } from "motion/react";
import type { ComponentType } from "react";

import { IconTile } from "@/components/ui/surface";
import { EASE_OUT } from "@/lib/motion-tokens";
import { cn } from "@/lib/utils";

export interface PromptSuggestion {
  id: string;
  title: string;
  hint?: string;
  icon?: ComponentType<{ className?: string }>;
  prompt?: string;
}

export interface PromptSuggestionsProps {
  data: readonly PromptSuggestion[];
  variant?: "cards" | "chips";
  onSelect: (suggestion: PromptSuggestion, prompt: string) => void;
  heading?: string;
  className?: string;
}

const STAGGER = 0.04;

export const PromptSuggestions = ({
  data,
  variant = "cards",
  onSelect,
  heading,
  className,
}: PromptSuggestionsProps) => {
  const send = (suggestion: PromptSuggestion): void => {
    onSelect(suggestion, suggestion.prompt ?? suggestion.title);
  };

  if (variant === "chips") {
    return (
      <MotionConfig reducedMotion="user">
        <div className={cn("flex w-full flex-col gap-2", className)}>
          {heading ? (
            <p className="text-muted-foreground px-1 text-[11px] font-medium">
              {heading}
            </p>
          ) : null}
          <ul
            aria-label={heading ?? "Suggested follow-ups"}
            className="flex flex-wrap items-center gap-1.5"
          >
            {data.map((suggestion, index) => (
              <motion.li
                animate={{
                  opacity: 1,
                  transition: {
                    delay: index * STAGGER,
                    duration: 0.22,
                    ease: EASE_OUT,
                  },
                  y: 0,
                }}
                initial={{ opacity: 0, y: 6 }}
                key={suggestion.id}
              >
                <button
                  className="text-foreground/90 flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full bg-white/[0.06] ps-3 pe-2 text-xs transition-[background-color,scale] duration-150 ease-out hover:bg-white/[0.11] active:scale-[0.97]"
                  onClick={() => send(suggestion)}
                  type="button"
                >
                  <span className="truncate">{suggestion.title}</span>
                  <ArrowUpRight
                    aria-hidden="true"
                    className="text-muted-foreground size-3 shrink-0"
                  />
                </button>
              </motion.li>
            ))}
          </ul>
        </div>
      </MotionConfig>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className={cn("flex w-full flex-col gap-2", className)}>
        {heading ? (
          <p className="text-muted-foreground px-1 text-xs font-medium">
            {heading}
          </p>
        ) : null}
        <ul
          aria-label={heading ?? "Suggested prompts"}
          className="flex flex-col gap-1.5"
        >
          {data.map((suggestion, index) => (
            <motion.li
              animate={{
                opacity: 1,
                transition: {
                  delay: index * STAGGER,
                  duration: 0.22,
                  ease: EASE_OUT,
                },
                y: 0,
              }}
              initial={{ opacity: 0, y: 6 }}
              key={suggestion.id}
            >
              <button
                className="group flex w-full cursor-pointer items-center gap-2.5 rounded-2xl bg-white/[0.045] p-1.5 pe-3 text-left transition-[background-color,scale] duration-150 ease-out hover:bg-white/[0.085] active:scale-[0.985]"
                onClick={() => send(suggestion)}
                type="button"
              >
                {suggestion.icon ? (
                  <IconTile
                    className="size-7 rounded-xl bg-white/[0.06]"
                    icon={suggestion.icon}
                  />
                ) : null}
                <span
                  className={cn(
                    "min-w-0 flex-1 py-0.5",
                    !suggestion.icon && "ps-2"
                  )}
                >
                  <span className="text-foreground/90 block truncate text-xs font-medium">
                    {suggestion.title}
                  </span>
                  {suggestion.hint ? (
                    <span className="text-muted-foreground block truncate text-[11px]">
                      {suggestion.hint}
                    </span>
                  ) : null}
                </span>
                <ArrowUpRight
                  aria-hidden="true"
                  className="text-muted-foreground size-3.5 shrink-0 opacity-0 transition-[opacity,translate] duration-150 ease-out group-hover:translate-x-0.5 group-hover:opacity-100"
                />
              </button>
            </motion.li>
          ))}
        </ul>
      </div>
    </MotionConfig>
  );
};
