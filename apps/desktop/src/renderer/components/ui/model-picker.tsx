import {
  Brain,
  Check,
  ChevronDown,
  Cpu,
  Eye,
  KeyRound,
  Plus,
  Search,
  Sparkles,
  Wrench,
} from "lucide-react";
import {
  AnimatePresence,
  MotionConfig,
  motion,
  useReducedMotion,
} from "motion/react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { ModelCapabilityTag, RoleModelOption } from "@/lib/model-catalog";
import { cn } from "@/lib/utils";

type StatusFilter = "all" | "ready" | "inactive";

const isOptionInactive = (model: RoleModelOption): boolean =>
  Boolean(model.disabled) || model.availability === "needs-key";

export interface SearchableModelPickerProps {
  /** Allow selecting a typed custom model ID not in the list. */
  allowCustom?: boolean;
  /** Accessible label for the trigger button. */
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
  /** Placeholder inside the search box. */
  searchPlaceholder?: string;
  /** Empty state fallback label on trigger. */
  placeholder?: string;
  options: readonly RoleModelOption[];
  value?: string;
  onSelect: (option: RoleModelOption) => void;
  onSelectCustom?: (customModelId: string) => void;
  /** Where the popover opens relative to trigger. */
  side?: "top" | "bottom";
  /** Alignment relative to trigger. */
  align?: "start" | "end";
  /** Trigger styling: compact pill (for composer) or full-width field (for settings). */
  variant?: "pill" | "field";
}

const MONOGRAM_PALETTE = [
  "#60a5fa",
  "#a78bfa",
  "#34d399",
  "#fbbf24",
  "#f472b6",
  "#38bdf8",
  "#fb923c",
];

const tintForProvider = (name: string): string => {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + (name.codePointAt(i) ?? 0)) % MONOGRAM_PALETTE.length;
  }
  return (
    MONOGRAM_PALETTE[Math.abs(hash) % MONOGRAM_PALETTE.length] ?? "#60a5fa"
  );
};

const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1];

const getStatusBadgeMeta = (
  model: RoleModelOption
): {
  badgeClass: string;
  dotClass: string;
  isKeyLocked?: boolean;
  label: string;
} => {
  if (isOptionInactive(model)) {
    return {
      badgeClass: "bg-white/[0.05] text-zinc-500",
      dotClass: "bg-zinc-600",
      isKeyLocked: true,
      label: "Needs API key",
    };
  }
  if (model.isActive) {
    return {
      badgeClass: "bg-positive/15 text-positive",
      dotClass: "bg-positive",
      label: "Active",
    };
  }
  if (model.availability === "ready") {
    return {
      badgeClass: "bg-white/[0.07] text-zinc-400",
      dotClass: "bg-zinc-500",
      label: model.availabilityLabel,
    };
  }
  return {
    badgeClass: "bg-warm/12 text-warm",
    dotClass: "bg-warm",
    label: model.availabilityLabel,
  };
};

const getPanelOffsetY = (
  reduce: boolean | null,
  side: "top" | "bottom"
): number => {
  if (reduce) {
    return 0;
  }
  return side === "top" ? 6 : -6;
};

const Monogram = ({
  provider,
  small = false,
}: {
  provider: string;
  small?: boolean;
}) => {
  const tint = tintForProvider(provider);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center font-semibold",
        small
          ? "size-4 rounded-[5px] text-[9px]"
          : "size-5 rounded-full text-[10px]"
      )}
      style={{
        background: `color-mix(in oklab, ${tint} 22%, transparent)`,
        color: tint,
      }}
    >
      {provider.slice(0, 1).toUpperCase()}
    </span>
  );
};

const CapabilityIcon = ({ cap }: { cap: ModelCapabilityTag }) => {
  switch (cap) {
    case "vision": {
      return (
        <span
          className="bg-foreground/[0.06] text-muted-foreground inline-flex size-[18px] items-center justify-center rounded-[5px]"
          title="Supports vision"
        >
          <Eye className="size-2.5" />
        </span>
      );
    }
    case "tools": {
      return (
        <span
          className="bg-foreground/[0.06] text-muted-foreground inline-flex size-[18px] items-center justify-center rounded-[5px]"
          title="Tool calling"
        >
          <Wrench className="size-2.5" />
        </span>
      );
    }
    case "reasoning": {
      return (
        <span
          className="bg-foreground/[0.06] text-muted-foreground inline-flex size-[18px] items-center justify-center rounded-[5px]"
          title="Reasoning"
        >
          <Brain className="size-2.5" />
        </span>
      );
    }
    case "local": {
      return (
        <span
          className="bg-positive/12 text-positive inline-flex size-[18px] items-center justify-center rounded-[5px]"
          title="Runs locally"
        >
          <Cpu className="size-2.5" />
        </span>
      );
    }
    case "timestamps": {
      return (
        <span
          className="bg-brand/15 text-brand inline-flex size-[18px] items-center justify-center rounded-[5px]"
          title="Word timestamps"
        >
          <Sparkles className="size-2.5" />
        </span>
      );
    }
    default: {
      return null;
    }
  }
};

interface ModelOptionRowProps {
  isHighlighted: boolean;
  listId: string;
  model: RoleModelOption;
  onChoose: (model: RoleModelOption) => void;
  onHover: (id: string) => void;
}

const getRowNameClass = (inactive: boolean, isActive: boolean): string => {
  if (inactive) {
    return "text-zinc-400";
  }
  if (isActive) {
    return "font-semibold text-white";
  }
  return "text-zinc-200";
};

const getStatusSearchText = (inactive: boolean, isActive: boolean): string => {
  if (inactive) {
    return "inactive needs api key";
  }
  if (isActive) {
    return "active ready";
  }
  return "ready";
};

const TriggerFieldStatusPill = ({
  selected,
}: {
  selected: RoleModelOption;
}) => {
  if (isOptionInactive(selected)) {
    return (
      <span className="bg-warm/15 text-warm inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium">
        <KeyRound aria-hidden="true" className="size-2.5" />
        Needs key
      </span>
    );
  }
  if (selected.availability === "not-installed") {
    return (
      <span className="bg-warm/15 text-warm inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium">
        <span className="bg-warm size-1.5 rounded-full" />
        {selected.availabilityLabel}
      </span>
    );
  }
  return (
    <span className="bg-positive/15 text-positive inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium">
      <span className="bg-positive size-1.5 rounded-full" />
      Active
    </span>
  );
};

const ModelOptionRow = ({
  isHighlighted,
  listId,
  model,
  onChoose,
  onHover,
}: ModelOptionRowProps) => {
  const statusMeta = getStatusBadgeMeta(model);
  const inactive = isOptionInactive(model);

  return (
    <div
      aria-current={model.isActive || undefined}
      aria-disabled={inactive || undefined}
      aria-selected={isHighlighted && !inactive}
      className={cn(
        "relative flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors",
        inactive
          ? "cursor-not-allowed opacity-45"
          : cn(
              "cursor-pointer",
              isHighlighted ? "bg-white/[0.09]" : "hover:bg-white/[0.05]"
            )
      )}
      data-model-disabled={inactive ? "true" : "false"}
      data-model-key={model.id}
      data-model-status={model.isActive ? "active" : "inactive"}
      id={`${listId}-${model.id}`}
      onClick={() => {
        if (!inactive) {
          onChoose(model);
        }
      }}
      onPointerDown={(event) => event.preventDefault()}
      onPointerMove={() => {
        if (!inactive && !isHighlighted) {
          onHover(model.id);
        }
      }}
      role="option"
      title={
        inactive
          ? `Add a ${model.provider} API key in Settings → AI & Keys to enable this model`
          : undefined
      }
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span
            className={cn(
              "truncate text-xs",
              getRowNameClass(inactive, model.isActive)
            )}
          >
            {model.name}
          </span>
          {model.isActive && !inactive ? (
            <Check
              aria-hidden="true"
              className="text-positive size-3 shrink-0"
            />
          ) : null}
        </div>
        <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px]">
          <span className="truncate font-mono opacity-80">{model.modelId}</span>
          {model.meta ? (
            <span className="opacity-70">· {model.meta}</span>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {model.capabilities && model.capabilities.length > 0 ? (
          <span className="hidden items-center gap-0.5 sm:flex">
            {model.capabilities.slice(0, 3).map((cap) => (
              <CapabilityIcon cap={cap} key={cap} />
            ))}
          </span>
        ) : null}

        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-medium whitespace-nowrap",
            statusMeta.badgeClass
          )}
        >
          {statusMeta.isKeyLocked ? (
            <KeyRound aria-hidden="true" className="size-2.5" />
          ) : (
            <span
              className={cn("size-1.5 rounded-full", statusMeta.dotClass)}
            />
          )}
          {statusMeta.label}
        </span>
      </div>
    </div>
  );
};

interface PickerTriggerProps {
  ariaLabel?: string;
  disabled: boolean;
  listId: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
  onPointerDown: () => void;
  open: boolean;
  placeholder: string;
  selected: RoleModelOption | null;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  variant: "pill" | "field";
}

const PickerTrigger = ({
  ariaLabel,
  disabled,
  listId,
  onClick,
  onKeyDown,
  onPointerDown,
  open,
  placeholder,
  selected,
  triggerRef,
  variant,
}: PickerTriggerProps) => (
  <button
    aria-controls={open ? listId : undefined}
    aria-expanded={open}
    aria-haspopup="listbox"
    aria-label={ariaLabel ?? `Model: ${selected?.name ?? "none"}. Change model`}
    className={cn(
      "text-foreground inline-flex cursor-pointer items-center gap-2 transition-colors duration-150 outline-none select-none disabled:pointer-events-none disabled:opacity-45",
      variant === "pill"
        ? "h-7 max-w-[190px] min-w-0 rounded-full bg-white/[0.07] pr-2 pl-1.5 text-[11px] font-medium hover:bg-white/[0.12] focus-visible:ring-1 focus-visible:ring-white/30 aria-expanded:bg-white/[0.14]"
        : "h-9 w-full justify-between rounded-xl border border-white/[0.08] bg-white/[0.05] px-2.5 text-xs hover:bg-white/[0.08] focus-visible:border-white/[0.22] aria-expanded:border-white/[0.2]"
    )}
    disabled={disabled}
    onClick={onClick}
    onKeyDown={onKeyDown}
    onPointerDown={onPointerDown}
    ref={triggerRef}
    title={
      selected
        ? `${selected.provider} · ${selected.modelId} (Active)`
        : placeholder
    }
    type="button"
  >
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      {selected ? (
        <Monogram provider={selected.provider} small={variant === "pill"} />
      ) : null}
      <span className="min-w-0 truncate font-medium">
        {selected?.name ?? placeholder}
      </span>
      {variant === "field" && selected ? (
        <TriggerFieldStatusPill selected={selected} />
      ) : null}
      {variant === "pill" && selected ? (
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            selected.availability === "ready" ? "bg-positive" : "bg-warm"
          )}
        />
      ) : null}
    </span>
    <ChevronDown
      aria-hidden="true"
      className={cn(
        "text-muted-foreground size-3.5 shrink-0 transition-transform duration-150",
        open && "rotate-180"
      )}
    />
  </button>
);

const matchesModelQuery = (
  opt: RoleModelOption,
  query: string,
  statusFilter: StatusFilter
): boolean => {
  const inactive = isOptionInactive(opt);
  if (statusFilter === "ready" && inactive) {
    return false;
  }
  if (statusFilter === "inactive" && !inactive) {
    return false;
  }
  if (!query) {
    return true;
  }
  const statusWord = getStatusSearchText(inactive, opt.isActive);
  return (
    opt.name.toLowerCase().includes(query) ||
    opt.modelId.toLowerCase().includes(query) ||
    opt.provider.toLowerCase().includes(query) ||
    opt.availabilityLabel.toLowerCase().includes(query) ||
    statusWord.includes(query) ||
    (opt.description?.toLowerCase().includes(query) ?? false) ||
    (opt.capabilities ?? []).some((cap) => cap.includes(query))
  );
};

interface PickerStatusTabsProps {
  filteredCount: number;
  inactiveCount: number;
  onChangeFilter: (next: StatusFilter) => void;
  readyCount: number;
  statusFilter: StatusFilter;
  totalCount: number;
}

const PickerStatusTabs = ({
  filteredCount,
  inactiveCount,
  onChangeFilter,
  readyCount,
  statusFilter,
  totalCount,
}: PickerStatusTabsProps) => {
  const tabs = [
    { count: totalCount, id: "all" as const, label: "All" },
    { count: readyCount, id: "ready" as const, label: "Available" },
    { count: inactiveCount, id: "inactive" as const, label: "Needs Key" },
  ];
  return (
    <div
      aria-label="Filter models by status"
      className="mb-1.5 flex items-center justify-between gap-1 px-1.5"
    >
      <div className="flex items-center gap-1">
        {tabs.map((tab) => (
          <button
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors",
              statusFilter === tab.id
                ? "bg-white/[0.14] text-white"
                : "text-muted-foreground hover:bg-white/[0.06] hover:text-zinc-200"
            )}
            key={tab.id}
            onClick={() => onChangeFilter(tab.id)}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          >
            <span>{tab.label}</span>
            <span className="font-mono text-[9px] opacity-70">{tab.count}</span>
          </button>
        ))}
      </div>
      <span className="text-muted-foreground text-[10px]">
        {filteredCount} shown
      </span>
    </div>
  );
};

interface PickerListBoxProps {
  activeOption: RoleModelOption | undefined;
  canUseCustom: boolean;
  flatCount: number;
  groupedProviders: readonly { name: string; models: RoleModelOption[] }[];
  listId: string;
  listRef: React.RefObject<HTMLDivElement | null>;
  onChoose: (model: RoleModelOption) => void;
  onChooseCustom: () => void;
  onHover: (id: string) => void;
  onKeyDown: (event: React.KeyboardEvent) => void;
  onPointerMove: () => void;
  query: string;
  trimmedQuery: string;
}

const PickerListBox = ({
  activeOption,
  canUseCustom,
  flatCount,
  groupedProviders,
  listId,
  listRef,
  onChoose,
  onChooseCustom,
  onHover,
  onKeyDown,
  onPointerMove,
  query,
  trimmedQuery,
}: PickerListBoxProps) => (
  <div
    aria-label="Available models"
    className="bg-surface-inset max-h-64 [scrollbar-width:thin] overflow-y-auto rounded-xl p-1"
    id={listId}
    onKeyDown={onKeyDown}
    onPointerMove={onPointerMove}
    ref={listRef}
    role="listbox"
    tabIndex={-1}
  >
    {groupedProviders.map((group) => (
      <div
        aria-label={group.name}
        className="mb-1 last:mb-0"
        key={group.name}
        role="group"
      >
        <div
          aria-hidden="true"
          className="text-muted-foreground flex items-center gap-1.5 px-2 pt-1.5 pb-1 text-[10px] font-medium"
        >
          <Monogram provider={group.name} small />
          <span>{group.name}</span>
        </div>

        {group.models.map((model) => (
          <ModelOptionRow
            isHighlighted={activeOption?.id === model.id}
            key={model.id}
            listId={listId}
            model={model}
            onChoose={onChoose}
            onHover={onHover}
          />
        ))}
      </div>
    ))}

    {flatCount === 0 && !canUseCustom ? (
      <p className="text-muted-foreground px-2 py-5 text-center text-xs">
        No models match &ldquo;{query}&rdquo;.
      </p>
    ) : null}

    {canUseCustom ? (
      <button
        className="text-brand hover:bg-brand/10 flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left text-xs font-medium transition-colors"
        onClick={onChooseCustom}
        onMouseDown={(event) => event.preventDefault()}
        type="button"
      >
        <Plus className="size-3.5 shrink-0" />
        <span className="truncate">
          Use custom model ID &ldquo;{trimmedQuery}&rdquo;
        </span>
      </button>
    ) : null}
  </div>
);

const groupOptionsByProvider = (
  items: readonly RoleModelOption[]
): { name: string; models: RoleModelOption[] }[] => {
  const groups: { name: string; models: RoleModelOption[] }[] = [];
  for (const model of items) {
    const existing = groups.find((g) => g.name === model.provider);
    if (existing) {
      existing.models.push(model);
    } else {
      groups.push({ models: [model], name: model.provider });
    }
  }
  return groups;
};

const scrollHighlightedRowIntoView = (
  box: HTMLDivElement,
  optionId: string,
  instant: boolean
): void => {
  const row = box.querySelector<HTMLElement>(
    `[data-model-key="${CSS.escape(optionId)}"]`
  );
  if (!row) {
    return;
  }
  const top = Math.max(0, row.offsetTop - 28);
  const bottom = row.offsetTop + row.offsetHeight + 8;
  const behavior = instant ? "auto" : "smooth";
  if (top < box.scrollTop) {
    box.scrollTo({ behavior, top });
  } else if (bottom > box.scrollTop + box.clientHeight) {
    box.scrollTo({ behavior, top: bottom - box.clientHeight });
  }
};

interface PickerSearchHeaderProps {
  activeOptionId: string | undefined;
  inputRef: React.RefObject<HTMLInputElement | null>;
  listId: string;
  onChangeQuery: (value: string) => void;
  onKeyDown: (event: React.KeyboardEvent) => void;
  query: string;
  searchPlaceholder: string;
}

const PickerSearchHeader = ({
  activeOptionId,
  inputRef,
  listId,
  onChangeQuery,
  onKeyDown,
  query,
  searchPlaceholder,
}: PickerSearchHeaderProps) => (
  <div className="flex items-center gap-2 px-2 pt-1 pb-1.5">
    <Search
      aria-hidden="true"
      className="text-muted-foreground size-3.5 shrink-0"
    />
    <input
      aria-activedescendant={
        activeOptionId ? `${listId}-${activeOptionId}` : undefined
      }
      aria-autocomplete="list"
      aria-controls={listId}
      aria-expanded
      aria-label="Search models"
      className="placeholder:text-muted-foreground h-7 min-w-0 flex-1 bg-transparent text-xs outline-none"
      onChange={(event) => onChangeQuery(event.target.value)}
      onKeyDown={onKeyDown}
      placeholder={searchPlaceholder}
      ref={inputRef}
      role="combobox"
      value={query}
    />
    <span
      aria-hidden="true"
      className="text-muted-foreground hidden items-center gap-0.5 text-[10px] sm:flex"
    >
      <kbd className="rounded bg-white/[0.08] px-1 py-0.5 font-mono">↑↓</kbd>
      <kbd className="rounded bg-white/[0.08] px-1 py-0.5 font-mono">↵</kbd>
    </span>
  </div>
);

const getPanelClassName = (
  variant: "pill" | "field",
  side: "top" | "bottom",
  align: "start" | "end"
): string =>
  cn(
    "bg-surface-raised text-foreground absolute z-50 flex flex-col rounded-2xl border border-white/[0.1] p-1.5 shadow-2xl shadow-black/65 backdrop-blur-xl",
    variant === "pill"
      ? "w-[min(320px,calc(100vw-2rem))]"
      : "w-full min-w-[300px]",
    side === "top" ? "bottom-full mb-2" : "top-full mt-1.5",
    align === "end" ? "right-0" : "left-0"
  );

const getPanelMotion = (
  reduce: boolean | null,
  keyboard: boolean,
  side: "top" | "bottom"
) => {
  const instant = keyboard || Boolean(reduce);
  const out = {
    opacity: 0,
    scale: reduce ? 1 : 0.97,
    y: getPanelOffsetY(reduce, side),
  };
  return {
    animate: {
      opacity: 1,
      scale: 1,
      transition: instant
        ? { duration: 0 }
        : { duration: 0.18, ease: EASE_OUT },
      y: 0,
    },
    exit: {
      ...out,
      transition: instant
        ? { duration: 0 }
        : { duration: 0.12, ease: EASE_OUT },
    },
    initial: out,
  };
};

/**
 * TuffUI-adapted searchable model selector with provider grouping, active and
 * inactive status indicators, capability badges, and full keyboard navigation.
 */
export const SearchableModelPicker = ({
  allowCustom = false,
  ariaLabel,
  className,
  disabled = false,
  searchPlaceholder = "Search models, providers, active/inactive…",
  placeholder = "Choose a model",
  options,
  value,
  onSelect,
  onSelectCustom,
  side = "bottom",
  align = "start",
  variant = "field",
}: SearchableModelPickerProps) => {
  const reduce = useReducedMotion();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [keyboard, setKeyboard] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selected = useMemo(
    () =>
      options.find((opt) => (value ? opt.id === value : opt.isActive)) ??
      options.find((opt) => opt.isActive) ??
      null,
    [options, value]
  );

  const readyCount = useMemo(
    () => options.filter((opt) => !isOptionInactive(opt)).length,
    [options]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return options.filter((opt) => matchesModelQuery(opt, q, statusFilter));
  }, [options, query, statusFilter]);

  const groupedProviders = useMemo(
    () => groupOptionsByProvider(filtered),
    [filtered]
  );

  const flatOptions = useMemo(
    () => groupedProviders.flatMap((g) => g.models),
    [groupedProviders]
  );

  const selectableOptions = useMemo(
    () => flatOptions.filter((opt) => !isOptionInactive(opt)),
    [flatOptions]
  );

  const activeIndex = useMemo(() => {
    if (selectableOptions.length === 0) {
      return -1;
    }
    const idx = selectableOptions.findIndex((o) => o.id === highlightedId);
    return Math.max(idx, 0);
  }, [selectableOptions, highlightedId]);

  const activeOption = selectableOptions[activeIndex];

  const trimmedQuery = query.trim();
  const canUseCustom =
    allowCustom &&
    Boolean(onSelectCustom) &&
    trimmedQuery.length > 0 &&
    !options.some(
      (opt) => opt.modelId.toLowerCase() === trimmedQuery.toLowerCase()
    );

  const closePanel = (refocusTrigger = false): void => {
    setOpen(false);
    setQuery("");
    setStatusFilter("all");
    if (refocusTrigger) {
      triggerRef.current?.focus();
    }
  };

  const handleChoose = (opt: RoleModelOption): void => {
    if (isOptionInactive(opt)) {
      return;
    }
    onSelect(opt);
    closePanel(true);
  };

  const handleChooseCustom = (): void => {
    if (!(canUseCustom && onSelectCustom)) {
      return;
    }
    onSelectCustom(trimmedQuery);
    closePanel(true);
  };

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) {
        closePanel(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    setHighlightedId(selected?.id ?? null);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, [open, selected?.id]);

  useLayoutEffect(() => {
    const box = listRef.current;
    if (open && box && activeOption) {
      scrollHighlightedRowIntoView(
        box,
        activeOption.id,
        Boolean(reduce) || keyboard
      );
    }
  }, [activeOption, keyboard, open, reduce]);

  const moveHighlight = (nextIndex: number): void => {
    if (selectableOptions.length === 0) {
      return;
    }
    const wrapped =
      ((nextIndex % selectableOptions.length) + selectableOptions.length) %
      selectableOptions.length;
    const item = selectableOptions[wrapped];
    if (item) {
      setHighlightedId(item.id);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent): void => {
    setKeyboard(true);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveHighlight(activeIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveHighlight(activeIndex - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (activeOption) {
        handleChoose(activeOption);
      } else if (canUseCustom) {
        handleChooseCustom();
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePanel(true);
    }
  };

  const panelMotion = getPanelMotion(reduce, keyboard, side);

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={cn(
          "relative",
          variant === "field" ? "block w-full" : "inline-flex max-w-full",
          className
        )}
        ref={rootRef}
      >
        <PickerTrigger
          ariaLabel={ariaLabel}
          disabled={disabled}
          listId={listId}
          onClick={(event) => {
            setKeyboard(event.detail === 0);
            setOpen((prev) => !prev);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              setKeyboard(true);
              setOpen(true);
            }
          }}
          onPointerDown={() => setKeyboard(false)}
          open={open}
          placeholder={placeholder}
          selected={selected}
          triggerRef={triggerRef}
          variant={variant}
        />

        <AnimatePresence>
          {open ? (
            <motion.div
              animate={panelMotion.animate}
              className={getPanelClassName(variant, side, align)}
              exit={panelMotion.exit}
              initial={panelMotion.initial}
              key="model-picker-panel"
            >
              <PickerSearchHeader
                activeOptionId={activeOption?.id}
                inputRef={inputRef}
                listId={listId}
                onChangeQuery={(nextQuery) => {
                  setQuery(nextQuery);
                  setHighlightedId(null);
                }}
                onKeyDown={handleKeyDown}
                query={query}
                searchPlaceholder={searchPlaceholder}
              />

              <PickerStatusTabs
                filteredCount={filtered.length}
                inactiveCount={options.length - readyCount}
                onChangeFilter={setStatusFilter}
                readyCount={readyCount}
                statusFilter={statusFilter}
                totalCount={options.length}
              />

              <PickerListBox
                activeOption={activeOption}
                canUseCustom={canUseCustom}
                flatCount={flatOptions.length}
                groupedProviders={groupedProviders}
                listId={listId}
                listRef={listRef}
                onChoose={handleChoose}
                onChooseCustom={handleChooseCustom}
                onHover={setHighlightedId}
                onKeyDown={handleKeyDown}
                onPointerMove={() => setKeyboard(false)}
                query={query}
                trimmedQuery={trimmedQuery}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
};
