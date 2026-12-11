import { Collapsible } from "@base-ui/react/collapsible";
import type { ComponentPropsWithoutRef, ComponentRef } from "react";
import { forwardRef } from "react";

export const CollapsibleRoot = forwardRef<
  ComponentRef<typeof Collapsible.Root>,
  ComponentPropsWithoutRef<typeof Collapsible.Root>
>((props, ref) => (
  <Collapsible.Root data-slot="collapsible" ref={ref} {...props} />
));

export const CollapsibleTrigger = ({ ...props }: Collapsible.Trigger.Props) => (
  <Collapsible.Trigger data-slot="collapsible-trigger" {...props} />
);

export const CollapsibleContent = ({ ...props }: Collapsible.Panel.Props) => (
  <Collapsible.Panel data-slot="collapsible-content" {...props} />
);
