import type { ComponentPropsWithoutRef } from "react";
import { Eraser, Hand, Lasso, Maximize, Minus, Plus, SquareDashed } from "lucide-react";
import { Toolbar } from "radix-ui";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import "./plot-toolbar.css";

export type PlotMode = "panZoom" | "lasso" | "rectangle";

type ToolButtonProps = ComponentPropsWithoutRef<"button"> & {
  label: string;
  hint?: string;
};

function ToolButton({ label, hint = label, children, ...props }: ToolButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Toolbar.Button asChild>
          <Button type="button" variant="ghost" size="icon" className="plot-tool" aria-label={label} {...props}>
            {children}
          </Button>
        </Toolbar.Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={7}>{hint}</TooltipContent>
    </Tooltip>
  );
}

interface PlotToolbarProps {
  mode: PlotMode;
  onModeChange: (mode: PlotMode) => void;
  onClear: () => void;
  onZoom: (factor: number) => void;
  onFit: () => void;
  disabled: boolean;
  busy: boolean;
  selectionTools: boolean;
  hasSelection: boolean;
}

export function PlotToolbar({
  mode, onModeChange, onClear, onZoom, onFit, disabled, busy, selectionTools, hasSelection,
}: PlotToolbarProps) {
  return (
    <Toolbar.Root className="plot-toolbar" aria-label="绘图操作" aria-busy={busy}>
      {selectionTools && <>
        <div className="plot-tool-group" role="group" aria-label="选择与平移">
          <ToolButton label="平移画布" disabled={disabled} aria-pressed={mode === "panZoom"} onClick={() => onModeChange("panZoom")}>
            <Hand aria-hidden="true" />
          </ToolButton>
          <ToolButton label="Lasso" hint="Lasso（Shift + 拖动）" disabled={disabled} aria-pressed={mode === "lasso"} onClick={() => onModeChange("lasso")}>
            <Lasso aria-hidden="true" />
          </ToolButton>
          <ToolButton label="矩形选择" disabled={disabled} aria-pressed={mode === "rectangle"} onClick={() => onModeChange("rectangle")}>
            <SquareDashed aria-hidden="true" />
          </ToolButton>
          <ToolButton label="清除选择" hint="清除选择（Esc）" disabled={disabled || !hasSelection} onClick={onClear}>
            <Eraser aria-hidden="true" />
          </ToolButton>
        </div>
        <Toolbar.Separator className="plot-tool-divider" />
      </>}
      <div className="plot-tool-group" role="group" aria-label="缩放与视图">
        <ToolButton label="放大" disabled={disabled} onClick={() => onZoom(0.75)}><Plus aria-hidden="true" /></ToolButton>
        <ToolButton label="缩小" disabled={disabled} onClick={() => onZoom(1 / 0.75)}><Minus aria-hidden="true" /></ToolButton>
        <ToolButton label="适应画布" disabled={disabled} onClick={onFit}><Maximize aria-hidden="true" /></ToolButton>
      </div>
    </Toolbar.Root>
  );
}
