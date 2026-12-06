import { useEffect, useMemo, useRef, useState } from "react";
import { NavLink } from "react-router-dom";
import {
  ArrowLeft, ArrowUpRight, ChevronRight, Copy, Download, Ellipsis, File, FlipHorizontal2, FolderOpen, Hand,
  ImagePlus, Layers2, Loader2, Minus, Move, Plus, RotateCcw, Save, SlidersHorizontal, X, ZoomIn,
} from "lucide-react";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Input } from "./ui/input";
import { ZoomPercentInput } from "./plot-toolbar";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "./ui/select";
import { Slider } from "./ui/slider";
import { ScatterPlot, type PlotViewZoomControl } from "./scatter-plot";
import { AlignmentColorEditor } from "./alignment-color-editor";
import { ThemeToggle } from "./theme-toggle";
import { EmptyDataset, Loading } from "./workspace-state";
import { desktop, exportAlignment, tissueImage } from "@/lib/api";
import { alignmentPalettes, colorExtent, colorRamp, defaultRampColors, defaultRampRange } from "@/lib/alignment-colors";
import { alignmentPivot, identity, initialImageAlignment, matrix, number, spatialMarkerSize, title, transformAt, type TissueImage, type Transform } from "@/lib/data";
import { exampleProgressLabel } from "@/lib/example";
import { routePaths } from "@/lib/routes";
import type { Workspace } from "@/hooks/use-workspace";
import "./alignment.css";

const minViewZoom = .25;
const maxViewZoom = 4;

interface ColorEdits {
  palette?: keyof typeof alignmentPalettes;
  groups?: Record<number, string>;
  colors?: [string, string];
  range?: [number, number];
}
const defaultColorEdits: ColorEdits = {};

interface NumberFieldProps {
  label: string;
  value: number;
  step?: number;
  min?: number;
  max?: number;
  onValue: (value: number) => void;
}

function NumberField({ label, value, step = 1, min, max, onValue }: NumberFieldProps) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const precision = value !== 0 && Math.abs(value) < .0001 ? 6 : 4;
  const formatted = String(Number(value.toFixed(precision)));

  return (
    <label className="alignment-number">
      <span>{label}</span>
      <Input
        type="number"
        step={step}
        min={min}
        max={max}
        value={editing ? text : formatted}
        onFocus={() => { setText(formatted); setEditing(true); }}
        onChange={event => setText(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            event.stopPropagation();
            event.currentTarget.value = formatted;
            event.currentTarget.blur();
          }
        }}
        onBlur={event => {
          const input = event.currentTarget.value;
          const next = Number(input);
          if (input && next !== Number(formatted) && Number.isFinite(next) &&
              (min === undefined || next >= min) && (max === undefined || next <= max)) {
            onValue(next);
          }
          setEditing(false);
        }}
      />
    </label>
  );
}

interface TransformSliderProps {
  workspace: Workspace;
  property: "scale" | "rotation";
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  ticks: [string, string, string];
  pivot: readonly [number, number];
  disabled: boolean;
}

function TransformSlider({ workspace, property, label, min, max, step, value, ticks, pivot, disabled }: TransformSliderProps) {
  const pointer = useRef(false);
  const draft = useRef(false);

  const end = () => {
    if (draft.current) workspace.commit();
    pointer.current = false;
    draft.current = false;
  };

  return (
    <div
      className="alignment-transform-slider"
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onBlur={end}
    >
      <Slider
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={[Math.max(min, Math.min(max, value))]}
        disabled={disabled}
        onPointerDownCapture={event => { pointer.current = event.button === 0; }}
        onValueChange={([next]) => {
          const transformed = property === "scale" ? 10 ** next : next;
          if (!pointer.current) {
            workspace.apply(transformAt(workspace.alignment, { [property]: transformed }, pivot));
            return;
          }
          if (!draft.current) {
            workspace.begin();
            draft.current = true;
          }
          workspace.setAlignment(current => transformAt(current, { [property]: transformed }, pivot));
        }}
      />
      <div className="alignment-ticks" aria-hidden="true">{ticks.map(tick => <span key={tick}>{tick}</span>)}</div>
    </div>
  );
}

export function Alignment({ w, onDetails }: { w: Workspace; onDetails: () => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const wheelEnd = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [saved, setSaved] = useState<{ id: number; image: TissueImage; transform: Transform; path: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [tool, setTool] = useState<"align" | "view">("align");
  const [imageOpacity, setImageOpacity] = useState(.85);
  const [pointOpacity, setPointOpacity] = useState(1);
  const [imageFitScale, setImageFitScale] = useState(1);
  const [markerOverride, setMarkerOverride] = useState<{ image: TissueImage | null; size: number } | null>(null);
  const [viewZoom, setViewZoom] = useState(1);
  const [zoomControl, setZoomControl] = useState<PlotViewZoomControl | null>(null);
  const [colorState, setColorState] = useState<{ datasetId: number; fields: Record<string, ColorEdits> } | null>(null);
  const { image, spatial, alignment } = w;
  const dataset = w.dataset?.hasSpatial ? w.dataset : null;
  const hasNumericColor = w.spatialValues !== null;
  const colorKey = hasNumericColor ? `ramp:${w.spatialValueKey}` : `groups:${w.spatialGroupKey}`;
  const colorEdits = (colorState && colorState.datasetId === dataset?.id ? colorState.fields[colorKey] : undefined) ?? defaultColorEdits;
  const rampColors = colorEdits.colors ?? defaultRampColors;
  const rampRange = colorEdits.range ?? defaultRampRange;
  const groups = useMemo(() => {
    const palette = alignmentPalettes[colorEdits.palette ?? "clear"];
    return spatial?.categories.map(({ name }, index) => ({ name, color: colorEdits.groups?.[index] ?? palette[index] })) ?? [];
  }, [spatial, colorEdits]);
  const pointColors = useMemo(() => hasNumericColor
    ? colorRamp(rampColors, rampRange)
    : groups.map(group => group.color), [hasNumericColor, rampColors, rampRange, groups]);
  const numericDomain = useMemo(() => colorExtent(w.spatialValues), [w.spatialValues]);
  const defaultMarkerSize = spatialMarkerSize(image, imageFitScale);
  const requestedMarkerSize = markerOverride?.image === image ? markerOverride.size : undefined;
  const markerSize = requestedMarkerSize ?? defaultMarkerSize;
  const maxMarkerSize = Math.max(20, Math.ceil(defaultMarkerSize), markerSize);
  const setMarkerSize = (size: number) => setMarkerOverride({ image, size });
  const enabled = !!image && !!spatial;
  const canImport = !!dataset?.hasSpatial && !imageBusy && !w.referenceBusy && !w.fileBusy && !exporting;
  const inspectorDisabled = !enabled || imageBusy || w.fileBusy || exporting;
  const transformsDisabled = inspectorDisabled || w.drafting;
  const canSave = desktop && !!dataset && !dataset.demo && !transformsDisabled;
  const savedPath = saved && saved.id === dataset?.id && saved.image === image && saved.transform === alignment
    ? saved.path
    : null;
  const rotation = alignment.rotation % 360;
  const sliderRotation = rotation > 180 ? rotation - 360 : rotation < -180 ? rotation + 360 : rotation;
  const pivot = alignmentPivot(alignment, image, spatial?.bounds);
  const numericFields = dataset?.numericGroupings ?? [];

  const editColors = (update: (previous: ColorEdits) => ColorEdits) => {
    if (!dataset) return;
    setColorState(previous => {
      const fields = previous?.datasetId === dataset.id ? previous.fields : {};
      return { datasetId: dataset.id, fields: { ...fields, [colorKey]: update(fields[colorKey] ?? defaultColorEdits) } };
    });
  };
  const zoomView = (zoom: number) => zoomControl?.setZoom(
    Math.max(minViewZoom, Math.min(maxViewZoom, zoom)),
  );
  const stepViewZoom = (factor: number) => zoomView(viewZoom * factor);

  const endWheel = () => {
    if (wheelEnd.current === null) return;
    clearTimeout(wheelEnd.current);
    wheelEnd.current = null;
    w.commit();
  };
  useEffect(() => () => {
    if (wheelEnd.current !== null) {
      clearTimeout(wheelEnd.current);
      wheelEnd.current = null;
      w.commit();
    }
  }, []);

  const zoomPoints = (factor: number, position: [number, number]) => {
    if (inspectorDisabled || (w.drafting && wheelEnd.current === null)) return;
    if (wheelEnd.current === null) w.begin();
    else clearTimeout(wheelEnd.current);
    w.setAlignment(current => {
      const scale = current.scale * factor;
      return scale >= .000001 && Number.isFinite(scale)
        ? transformAt(current, { scale }, position)
        : current;
    });
    wheelEnd.current = setTimeout(endWheel, 160);
  };

  const importImage = () => fileInput.current?.click();
  const load = async (file: File) => {
    setImageBusy(true);
    w.setError("");
    try {
      w.setImage(await tissueImage(file));
      w.apply(identity());
    } catch (error) {
      w.setError(error instanceof Error ? error.message : String(error));
    } finally {
      setImageBusy(false);
    }
  };
  const exportParameters = async () => {
    if (!dataset || !image) return;
    setExporting(true);
    try {
      const path = await exportAlignment(dataset, image, alignment);
      if (path) w.setNotice("对齐参数已导出：" + path);
    } catch (error) {
      w.setError(String(error));
    } finally {
      setExporting(false);
    }
  };
  const save = async () => {
    if (!dataset || !image || !canSave) return;
    setSaving(true);
    try {
      const path = await w.saveAligned();
      if (path) {
        setSaved({ id: dataset.id, image, transform: alignment, path });
        w.setNotice("已保存对齐后的 h5ad");
      }
    } finally {
      setSaving(false);
    }
  };
  const update = (key: "tx" | "ty" | "scale" | "rotation", value: number) => {
    endWheel();
    w.apply(key === "tx" || key === "ty"
      ? { ...alignment, [key]: value }
      : transformAt(alignment, { [key]: value }, pivot));
  };
  const reset = () => {
    const initial = initialImageAlignment(image);
    if (alignment.tx !== initial.tx || alignment.ty !== initial.ty || alignment.scale !== initial.scale ||
        alignment.rotation !== initial.rotation || alignment.flipX) {
      w.apply(initial);
    }
    zoomControl?.reset();
  };

  return (
    <section className="alignment-workspace" aria-labelledby="alignment-title">
      <header className="alignment-header glass-surface">
        <div className="alignment-identity">
          <Button asChild variant="outline" size="icon" className="workspace-home-link">
            <NavLink to={routePaths.home} aria-label="ppBrowser 首页" title="返回首页"><ArrowLeft /></NavLink>
          </Button>
          <div className="alignment-heading">
            <h1 id="alignment-title">空间对齐</h1>
            {dataset && (
              <div className="alignment-source">
                <File aria-hidden="true" />
                <span title={dataset.name}>{dataset.name}</span>
                {!dataset.demo && (
                  <Button type="button" variant="ghost" size="icon-xs" aria-label="复制文件路径" title="复制文件路径"
                    onClick={() => void w.copyFilePath()}><Copy /></Button>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="alignment-actions">
          <ThemeToggle className="alignment-theme" />
          {dataset && (
            <>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label="更多对齐操作" title="更多对齐操作"><Ellipsis /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem disabled={w.fileBusy || exporting} onSelect={() => void w.open()}><FolderOpen />打开其他数据</DropdownMenuItem>
                  {image && <DropdownMenuItem disabled={!canImport} onSelect={importImage}><ImagePlus />更换组织图片</DropdownMenuItem>}
                  <DropdownMenuItem onSelect={onDetails}><Layers2 />数据说明</DropdownMenuItem>
                  <DropdownMenuItem disabled={transformsDisabled} onSelect={() => void exportParameters()}><Download />导出对齐参数</DropdownMenuItem>
                  {savedPath && <DropdownMenuItem disabled={!canSave} onSelect={() => void save()}><Save />另存 h5ad</DropdownMenuItem>}
                  <DropdownMenuItem disabled={w.fileBusy || saving || exporting} onSelect={w.close}><X />关闭当前数据集</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {savedPath ? (
                <Button size="sm" disabled={w.fileBusy} onClick={() => void w.open(savedPath, { target: "explore", initialProjection: "spatial" })} title={savedPath}>
                  {w.fileBusy ? <Loader2 className="animate-spin" /> : <ArrowUpRight />}
                  {w.fileBusy ? "正在打开…" : "打开细胞探索"}
                </Button>
              ) : (
                <Button size="sm" disabled={!canSave} onClick={() => void save()}
                  title={dataset.demo || !desktop ? "请在桌面版打开本地 h5ad 后保存" : undefined}>
                  {saving ? <Loader2 className="animate-spin" /> : <Save />}
                  {saving ? "正在保存…" : "保存 h5ad"}
                </Button>
              )}
            </>
          )}
        </div>
      </header>

      {!dataset ? (
        <div className="alignment-empty">
          <EmptyDataset
            description="选择带有空间坐标的 .h5ad 文件。"
            opening={w.fileBusy}
            exampleBusy={w.exampleBusy}
            exampleLabel={w.exampleBusy ? exampleProgressLabel(w.exampleProgress) : desktop ? "打开小鼠脑示例" : "探索演示数据"}
            onOpen={() => void w.open()}
            onExample={() => desktop ? void w.openExample("align") : w.demo()}
          />
        </div>
      ) : (
        <div className="alignment-page">
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="组织切片图片"
            data-testid="tissue-file"
            hidden
            onChange={event => {
              const file = event.currentTarget.files?.[0];
              if (file && canImport) void load(file);
              event.currentTarget.value = "";
            }}
          />
          <section className="alignment-main" aria-label="叠加画布">
            <div className="alignment-tools glass-surface" role="group" aria-label="画布操作">
              <div className="alignment-mode" role="group" aria-label="空间对齐模式">
                <Button type="button" size="sm" variant="ghost" aria-pressed={tool === "align"} disabled={!enabled} onClick={() => setTool("align")}><Move />拖动点位</Button>
                <Button type="button" size="sm" variant="ghost" aria-pressed={tool === "view"} disabled={!enabled} onClick={() => setTool("view")}><Hand />浏览画布</Button>
              </div>
              <div className="alignment-zoom" role="group" aria-label="视图缩放">
                <Button type="button" size="icon-xs" variant="ghost" aria-label="缩小视图" title="缩小视图"
                  disabled={!zoomControl || viewZoom <= minViewZoom} onClick={() => stepViewZoom(1 / 1.25)}><Minus /></Button>
                <ZoomPercentInput value={Math.round(viewZoom * 100)} disabled={!zoomControl}
                  onCommit={percent => zoomView(percent / 100)} />
                <Button type="button" size="icon-xs" variant="ghost" aria-label="放大视图" title="放大视图"
                  disabled={!zoomControl || viewZoom >= maxViewZoom} onClick={() => stepViewZoom(1.25)}><Plus /></Button>
                <Button type="button" size="sm" variant="ghost" className="alignment-reset" title="恢复初始对齐和视图"
                  disabled={transformsDisabled || !zoomControl} onClick={reset}><RotateCcw />重置</Button>
              </div>
            </div>
            <div
              className="alignment-canvas"
              onDragEnter={event => {
                if (!canImport || !event.dataTransfer.types.includes("Files")) return;
                event.preventDefault();
                dragDepth.current += 1;
                setDragOver(true);
              }}
              onDragOver={event => {
                if (!canImport || !event.dataTransfer.types.includes("Files")) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
              }}
              onDragLeave={() => {
                dragDepth.current = Math.max(0, dragDepth.current - 1);
                if (!dragDepth.current) setDragOver(false);
              }}
              onDrop={event => {
                event.preventDefault();
                dragDepth.current = 0;
                setDragOver(false);
                const file = event.dataTransfer.files[0];
                if (file && canImport) void load(file);
              }}
            >
              {(!spatial && w.spatialBusy) || imageBusy || w.referenceBusy ? (
                <Loading text={imageBusy || w.referenceBusy ? "正在读取组织切片…" : "正在读取 spatial 坐标…"} />
              ) : !image ? (
                <div className="alignment-stage-message">
                  <div className="alignment-stage-icon"><ImagePlus aria-hidden="true" /></div>
                  <h2>给空间点位一个参照</h2>
                  <p>添加组织切片作为底图，再拖动或精确调整点位。</p>
                  <Button className="alignment-stage-action" onClick={importImage}><ImagePlus />选择组织切片</Button>
                  <small>PNG、JPEG、WebP · 支持拖入图片</small>
                  {spatial && <div className="alignment-spatial-status"><i aria-hidden="true" />spatial 已就绪 · {number(spatial.x.length)} 个点位</div>}
                </div>
              ) : spatial ? (
                <ScatterPlot
                  data={spatial}
                  dataset={dataset}
                  image={image}
                  imageOpacity={imageOpacity}
                  alignment={alignment}
                  drafting={w.drafting}
                  dragPoints={tool === "align" && !inspectorDisabled}
                  onBegin={() => { endWheel(); w.begin(); }}
                  onDraft={w.setAlignment}
                  onCommit={w.commit}
                  onAlignmentWheel={zoomPoints}
                  opacity={pointOpacity}
                  pointSize={requestedMarkerSize}
                  scalePointsWithZoom
                  onViewZoom={setViewZoom}
                  onImageFitScale={image.spotDiameterFullres ? setImageFitScale : undefined}
                  viewZoomControl={setZoomControl}
                  values={w.spatialValues}
                  gene={w.spatialValueKey}
                  pointColors={pointColors}
                  selectionTools={false}
                />
              ) : (
                <Loading text="等待空间坐标…" />
              )}
              {dragOver && <div className="alignment-drop-target"><ImagePlus aria-hidden="true" />松开以导入组织切片</div>}
            </div>
          </section>

          <aside className="alignment-inspector" aria-labelledby="alignment-inspector-title">
            <div className="alignment-inspector-heading">
              <div className="alignment-inspector-icon"><SlidersHorizontal aria-hidden="true" /></div>
              <div>
                <h2 id="alignment-inspector-title">对齐参数</h2>
                <span>图像像素坐标</span>
              </div>
            </div>
            <div className="alignment-parameters">
              <fieldset disabled={inspectorDisabled} aria-label="对齐参数">
                <section className="alignment-parameter-section" aria-labelledby="alignment-color">
                  <h3 id="alignment-color"><Layers2 aria-hidden="true" />点位着色</h3>
                  <div className="alignment-color-controls">
                    <Select value={w.spatialColor || "__all"} onValueChange={value => w.setSpatialColor(value === "__all" ? "" : value)} disabled={inspectorDisabled}>
                      <SelectTrigger className="alignment-color-select" aria-label="点位着色字段"><SelectValue /></SelectTrigger>
                      <SelectContent position="popper" align="start">
                        <SelectItem value="__all">统一颜色</SelectItem>
                        {!!dataset.groupings.length && <SelectGroup>
                          <SelectLabel>分组</SelectLabel>
                          {dataset.groupings.map(group => <SelectItem key={group} value={group}>{title(group)}</SelectItem>)}
                        </SelectGroup>}
                        {!!numericFields.length && <SelectGroup>
                          <SelectLabel>数值</SelectLabel>
                          {numericFields.map(field => <SelectItem key={field} value={field}>{title(field)}</SelectItem>)}
                        </SelectGroup>}
                      </SelectContent>
                    </Select>
                    {hasNumericColor ? (
                      <AlignmentColorEditor kind="ramp" colors={rampColors} range={rampRange} domain={numericDomain}
                        disabled={inspectorDisabled || w.spatialBusy} onReset={() => editColors(() => defaultColorEdits)}
                        onColorsChange={colors => editColors(previous => ({ ...previous, colors }))}
                        onRangeChange={range => editColors(previous => ({ ...previous, range }))} />
                    ) : (
                      <AlignmentColorEditor kind="groups" groups={groups}
                        disabled={inspectorDisabled || w.spatialBusy || !groups.length} onReset={() => editColors(() => defaultColorEdits)}
                        onPreset={palette => editColors(() => ({ palette }))}
                        onGroupColor={(index, color) => editColors(previous => ({ ...previous, groups: { ...previous.groups, [index]: color } }))} />
                    )}
                  </div>
                </section>
                <section className="alignment-parameter-section" aria-labelledby="alignment-position">
                  <h3 id="alignment-position"><Move aria-hidden="true" />平移</h3>
                  <div className="alignment-number-pair">
                    <NumberField label="X / px" value={alignment.tx} onValue={value => update("tx", value)} />
                    <NumberField label="Y / px" value={alignment.ty} onValue={value => update("ty", value)} />
                  </div>
                </section>
                <section className="alignment-parameter-section" aria-labelledby="alignment-scale">
                  <div className="alignment-parameter-line">
                    <h3 id="alignment-scale"><ZoomIn aria-hidden="true" />缩放</h3>
                    <NumberField label="比例" value={alignment.scale} step={.01} min={.000001} onValue={value => update("scale", value)} />
                  </div>
                  <TransformSlider workspace={w} property="scale" label="点位缩放" min={-3} max={3} step={.01}
                    value={Math.log10(alignment.scale)} ticks={["0.001×", "1×", "1000×"]} pivot={pivot} disabled={inspectorDisabled} />
                </section>
                <section className="alignment-parameter-section" aria-labelledby="alignment-rotation">
                  <div className="alignment-parameter-line">
                    <h3 id="alignment-rotation"><RotateCcw aria-hidden="true" />旋转</h3>
                    <NumberField label="顺时针 / °" value={alignment.rotation} onValue={value => update("rotation", value)} />
                  </div>
                  <TransformSlider workspace={w} property="rotation" label="点位旋转" min={-180} max={180} step={1}
                    value={sliderRotation} ticks={["−180°", "0°", "180°"]} pivot={pivot} disabled={inspectorDisabled} />
                  <Button className="alignment-flip" variant="outline" size="sm"
                    aria-pressed={!!alignment.flipX} disabled={transformsDisabled}
                    onClick={() => w.apply(transformAt(alignment, { flipX: !alignment.flipX }, pivot))}>
                    <FlipHorizontal2 />水平翻转
                  </Button>
                </section>
                <section className="alignment-parameter-section alignment-layer-section" aria-labelledby="alignment-layers">
                  <h3 id="alignment-layers"><Layers2 aria-hidden="true" />图层</h3>
                  <div className="alignment-parameter-line alignment-marker-size">
                    <span>散点大小</span>
                    <NumberField label="点径 / px" value={markerSize} min={0} max={maxMarkerSize} step={.1} onValue={setMarkerSize} />
                  </div>
                  <div className="alignment-layer">
                    <Slider aria-label="散点大小" min={0} max={maxMarkerSize} step={.1} value={[markerSize]}
                      disabled={inspectorDisabled} onValueChange={([value]) => setMarkerSize(value)} />
                  </div>
                  <div className="alignment-layer">
                    <div><span>组织图片</span><span className="alignment-layer-value">{Math.round(imageOpacity * 100)}%</span></div>
                    <Slider aria-label="图片透明度" min={0} max={1} step={.05} value={[imageOpacity]} disabled={inspectorDisabled} onValueChange={([value]) => setImageOpacity(value)} />
                  </div>
                  <div className="alignment-layer">
                    <div><span>空间点位</span><span className="alignment-layer-value">{Math.round(pointOpacity * 100)}%</span></div>
                    <Slider aria-label="点位透明度" min={0} max={1} step={.05} value={[pointOpacity]} disabled={inspectorDisabled} onValueChange={([value]) => setPointOpacity(value)} />
                  </div>
                </section>
              </fieldset>
              <details className="alignment-matrix">
                <summary><ChevronRight aria-hidden="true" />变换矩阵 <span>3 × 3</span></summary>
                <pre>{matrix(alignment).map(row => row.map(n => n.toFixed(4).padStart(11)).join(" ")).join("\n")}</pre>
                <p>将原始 spatial 坐标映射到图像像素坐标。</p>
              </details>
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}
