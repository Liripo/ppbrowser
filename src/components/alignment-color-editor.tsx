import { useId } from "react";
import { Palette } from "lucide-react";
import { Popover, Slider as RangeSlider } from "radix-ui";
import type { ColorRampStops } from "@/lib/alignment-colors";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import "./alignment-color-editor.css";

interface EditorActions {
  disabled?: boolean;
  onReset: () => void;
}

interface ColorRampRangeProps {
  colors: ColorRampStops;
  range: [number, number];
  domain: [number, number] | null;
  disabled?: boolean;
  onRangeChange: (range: [number, number]) => void;
}

export type AlignmentColorEditorProps = EditorActions & (
  | {
    kind: "groups";
    groups: { name: string; color: string }[];
    onGroupColor: (index: number, color: string) => void;
    onPreset: (preset: "clear" | "soft") => void;
  }
  | (ColorRampRangeProps & {
    kind: "ramp";
    hideRange?: boolean;
    onColorsChange: (colors: [string, string]) => void;
  })
);

const formatValue = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 5 });

const rampGradient = (colors: ColorRampStops) => `linear-gradient(90deg, ${colors.join(", ")})`;

function ColorField({ name, label, color, disabled, onColor }: {
  name: string;
  label: string;
  color: string;
  disabled?: boolean;
  onColor: (color: string) => void;
}) {
  return (
    <label className="alignment-color-entry">
      <span title={name}>{name}</span>
      <Input
        type="color"
        className="alignment-color-input"
        aria-label={label}
        value={color}
        disabled={disabled}
        onInput={(event) => onColor(event.currentTarget.value)}
      />
    </label>
  );
}

export function ColorRampRange({ colors, range, domain, onRangeChange, disabled, inline = false }:
  ColorRampRangeProps & { inline?: boolean }) {
  const displayValue = (percent: number) => {
    if (!domain) return `${percent}%`;
    const fraction = percent / 100;
    return formatValue.format(domain[0] * (1 - fraction) + domain[1] * fraction);
  };

  return (
    <div className={inline ? "alignment-color-range alignment-color-range-inline" : "alignment-color-range"}
      role="group" aria-label={inline ? "连续色阶" : "配色显示范围"}>
      {!inline && <div className="alignment-color-range-heading">
        <span>显示范围</span>
        <span>{displayValue(range[0])} – {displayValue(range[1])}</span>
      </div>}
      <RangeSlider.Root
        className="alignment-color-slider"
        min={0}
        max={100}
        minStepsBetweenThumbs={1}
        value={range}
        disabled={disabled || !domain}
        onValueChange={([low, high]) => onRangeChange([low, high])}
      >
        <RangeSlider.Track className="alignment-color-track">
          <RangeSlider.Range className="alignment-color-track-range"
            style={{ backgroundImage: rampGradient(colors) }} />
        </RangeSlider.Track>
        <RangeSlider.Thumb className="alignment-color-thumb" aria-label="配色范围下限" aria-valuetext={displayValue(range[0])} />
        <RangeSlider.Thumb className="alignment-color-thumb" aria-label="配色范围上限" aria-valuetext={displayValue(range[1])} />
      </RangeSlider.Root>
      <div className="alignment-color-ticks" aria-hidden="true">
        {(inline ? range : [0, 50, 100]).map((tick) => <span key={tick}>{displayValue(tick)}</span>)}
      </div>
    </div>
  );
}

function RampEditor(props: Extract<AlignmentColorEditorProps, { kind: "ramp" }>) {
  const { colors, onColorsChange, disabled, hideRange } = props;
  const lowColor = colors[0];
  const highColor = colors[colors.length - 1];
  return (
    <>
      <div className="alignment-color-endpoints">
        <ColorField name="低值颜色" label="低值颜色" color={lowColor} disabled={disabled}
          onColor={(color) => onColorsChange([color, highColor])} />
        <ColorField name="高值颜色" label="高值颜色" color={highColor} disabled={disabled}
          onColor={(color) => onColorsChange([lowColor, color])} />
      </div>
      {!hideRange && <ColorRampRange {...props} />}
    </>
  );
}

export function AlignmentColorEditor(props: AlignmentColorEditorProps) {
  const titleId = useId();
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="alignment-color-trigger"
          aria-label="调节配色"
          title="调节配色"
          disabled={props.disabled}
        >
          <Palette aria-hidden="true" />
          {props.kind === "ramp" ? (
            <span className="alignment-color-ramp-preview" aria-hidden="true"
              style={{ backgroundImage: rampGradient(props.colors) }} />
          ) : props.groups.length > 0 && (
            <span className="alignment-color-group-preview" aria-hidden="true">
              {props.groups.slice(0, 3).map((group, index) => (
                <span key={index} style={{ backgroundColor: group.color }} />
              ))}
            </span>
          )}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          aria-labelledby={titleId}
          tabIndex={-1}
          className="alignment-color-popover glass-surface"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (event.target instanceof HTMLElement) event.target.focus({ preventScroll: true });
          }}
        >
          <div className="alignment-color-heading">
            <h4 id={titleId}>点位配色</h4>
            <Button type="button" variant="ghost" size="xs" disabled={props.disabled} onClick={props.onReset}>
              恢复默认配色
            </Button>
          </div>
          {props.kind === "ramp" ? <RampEditor {...props} /> : (
            <>
              <div className="alignment-color-presets" role="group" aria-label="配色预设">
                <Button type="button" variant="outline" size="sm" disabled={props.disabled}
                  onClick={() => props.onPreset("clear")}>清晰</Button>
                <Button type="button" variant="outline" size="sm" disabled={props.disabled}
                  onClick={() => props.onPreset("soft")}>柔和</Button>
              </div>
              <ul className="alignment-color-groups" aria-label="分组颜色">
                {props.groups.map(({ name, color }, index) => (
                  <li key={`${name}-${index}`}>
                    <ColorField name={name} label={`${name} 颜色`} color={color} disabled={props.disabled}
                      onColor={(value) => props.onGroupColor(index, value)} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
