import { Dialog } from "@base-ui/react/dialog";
import { Popover } from "@base-ui/react/popover";
import { Switch } from "@base-ui/react/switch";
import { ChevronDown, X } from "lucide-react";
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  Ref,
  SelectHTMLAttributes,
} from "react";

import { cn } from "../../lib/cn";

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "danger"
  | "outline";

export type ButtonSize = "xs" | "sm" | "md" | "icon";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  ref?: Ref<HTMLButtonElement>;
}

const BUTTON_VARIANT_STYLES: Record<ButtonVariant, string> = {
  danger:
    "bg-rose-500/15 text-rose-300 border border-rose-500/35 hover:bg-rose-500/25 hover:border-rose-400/50 active:bg-rose-500/30",
  ghost:
    "bg-transparent text-zinc-300 border border-transparent hover:bg-zinc-800/80 hover:text-zinc-100 active:bg-zinc-800",
  outline:
    "bg-zinc-950/60 text-zinc-200 border border-zinc-800 hover:bg-zinc-900 hover:border-zinc-700 hover:text-zinc-100 active:bg-zinc-800",
  primary:
    "bg-amber-400 text-zinc-950 border border-amber-300/80 font-medium hover:bg-amber-300 active:bg-amber-400/90 shadow-xs shadow-amber-950/40",
  secondary:
    "bg-zinc-800/90 text-zinc-100 border border-zinc-700/80 hover:bg-zinc-800 hover:border-zinc-600 active:bg-zinc-700/80",
};

const BUTTON_SIZE_STYLES: Record<ButtonSize, string> = {
  icon: "h-7 w-7 p-0 justify-center",
  md: "h-9 px-3.5 text-sm gap-2",
  sm: "h-7.5 px-2.5 text-xs gap-1.5",
  xs: "h-6.5 px-2 text-[11px] gap-1",
};

export const Button = ({
  variant = "secondary",
  size = "sm",
  type = "button",
  className,
  ref,
  children,
  ...props
}: ButtonProps) => (
  <button
    className={cn(
      "inline-flex shrink-0 cursor-pointer items-center rounded-md transition-colors duration-150 select-none focus-visible:ring-2 focus-visible:ring-amber-400/60 focus-visible:ring-offset-1 focus-visible:ring-offset-zinc-950 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45",
      BUTTON_VARIANT_STYLES[variant],
      BUTTON_SIZE_STYLES[size],
      className
    )}
    ref={ref}
    type={type}
    {...props}
  >
    {children}
  </button>
);

export type BadgeVariant = "default" | "amber" | "sky" | "emerald" | "rose";

export interface BadgeProps {
  variant?: BadgeVariant;
  className?: string;
  children: ReactNode;
}

const BADGE_VARIANT_STYLES: Record<BadgeVariant, string> = {
  amber: "bg-amber-400/15 text-amber-300 border-amber-400/30",
  default: "bg-zinc-800/90 text-zinc-300 border-zinc-700/80",
  emerald: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  rose: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  sky: "bg-sky-500/15 text-sky-300 border-sky-500/30",
};

export const Badge = ({
  variant = "default",
  className,
  children,
}: BadgeProps) => (
  <span
    className={cn(
      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] leading-tight font-medium whitespace-nowrap",
      BADGE_VARIANT_STYLES[variant],
      className
    )}
  >
    {children}
  </span>
);

export interface ModalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
  maxWidthClassName?: string;
  headerExtra?: ReactNode;
}

export const ModalDialog = ({
  open,
  onOpenChange,
  title,
  description,
  children,
  className,
  maxWidthClassName = "max-w-2xl",
  headerExtra,
}: ModalDialogProps) => (
  <Dialog.Root onOpenChange={(nextOpen) => onOpenChange(nextOpen)} open={open}>
    <Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
      <Dialog.Popup
        className={cn(
          "fixed top-1/2 left-1/2 z-50 flex max-h-[86vh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl shadow-black/70 transition-all duration-150 focus:outline-none data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0",
          maxWidthClassName,
          className
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-zinc-800/90 bg-zinc-900/60 px-5 py-4">
          <div className="min-w-0 flex-1">
            <Dialog.Title className="text-base font-semibold tracking-tight text-zinc-100">
              {title}
            </Dialog.Title>
            {description ? (
              <Dialog.Description className="mt-1 text-xs text-zinc-400">
                {description}
              </Dialog.Description>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {headerExtra}
            <Dialog.Close
              aria-label="Close dialog"
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-amber-400/60 focus-visible:outline-none"
            >
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
);

export interface PopoverPanelProps {
  trigger: ReactNode;
  triggerClassName?: string;
  triggerTitle?: string;
  triggerAriaLabel?: string;
  children: ReactNode;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right";
  sideOffset?: number;
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
}

export const PopoverPanel = ({
  trigger,
  triggerClassName,
  triggerTitle,
  triggerAriaLabel,
  children,
  align = "start",
  side = "bottom",
  sideOffset = 8,
  className,
  open,
  onOpenChange,
  disabled = false,
}: PopoverPanelProps) => (
  <Popover.Root
    onOpenChange={
      onOpenChange ? (nextOpen) => onOpenChange(nextOpen) : undefined
    }
    open={open}
  >
    <Popover.Trigger
      aria-label={triggerAriaLabel}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-xs text-zinc-200 transition-colors hover:border-zinc-700 hover:bg-zinc-800/90 hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-amber-400/60 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45",
        triggerClassName
      )}
      disabled={disabled}
      title={triggerTitle}
    >
      {trigger}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner
        align={align}
        className="z-50 outline-none"
        side={side}
        sideOffset={sideOffset}
      >
        <Popover.Popup
          className={cn(
            "z-50 rounded-xl border border-zinc-800 bg-zinc-950/98 p-3 text-zinc-100 shadow-2xl shadow-black/75 backdrop-blur-md transition-all duration-150 focus:outline-none data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0",
            className
          )}
        >
          {children}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>
);

export interface ToggleSwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  description?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
  ariaLabel?: string;
}

export const ToggleSwitch = ({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  id,
  className,
  ariaLabel,
}: ToggleSwitchProps) => {
  const switchControl = (
    <Switch.Root
      aria-label={ariaLabel ?? label}
      checked={checked}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-zinc-700 bg-zinc-800 p-0.5 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-amber-400/60 focus-visible:ring-offset-1 focus-visible:ring-offset-zinc-950 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45 data-checked:border-amber-400/70 data-checked:bg-amber-400"
      )}
      disabled={disabled}
      id={id}
      onCheckedChange={(nextChecked) => onCheckedChange(nextChecked)}
    >
      <Switch.Thumb className="block h-3.5 w-3.5 rounded-full bg-zinc-200 shadow-xs transition-transform duration-150 data-checked:translate-x-4 data-checked:bg-zinc-950" />
    </Switch.Root>
  );

  if (!label && !description) {
    return switchControl;
  }

  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3",
        disabled && "opacity-55",
        className
      )}
    >
      <div className="min-w-0 flex-1">
        {label ? (
          <label
            className="block cursor-pointer text-xs font-medium text-zinc-200 select-none"
            htmlFor={id}
          >
            {label}
          </label>
        ) : null}
        {description ? (
          <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">
            {description}
          </p>
        ) : null}
      </div>
      {switchControl}
    </div>
  );
};

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  ref?: Ref<HTMLInputElement>;
}

export const Input = ({ className, ref, ...props }: InputProps) => (
  <input
    className={cn(
      "h-8.5 w-full rounded-md border border-zinc-800 bg-zinc-900/90 px-2.5 text-xs text-zinc-100 transition-colors placeholder:text-zinc-500 focus:border-amber-400/70 focus:bg-zinc-900 focus:ring-2 focus:ring-amber-400/20 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50",
      className
    )}
    ref={ref}
    {...props}
  />
);

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  ref?: Ref<HTMLSelectElement>;
  wrapperClassName?: string;
}

export const Select = ({
  className,
  wrapperClassName,
  ref,
  children,
  ...props
}: SelectProps) => (
  <div className={cn("relative w-full", wrapperClassName)}>
    <select
      className={cn(
        "h-8.5 w-full cursor-pointer appearance-none rounded-md border border-zinc-800 bg-zinc-900/90 pr-7 pl-2.5 text-xs text-zinc-100 transition-colors focus:border-amber-400/70 focus:bg-zinc-900 focus:ring-2 focus:ring-amber-400/20 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      ref={ref}
      {...props}
    >
      {children}
    </select>
    <ChevronDown
      aria-hidden="true"
      className="pointer-events-none absolute top-1/2 right-2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400"
    />
  </div>
);
