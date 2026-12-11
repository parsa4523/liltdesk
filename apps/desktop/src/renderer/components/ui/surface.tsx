// Adapted from TuffUI surface primitives (https://tuffui.com)
import type { ComponentProps, ComponentType, ReactNode } from "react";

import { cn } from "@/lib/utils";

type DivProps = ComponentProps<"div">;
type IconComponentType = ComponentType<{ className?: string }>;

/** Outer frame. Headers and footers sit in its padding, content in panels. */
export const Shell = ({ className, ...props }: ComponentProps<"section">) => (
  <section
    className={cn(
      "bg-surface @container w-full rounded-[1.25rem] p-1.5",
      className
    )}
    {...props}
  />
);

/** Main content area inside a shell. */
export const SurfacePanel = ({ className, ...props }: DivProps) => (
  <div className={cn("bg-surface-inset rounded-2xl", className)} {...props} />
);

/** One level deeper: code, payloads, details inside a panel. */
export const Inset = ({ className, ...props }: DivProps) => (
  <div
    className={cn("bg-foreground/[0.04] rounded-xl", className)}
    {...props}
  />
);

/** Icon in a tinted square tile. */
export const IconTile = ({
  icon: IconComponent,
  className,
  children,
  ...props
}: DivProps & { icon?: IconComponentType }) => (
  <div
    aria-hidden="true"
    className={cn(
      "bg-foreground/[0.06] text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-xl",
      className
    )}
    {...props}
  >
    {IconComponent ? <IconComponent className="size-4" /> : children}
  </div>
);

export type ShellHeaderProps = Omit<DivProps, "title"> & {
  icon?: IconComponentType;
  title: ReactNode;
  subtitle?: ReactNode;
  aside?: ReactNode;
  as?: "h2" | "h3" | "h4";
};

/** Header row for a shell. */
export const ShellHeader = ({
  icon,
  title,
  subtitle,
  aside,
  as: Heading = "h3",
  className,
  ...props
}: ShellHeaderProps) => (
  <div
    className={cn(
      "flex items-center gap-2.5 ps-1.5 pe-3 pt-1.5 pb-2.5",
      className
    )}
    {...props}
  >
    {icon ? <IconTile icon={icon} /> : null}
    <div className={cn("min-w-0 flex-1", !icon && "ps-2")}>
      <Heading className="text-foreground truncate text-[0.875rem] font-medium">
        {title}
      </Heading>
      {subtitle ? (
        <p className="text-muted-foreground truncate text-xs">{subtitle}</p>
      ) : null}
    </div>
    {aside ? (
      <div className="flex shrink-0 items-center gap-2">{aside}</div>
    ) : null}
  </div>
);
