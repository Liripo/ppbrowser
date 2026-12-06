import { useState, type ComponentPropsWithoutRef } from "react";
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

export function ZoomPercentInput({ value, disabled, onCommit }: {
  value: number;
  disabled: boolean;
  onCommit: (percent: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <input
      type="text"
      inputMode="numeric"
      className="plot-tool-zoom"
      aria-label="视图缩放倍率"
      value={draft ?? `${value}%`}
      disabled={disabled}
      onFocus={event => event.currentTarget.select()}
      onChange={event => setDraft(event.currentTarget.value)}
      onBlur={() => {
        setDraft(null);
        const match = /^(\d+)\s*[%％]?$/.exec(draft?.trim() ?? "");
        const percent = Number(match?.[1]);
        if (Number.isSafeInteger(percent) && percent > 0) onCommit(percent);
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
        if (event.key === "Escape") {
          event.stopPropagation();
          setDraft(null);
        }
      }}
      onKeyUp={event => {
        if (event.key === "Escape") event.stopPropagation();
      }}
    />
  );
}

interface PlotToolbarProps {
  mode: PlotMode;
  onModeChange: (mode: PlotMode) => void;
  onClear: () => void;
  onZoom: (factor: number) => void;
  onZoomPercentChange: (percent: number) => void;
  zoomPercent: number;
  onFit: () => void;
  disabled: boolean;
  busy: boolean;
  selectionTools: boolean;
  hasSelection: boolean;
}

export function PlotToolbar({
  mode, onModeChange, onClear, onZoom, onZoomPercentChange, zoomPercent, onFit, disabled, busy, selectionTools, hasSelection,
}: PlotToolbarProps) {
  return (
    <Toolbar.Root className="plot-toolbar" aria-label="绘图操作" aria-busy={busy}>
      {selectionTools && <>
        <div className="plot-tool-group" role="group" aria-label="选择与平移">
          <ToolButton label="平移画布" disabled={disabled} aria-pressed={mode === "panZoom"} onClick={() => onModeChange("panZoom")}>
            <Hand aria-hidden="true" />
          </ToolButton>
          <ToolButton label="Lasso" hint="套索（按住 Shift 追加）" disabled={disabled} aria-pressed={mode === "lasso"} onClick={() => onModeChange("lasso")}>
            <Lasso aria-hidden="true" />
          </ToolButton>
          <ToolButton label="矩形选择" hint="矩形选择（按住 Shift 追加）" disabled={disabled} aria-pressed={mode === "rectangle"} onClick={() => onModeChange("rectangle")}>
            <SquareDashed aria-hidden="true" />
          </ToolButton>
          <ToolButton label="清除选择" hint="清除选择（Esc 或双击画布）" disabled={disabled || !hasSelection} onClick={onClear}>
            <Eraser aria-hidden="true" />
          </ToolButton>
        </div>
        <Toolbar.Separator className="plot-tool-divider" />
      </>}
      <div className="plot-tool-group" role="group" aria-label="缩放与视图">
        <ToolButton label="缩小" disabled={disabled} onClick={() => onZoom(1 / 0.75)}><Minus aria-hidden="true" /></ToolButton>
        <ZoomPercentInput value={zoomPercent} disabled={disabled} onCommit={onZoomPercentChange} />
        <ToolButton label="放大" disabled={disabled} onClick={() => onZoom(0.75)}><Plus aria-hidden="true" /></ToolButton>
        <ToolButton label="适应画布" disabled={disabled} onClick={onFit}><Maximize aria-hidden="true" /></ToolButton>
      </div>
    </Toolbar.Root>
  );
}
