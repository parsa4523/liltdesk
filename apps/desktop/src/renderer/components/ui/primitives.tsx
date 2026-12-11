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
    "bg-negative/15 text-negative border border-transparent hover:bg-negative/25 active:scale-[0.98]",
  ghost:
    "bg-transparent text-muted-foreground border border-transparent hover:bg-white/[0.07] hover:text-foreground active:scale-[0.98]",
  outline:
    "bg-white/[0.045] text-foreground/90 border border-white/[0.08] hover:bg-white/[0.085] hover:border-white/[0.14] hover:text-foreground active:scale-[0.98]",
  primary:
    "border border-(--button-edge) bg-(image:--button) bg-origin-border text-(--button-foreground) shadow-(--button-shadow) font-medium hover:bg-(image:--button-hover) active:scale-[0.98]",
  secondary:
    "bg-(image:--button-secondary) text-foreground border border-white/[0.07] hover:bg-(image:--button-secondary-hover) active:scale-[0.98]",
};

const BUTTON_SIZE_STYLES: Record<ButtonSize, string> = {
  icon: "h-7 w-7 p-0 justify-center rounded-full",
  md: "h-9 px-4 text-[13px] gap-2 rounded-full",
  sm: "h-7.5 px-3 text-xs gap-1.5 rounded-full",
  xs: "h-6.5 px-2.5 text-[11px] gap-1 rounded-full",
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
      "focus-visible:ring-ring inline-flex shrink-0 cursor-pointer items-center font-medium transition-[background-color,border-color,color,scale,opacity] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] select-none focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40",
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
  amber: "bg-warm/15 text-warm",
  default: "bg-white/[0.07] text-muted-foreground",
  emerald: "bg-positive/15 text-positive",
  rose: "bg-negative/15 text-negative",
  sky: "bg-brand/15 text-brand",
};

export const Badge = ({
  variant = "default",
  className,
  children,
}: BadgeProps) => (
  <span
    className={cn(
      "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] leading-tight font-medium whitespace-nowrap",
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
      <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
      <Dialog.Popup
        className={cn(
          "text-foreground fixed top-1/2 left-1/2 z-50 flex max-h-[86vh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[1.25rem] border border-white/[0.09] bg-[#1a1a1d]/95 shadow-2xl shadow-black/70 backdrop-blur-2xl transition-all duration-150 focus:outline-none data-ending-style:scale-96 data-ending-style:opacity-0 data-starting-style:scale-96 data-starting-style:opacity-0",
          maxWidthClassName,
          className
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] bg-white/[0.02] px-5 py-4">
          <div className="min-w-0 flex-1">
            <Dialog.Title className="text-foreground text-[15px] font-semibold tracking-tight">
              {title}
            </Dialog.Title>
            {description ? (
              <Dialog.Description className="text-muted-foreground mt-0.5 text-xs">
                {description}
              </Dialog.Description>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {headerExtra}
            <Dialog.Close
              aria-label="Close dialog"
              className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-white/[0.08] focus-visible:ring-2 focus-visible:outline-none"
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
        "text-foreground/90 hover:text-foreground focus-visible:ring-ring inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 py-1 text-xs transition-colors hover:bg-white/[0.11] focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45",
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
            "text-foreground z-50 rounded-2xl border border-white/[0.09] bg-[#1e1e22]/95 p-3 shadow-2xl shadow-black/70 backdrop-blur-2xl transition-all duration-150 focus:outline-none data-ending-style:scale-96 data-ending-style:opacity-0 data-starting-style:scale-96 data-starting-style:opacity-0",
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
        "focus-visible:ring-ring data-checked:bg-positive relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-white/[0.12] p-0.5 transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45"
      )}
      disabled={disabled}
      id={id}
      onCheckedChange={(nextChecked) => onCheckedChange(nextChecked)}
    >
      <Switch.Thumb className="block h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-150 data-checked:translate-x-4" />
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
            className="text-foreground/90 block cursor-pointer text-xs font-medium select-none"
            htmlFor={id}
          >
            {label}
          </label>
        ) : null}
        {description ? (
          <p className="text-muted-foreground mt-0.5 text-[11px] leading-snug">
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
      "bg-surface-inset text-foreground placeholder:text-muted-foreground/70 focus:bg-surface-inset focus:ring-brand/50 h-8.5 w-full rounded-xl px-3 text-xs ring-1 ring-white/[0.08] transition-[background-color,box-shadow] focus:ring-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50",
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
        "bg-surface-inset text-foreground focus:ring-brand/50 h-8.5 w-full cursor-pointer appearance-none rounded-xl pr-8 pl-3 text-xs ring-1 ring-white/[0.08] transition-[background-color,box-shadow] focus:ring-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      ref={ref}
      {...props}
    >
      {children}
    </select>
    <ChevronDown
      aria-hidden="true"
      className="text-muted-foreground pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2"
    />
  </div>
);
