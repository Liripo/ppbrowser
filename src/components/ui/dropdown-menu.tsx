import type { ComponentProps } from "react";
import { DropdownMenu as Primitive } from "radix-ui";
import { cn } from "@/lib/utils";

const DropdownMenu = Primitive.Root;
const DropdownMenuTrigger = Primitive.Trigger;

type DropdownMenuContentProps = ComponentProps<typeof Primitive.Content> & {
  surface?: "glass" | "plain";
  // Radix forwards this to Menu.Content at runtime but omits it from the dropdown type.
  onOpenAutoFocus?: (event: Event) => void;
};

function DropdownMenuContent({ className, sideOffset = 8, surface = "glass", ...props }: DropdownMenuContentProps) {
  return (
    <Primitive.Portal>
      <Primitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 border text-sm text-popover-foreground",
          surface === "plain" ? "min-w-32 rounded-md border-border bg-popover p-1 shadow-md" : "glass-surface min-w-44 rounded-xl p-1.5",
          className,
        )}
        {...props}
      />
    </Primitive.Portal>
  );
}

function DropdownMenuItem({ className, ...props }: ComponentProps<typeof Primitive.Item>) {
  return (
    <Primitive.Item
      data-slot="dropdown-menu-item"
      className={cn(
        "relative flex min-h-8 cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
        className,
      )}
      {...props}
    />
  );
}

export { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem };
