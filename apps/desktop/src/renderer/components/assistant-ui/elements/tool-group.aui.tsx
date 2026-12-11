import { useScrollLock } from "@assistant-ui/react";
import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import { ChevronDownIcon, LoaderIcon } from "lucide-react";
import { memo, useCallback, useRef, useState } from "react";
import type {
  ComponentProps,
  CSSProperties,
  FC,
  PropsWithChildren,
  ReactNode,
} from "react";

import { cn } from "@/lib/utils";

import {
  CollapsibleContent,
  CollapsibleRoot as Collapsible,
  CollapsibleTrigger,
} from "./collapsible-root";

const ANIMATION_DURATION = 200;

const toolGroupVariants = cva("aui-tool-group-root group/tool-group w-full", {
  defaultVariants: { variant: "outline" },
  variants: {
    variant: {
      ghost: "",
      muted: "border-muted-foreground/30 bg-muted/30 rounded-lg border py-3",
      outline: "rounded-lg border py-3",
    },
  },
});

export type ToolGroupRootProps = Omit<
  ComponentProps<typeof Collapsible>,
  "open" | "onOpenChange"
> &
  VariantProps<typeof toolGroupVariants> & {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    defaultOpen?: boolean;
  };

const ToolGroupRoot = ({
  className,
  variant,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  defaultOpen = false,
  children,
  ...props
}: ToolGroupRootProps) => {
  const collapsibleRef = useRef<HTMLDivElement>(null);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const lockScroll = useScrollLock(collapsibleRef, ANIMATION_DURATION);

  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;

  const handleOpenChange = useCallback(
    (open: boolean) => {
      lockScroll();
      if (!isControlled) {
        setUncontrolledOpen(open);
      }
      controlledOnOpenChange?.(open);
    },
    [lockScroll, isControlled, controlledOnOpenChange]
  );

  return (
    <Collapsible
      className={cn(
        toolGroupVariants({ variant }),
        "group/tool-group-root",
        className
      )}
      data-slot="tool-group-root"
      data-variant={variant ?? "outline"}
      onOpenChange={handleOpenChange}
      open={isOpen}
      ref={collapsibleRef}
      style={
        {
          "--animation-duration": `${ANIMATION_DURATION}ms`,
        } as CSSProperties
      }
      {...props}
    >
      {children}
    </Collapsible>
  );
};

const ToolGroupTrigger = ({
  count,
  active = false,
  label = `${count} tool ${count === 1 ? "call" : "calls"}`,
  className,
  ...props
}: Omit<ComponentProps<typeof CollapsibleTrigger>, "children"> & {
  count: number;
  active?: boolean;
  label?: ReactNode;
}) => (
  <CollapsibleTrigger
    className={cn(
      "aui-tool-group-trigger group/trigger flex origin-left cursor-pointer items-center gap-2 text-sm transition-[color,scale] active:scale-[0.98]",
      "group-data-[variant=ghost]/tool-group-root:text-muted-foreground group-data-[variant=ghost]/tool-group-root:hover:text-foreground group-data-[variant=ghost]/tool-group-root:py-1.5",
      "group-data-[variant=outline]/tool-group-root:w-full group-data-[variant=outline]/tool-group-root:px-4",
      "group-data-[variant=muted]/tool-group-root:w-full group-data-[variant=muted]/tool-group-root:px-4",
      className
    )}
    data-slot="tool-group-trigger"
    {...props}
  >
    {active ? (
      <LoaderIcon
        className="aui-tool-group-trigger-loader size-3 shrink-0 animate-spin [animation-duration:0.6s]"
        data-slot="tool-group-trigger-loader"
      />
    ) : null}
    <span
      className={cn(
        "aui-tool-group-trigger-label-wrapper inline-block text-start text-xs leading-none font-medium",
        "group-data-[variant=ghost]/tool-group-root:font-normal",
        "group-data-[variant=outline]/tool-group-root:grow",
        "group-data-[variant=muted]/tool-group-root:grow",
        active && "shimmer motion-reduce:animate-none"
      )}
      data-slot="tool-group-trigger-label"
    >
      {label}
    </span>
    <ChevronDownIcon
      className={cn(
        "aui-tool-group-trigger-chevron size-3 shrink-0",
        "transition-transform duration-(--animation-duration) ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
        "-rotate-90",
        "group-data-open/trigger:rotate-0",
        "group-data-panel-open/trigger:rotate-0"
      )}
      data-slot="tool-group-trigger-chevron"
    />
  </CollapsibleTrigger>
);

const ToolGroupContent = ({
  className,
  children,
  ...props
}: ComponentProps<typeof CollapsibleContent>) => (
  <CollapsibleContent
    className={cn(
      "aui-tool-group-content relative overflow-hidden text-sm outline-none",
      "group/collapsible-content ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:animate-none",
      "data-closed:animate-collapsible-up",
      "data-open:animate-collapsible-down",
      "data-closed:fill-mode-forwards",
      "data-closed:pointer-events-none",
      "[--tw-duration:var(--animation-duration)]",
      className
    )}
    data-slot="tool-group-content"
    {...props}
  >
    <div
      className={cn(
        "mt-2 flex flex-col gap-1.5",
        "group-data-[variant=ghost]/tool-group-root:mt-1 group-data-[variant=ghost]/tool-group-root:gap-1.5",
        "group-data-[variant=outline]/tool-group-root:mt-3 group-data-[variant=outline]/tool-group-root:border-t group-data-[variant=outline]/tool-group-root:px-4 group-data-[variant=outline]/tool-group-root:pt-3",
        "group-data-[variant=muted]/tool-group-root:mt-3 group-data-[variant=muted]/tool-group-root:border-t group-data-[variant=muted]/tool-group-root:px-4 group-data-[variant=muted]/tool-group-root:pt-3"
      )}
    >
      {children}
    </div>
  </CollapsibleContent>
);

type ToolGroupComponent = FC<
  PropsWithChildren<{ startIndex: number; endIndex: number }>
> & {
  Root: typeof ToolGroupRoot;
  Trigger: typeof ToolGroupTrigger;
  Content: typeof ToolGroupContent;
};

const ToolGroupImpl: FC<
  PropsWithChildren<{ startIndex: number; endIndex: number }>
> = ({ children, startIndex, endIndex }) => {
  const toolCount = endIndex - startIndex + 1;

  return (
    <ToolGroupRoot>
      <ToolGroupTrigger count={toolCount} />
      <ToolGroupContent>{children}</ToolGroupContent>
    </ToolGroupRoot>
  );
};

const ToolGroup = memo(ToolGroupImpl) as unknown as ToolGroupComponent;

ToolGroup.displayName = "ToolGroup";
ToolGroup.Root = ToolGroupRoot;
ToolGroup.Trigger = ToolGroupTrigger;
ToolGroup.Content = ToolGroupContent;

export {
  ToolGroup,
  ToolGroupContent,
  ToolGroupRoot,
  ToolGroupTrigger,
  toolGroupVariants,
};
