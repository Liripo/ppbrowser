import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import createScatterplot, { createRenderer } from "regl-scatterplot";
import { scaleLinear, type ScaleLinear } from "d3-scale";
import { AlertCircle } from "lucide-react";
import { PlotToolbar, type PlotMode } from "./plot-toolbar";
import { cellName } from "@/lib/api";
import { alignmentPalettes, colorRamp } from "@/lib/alignment-colors";
import { categoricalColors } from "@/lib/categorical-colors";
import { fitTissueImage, identity, normalized, previewMatrix, spatialMarkerSize, type Dataset, type Projection, type TissueImage, type Transform } from "@/lib/data";
import { useTheme } from "@/hooks/use-theme";
import { cn } from "@/lib/utils";

type Scatter = ReturnType<typeof createScatterplot>;
// 1.16 ships actionKeyMap at runtime but its Properties declaration still lists keyMap.
type ScatterOptions=NonNullable<Parameters<typeof createScatterplot>[0]>&{actionKeyMap:{lasso?:"shift";merge?:"shift"}};
export interface PlotViewZoomControl {
  setZoom: (zoom: number) => void;
  reset: () => void;
}
export interface PlotProps {
  data: Projection; dataset: Dataset; hidden?: Set<number>; values?: Float32Array|null; gene?: string;
  pointSize?: number; opacity?: number; image?: TissueImage|null; imageOpacity?:number;
  /** Colors in category order, or a ramp in ascending numeric order. */
  pointColors?: string[];
  alignment?: Transform; drafting?:boolean; dragPoints?:boolean;
  onDraft?:(t:Transform)=>void; onCommit?:()=>void; onBegin?:()=>void;
  onSelectRows?: (rows: Uint32Array, reason?: "deselect") => void; compact?:boolean;
  toolbarHost?: HTMLDivElement | null;
  selectionTools?: boolean;
  hideAxisTicks?: boolean;
  scalePointsWithZoom?: boolean;
  onViewZoom?: (zoom: number) => void;
  onImageFitScale?: (scale: number) => void;
  viewZoomControl?: (control: PlotViewZoomControl | null) => void;
  onAlignmentWheel?: (factor: number, position: [number, number]) => void;
}
interface Hover {index:number; name:string; px:number; py:number}
interface Axes {x:ScaleLinear<number,number>; y:ScaleLinear<number,number>}
type PlotDomains = Pick<ReturnType<typeof normalized>, "domainX" | "domainY">;
type ImageFit = ReturnType<typeof fitTissueImage>;
interface PendingFrame { ticket: number; previousPoints: unknown; alignment: Transform }
interface FittedView {
  datasetId: number;
  key: string;
  bounds: Projection["bounds"];
  image: PlotProps["image"];
}
type ColorSource = Pick<PlotProps, "data" | "values" | "image" | "pointColors">;
interface PlotColors extends ColorSource {
  palette: string[];
  min: number;
  range: number;
}
const unaligned = identity();
const emptySelection = new Uint32Array();
const minTissueZoom = 0.25;
const maxTissueZoom = 16;
const expressionPalette = {
  light: colorRamp(["#e2ebe5", "#146e4e"], [0, 100]),
  dark: colorRamp(["#304d45", "#a1e4b2"], [0, 100]),
};

function plotAppearance() {
  const styles = getComputedStyle(document.documentElement);
  return {
    backgroundColor: styles.getPropertyValue("--plot-background").trim(),
    pointColorHover: styles.getPropertyValue("--plot-hover").trim(),
    lassoColor: styles.getPropertyValue("--plot-lasso").trim(),
    lassoLineWidth: 1.5,
  };
}

function pointPalette({ data, values, image, pointColors }: ColorSource) {
  if (values) return pointColors?.length ? pointColors : expressionPalette.light;
  const fallback = image ? alignmentPalettes.clear : categoricalColors;
  return Array.from({ length: Math.max(1, data.categories.length) }, (_, index) =>
    pointColors?.[index] ?? fallback[index],
  );
}

function tooltipColor(frame: PlotColors, index: number) {
  const category = frame.data.codes[index];
  if (!frame.values) return frame.palette[category] ?? frame.palette[0];
  const value = frame.values[frame.data.rows[index]];
  const unit = frame.range > 0 && Number.isFinite(value) ? (value - frame.min) / frame.range : 0;
  const normalized = Math.fround(Math.min(1, Math.max(0, unit)));
  const colorIndex = Math.floor(Math.fround(normalized * (frame.palette.length - 1)));
  return frame.palette[colorIndex];
}

function renderedPointSize(props: PlotProps, alignment: Transform, fit: ImageFit) {
  const registrationScale = props.image ? alignment.scale / (props.image.spatialScale ?? 1) : 1;
  const diameter = props.pointSize ?? (props.image ? spatialMarkerSize(props.image, fit.scale) : 2.5);
  // The renderer multiplies linear point sizes by the absolute camera zoom.
  const baseSize = props.scalePointsWithZoom ? diameter / fit.cameraZoom : diameter;
  const size = baseSize * registrationScale;
  return size > 0 ? size : 2.5;
}

function plotScales({ domainX, domainY }: PlotDomains) {
  return { xScale: scaleLinear().domain(domainX), yScale: scaleLinear().domain(domainY) };
}

function resetPlotView(instance: Scatter, cameraZoom: number, domains: PlotDomains | null) {
  instance.reset({ preventEvent: true });
  if (cameraZoom !== 1 && domains) {
    instance.get("camera").lookAt([0, 0], 1 / cameraZoom, 0);
    void instance.set(plotScales(domains));
  }
  instance.redraw();
}

function zoomPlotView(instance: Scatter, scale: number) {
  const distance = 1 / scale;
  if (!Number.isFinite(distance) || distance <= 0) return;
  const camera = instance.get("camera");
  camera.lookAt(camera.target, distance, camera.rotation);
  instance.redraw();
}

function limitTissueScale(scale: number, fittedScale: number) {
  return Math.min(maxTissueZoom * fittedScale, Math.max(minTissueZoom * fittedScale, scale));
}

function applyPreview(canvas: HTMLCanvasElement, view: Axes, committed: Transform, target?: Transform) {
  const { x, y } = view;
  canvas.style.transform = !target || committed === target ? "none"
    : previewMatrix(committed, target, x(1) - x(0), y(1) - y(0), x(0), y(0));
}

export function ScatterPlot(props:PlotProps){
  const { theme } = useTheme();
  const pointColors = props.pointColors ?? (props.values ? expressionPalette[theme] : undefined);
  const root=useRef<HTMLDivElement>(null),canvas=useRef<HTMLCanvasElement>(null),plot=useRef<Scatter|null>(null);
  const tissue = useRef<HTMLImageElement>(null);
  const latest = useRef({ ...props, pointColors });
  latest.current = { ...props, pointColors };
  const committed=useRef<Transform>(unaligned),scales=useRef<Axes|null>(null),queue=useRef(Promise.resolve());
  const pendingFrame = useRef<PendingFrame | null>(null);
  const fittedView = useRef<FittedView | null>(null);
  const domains = useRef<PlotDomains | null>(null);
  const viewport = useRef<[width: number, height: number]>([0, 0]);
  const cameraFit = useRef(1);
  const stagedColors = useRef<PlotColors | null>(null);
  const [paintedColors, setPaintedColors] = useState<PlotColors | null>(null);
  const showPoints = useRef(true);
  const alive=useRef(true),generation=useRef(0),hoverId=useRef(0),hoverCache=useRef(new Map<number,string>());
  const [ready,setReady]=useState(0),[hasPainted,setHasPainted]=useState(false),[error,setError]=useState("");
  const [hover,setHover]=useState<Hover|null>(null),[axes,setAxes]=useState<Axes|null>(null);
  const [mode,setMode]=useState<PlotMode>("panZoom"),[selected,setSelected]=useState(0);
  const [zoomPercent, setZoomPercent] = useState(100);
  const drag=useRef<{x:number;y:number;t:Transform;sx:number;sy:number}|null>(null);
  const pointer=useRef({px:0,py:0});
  const hoverPaused = useRef(false);
  const pointSize = props.pointSize;
  const opacity = props.opacity ?? .8;
  const scaleMode = props.scalePointsWithZoom ? "linear" : "constant";
  const hasPoints = props.data.x.length > 0;
  const pointsHidden = !hasPoints || (pointSize !== undefined && pointSize <= 0) || opacity <= 0;
  const drawing = !hasPainted && hasPoints;
  const handlesAlignmentWheel = !!props.onAlignmentWheel;
  const handlesTissueWheel = !!props.image && !handlesAlignmentWheel;

  const clearSelection = useCallback(() => {
    plot.current?.deselect({ preventEvent: true });
    setSelected(0);
    latest.current.onSelectRows?.(emptySelection, "deselect");
  }, []);

  useEffect(() => {
    if (props.selectionTools === false) return;
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") clearSelection();
    };
    window.addEventListener("keyup", handleKeyUp);
    return () => window.removeEventListener("keyup", handleKeyUp);
  }, [clearSelection, props.selectionTools]);

  useLayoutEffect(()=>{
    alive.current=true;
    const element = root.current;
    const targetCanvas = canvas.current;
    if (!element || !targetCanvas) return;
    const renderCanvas = document.createElement("canvas");
    let context: WebGLRenderingContext | null = null;
    let renderer: ReturnType<typeof createRenderer> | undefined;
    let observer:ResizeObserver|undefined;
    let measuredDpr = 0, resizeRevision = 0, appliedResize = 0;

    const dispose = () => {
      if (!alive.current) return;
      alive.current = false;
      generation.current++;
      pendingFrame.current = null;
      fittedView.current = null;
      domains.current = null;
      stagedColors.current = null;
      observer?.disconnect();
      const instance = plot.current;
      plot.current = null;
      try {
        instance?.destroy();
      } finally {
        try {
          renderer?.destroy();
        } finally {
          // regl frees its resources while the browser still owns the WebGL context.
          if (context && !context.isContextLost()) context.getExtension("WEBGL_lose_context")?.loseContext();
        }
      }
    };

    const initialize = (width: number, height: number) => {
      const ratio = window.devicePixelRatio;
      const pixelRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
      renderCanvas.width = Math.max(1, Math.ceil(width * pixelRatio));
      renderCanvas.height = Math.max(1, Math.ceil(height * pixelRatio));
      context = renderCanvas.getContext("webgl", { antialias: true, preserveDrawingBuffer: true });
      if (!context || context.isContextLost()) throw new Error("无法建立 WebGL 绘图环境，请检查显卡驱动后重新打开页面。");

      const plotRenderer = createRenderer({ canvas: renderCanvas });
      renderer = plotRenderer;
      if (!plotRenderer.isSupported) throw new Error("当前设备缺少绘图所需的 WebGL 浮点纹理支持，请检查显卡驱动。");

      const initial = latest.current;
      const fit = fitTissueImage(initial.image, width, height);
      cameraFit.current = fit.cameraZoom;
      if (initial.image) initial.onImageFitScale?.(fit.scale);
      const canSelect = initial.selectionTools !== false;
      const options:ScatterOptions={canvas:targetCanvas,renderer:plotRenderer,width,height,
        pointSize:renderedPointSize(initial, initial.alignment ?? unaligned, fit),pointColor:[categoricalColors[0]],colorBy:"valueA",opacity:.8,
        pointSizeSelected:2,pointOutlineWidth:canSelect ? .75 : 1,pointScaleMode:latest.current.scalePointsWithZoom?"linear":"constant",deselectOnDblClick:false,deselectOnEscape:false,
        opacityInactiveScale: canSelect ? .6 : 1,
        actionKeyMap:canSelect ? {lasso:"shift",merge:"shift"} : {},
        ...plotAppearance(), spatialIndexUseWorker:true};
      const instance=createScatterplot(options);
      plot.current=instance;
      let reportedZoom: number | undefined;
      let reportedFitScale: number | undefined;
      let rendered = false;
      let firstFrame = true;
      let visibleColors: PlotColors | null = null;
      let selectingRegion = false;
      const render = plotRenderer.render;
      plotRenderer.render = (draw, target) => {
        if (resizeRevision !== appliedResize) return;
        const pending = pendingFrame.current;
        // Hold the visible buffer while scatterplot replaces its texture and spatial index.
        if (pending && (!instance.get("isPointsDrawn") || instance.get("points") === pending.previousPoints)) return;
        if (pending) {
          committed.current = pending.alignment;
          pendingFrame.current = null;
          // Rebase the DOM preview before the new pixels enter the visible canvas.
          if (scales.current) applyPreview(target, scales.current, committed.current, latest.current.alignment);
        }
        render(draw, target);
        rendered = true;
      };
      // `drawing` runs synchronously after the pixels are copied; `draw` arrives in a later task.
      instance.subscribe("drawing", () => {
        if (!alive.current || !rendered) return;
        rendered = false;
        if (firstFrame) {
          firstFrame = false;
          setHasPainted(true);
        }
        if (visibleColors !== stagedColors.current) {
          visibleColors = stagedColors.current;
          setPaintedColors(visibleColors);
        }
        targetCanvas.style.opacity = showPoints.current ? "" : "0";
        const { onViewZoom, onImageFitScale, image: img, alignment } = latest.current;
        const zoom = instance.get("camera").scaling[0] / cameraFit.current;
        const validZoom = Number.isFinite(zoom) && zoom > 0;
        if (validZoom && zoom !== reportedZoom) {
          reportedZoom = zoom;
          if (latest.current.toolbarHost) setZoomPercent(Math.round(zoom * 100));
          onViewZoom?.(zoom);
        }
        const x = instance.get("xScale") as ScaleLinear<number, number> | undefined;
        const y = instance.get("yScale") as ScaleLinear<number, number> | undefined;
        if (!x || !y) return;
        const view = { x, y };
        scales.current = view;
        applyPreview(targetCanvas, view, committed.current, alignment);
        if (!img) {
          setAxes({ x: x.copy(), y: y.copy() });
          return;
        }
        const left = x(0), top = y(0);
        const sx = (x(img.width) - left) / img.width, sy = (y(img.height) - top) / img.height;
        if (tissue.current) {
          tissue.current.style.transform = `matrix(${sx},0,0,${sy},${left},${top})`;
          tissue.current.style.visibility = "visible";
        }
        if (validZoom && onImageFitScale) {
          const fitScale = Math.round(Math.min(Math.abs(sx), Math.abs(sy)) / zoom * 1e6) / 1e6;
          if (fitScale > 0 && fitScale !== reportedFitScale) {
            reportedFitScale = fitScale;
            onImageFitScale(fitScale);
          }
        }
      });
      instance.subscribe("view",()=>{setHover(null);});
      instance.subscribe("pointOver",(index)=>{
        if(latest.current.drafting||drag.current||hoverPaused.current||pendingFrame.current)return;
        const p=latest.current.data,ds=latest.current.dataset,row=p.rows[index];
        const ticket=++hoverId.current;
        setHover({index,name:hoverCache.current.get(row)||`细胞 #${row+1}`,...pointer.current});
        void cellName(ds,row).then(name=>{
          if(!alive.current||ticket!==hoverId.current)return;
          if(hoverCache.current.size>512)hoverCache.current.clear();hoverCache.current.set(row,name);
          setHover(prev=>prev?.index===index?{...prev,name}:prev);
        }).catch(()=>{});
      });
      instance.subscribe("pointOut",()=>{hoverId.current++;setHover(null);});
      instance.subscribe("lassoStart", () => { selectingRegion = true; });
      instance.subscribe("select", ({points}) => {
        if (latest.current.selectionTools === false) {
          instance.deselect();
          return;
        }
        if (!visibleColors || pendingFrame.current) return;
        setSelected(points.length);
        if (!selectingRegion) latest.current.onSelectRows?.(emptySelection);
      });
      instance.subscribe("lassoEnd", () => {
        selectingRegion = false;
        if (!visibleColors || pendingFrame.current || latest.current.selectionTools === false) return;
        const rows = visibleColors.data.rows;
        const points = instance.get("selectedPoints");
        setSelected(points.length);
        latest.current.onSelectRows?.(Uint32Array.from(points, point => rows[point]));
      });
      instance.subscribe("deselect", () => {
        setSelected(0);
        latest.current.onSelectRows?.(emptySelection, "deselect");
      });
      setReady(v=>v+1);
    };

    const measure = (width: number, height: number) => {
      // History navigation can mount the chart before its parent is visible.
      // regl-scatterplot's initial camera projection requires a nonzero viewport.
      if (!alive.current || !Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return;
      const dpr = window.devicePixelRatio;
      const [previousWidth, previousHeight] = viewport.current;
      const instance = plot.current;
      if (instance && width === previousWidth && height === previousHeight && dpr === measuredDpr) return;
      viewport.current = [width, height];
      measuredDpr = dpr;
      if (instance) {
        const revision = ++resizeRevision;
        renderer?.resize(Math.ceil(width), Math.ceil(height));
        void instance.set({ width, height }).then(() => {
          if (plot.current !== instance || revision !== resizeRevision) return;
          const current = latest.current;
          const fit = fitTissueImage(current.image, width, height);
          const camera = instance.get("camera");
          if (fit.cameraZoom !== cameraFit.current) {
            camera.lookAt(camera.target, camera.distance[0] * cameraFit.current / fit.cameraZoom, camera.rotation);
            cameraFit.current = fit.cameraZoom;
          }
          // set() changes the projection on the next frame. Refresh the D3
          // domains once it is ready, using the original image coordinates.
          void instance.set({
            ...(domains.current && plotScales(domains.current)),
            pointSize: renderedPointSize(current, pendingFrame.current?.alignment ?? committed.current, fit),
          });
          appliedResize = revision;
          hoverId.current++;
          setHover(null);
          instance.redraw();
        });
        return;
      }
      try {
        initialize(width, height);
      } catch (cause) {
        const message = context?.isContextLost()
          ? "WebGL 绘图环境已中断，请重新打开页面。"
          : cause instanceof Error ? cause.message : String(cause);
        dispose();
        setError(message);
      }
    };

    observer = new ResizeObserver(([entry]) => measure(entry.contentRect.width, entry.contentRect.height));
    observer.observe(element);
    const bounds = element.getBoundingClientRect();
    measure(bounds.width, bounds.height);
    return dispose;
  },[]);

  useEffect(() => {
    const instance = plot.current;
    if (!ready || !instance) return;
    void instance.set(plotAppearance()).catch(error => {
      if (alive.current && plot.current === instance) setError(`绘图失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }, [ready, theme]);

  useEffect(()=>{
    hoverCache.current.clear();setHover(null);setSelected(0);
    plot.current?.deselect({ preventEvent: true });
    latest.current.onSelectRows?.(emptySelection);
  },[props.dataset.id,props.data]);

  useEffect(() => {
    const element = root.current;
    if (!element || !handlesAlignmentWheel) return;

    const handleWheel = (event: WheelEvent) => {
      const { dragPoints, onAlignmentWheel } = latest.current;
      const view = scales.current;
      if (!dragPoints || !onAlignmentWheel || !view) return;
      const deltaMode = event.deltaMode;
      const deltaY = event.deltaY;
      if (deltaY === 0) return;
      const bounds = element.getBoundingClientRect();
      const position: [number, number] = [
        view.x.invert(event.clientX - bounds.left),
        view.y.invert(event.clientY - bounds.top),
      ];
      const unit = deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? bounds.height
        : deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      const factor = Math.exp(-deltaY * unit * .002);
      if (!position.every(Number.isFinite) || !Number.isFinite(factor) || factor <= 0) return;
      event.preventDefault();
      event.stopPropagation();
      hoverPaused.current = true;
      hoverId.current++;
      setHover(null);
      onAlignmentWheel(factor, position);
    };

    element.addEventListener("wheel", handleWheel, { capture: true, passive: false });
    return () => element.removeEventListener("wheel", handleWheel, true);
  }, [handlesAlignmentWheel]);

  useEffect(() => {
    const element = root.current;
    if (!element || !handlesTissueWheel) return;

    const handleWheel = (event: WheelEvent) => {
      const { image } = latest.current;
      const instance = plot.current;
      const view = scales.current;
      const delta = event.deltaY || event.deltaX;
      if (!image || !instance || !view || !delta) return;

      const bounds = element.getBoundingClientRect();
      const { width, height } = bounds;
      if (!width || !height) return;
      const left = Math.max(0, view.x(0));
      const right = Math.min(width, view.x(image.width));
      const top = Math.max(0, view.y(0));
      const bottom = Math.min(height, view.y(image.height));
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      const withinTissue = x >= left && x <= right && y >= top && y <= bottom;
      const tissueVisible = left < right && top < bottom;
      // A pivot in the blank margin can push the entire tissue out on zoom-in.
      const pivotX = withinTissue ? x : tissueVisible ? (left + right) / 2 : width / 2;
      const pivotY = withinTissue ? y : tissueVisible ? (top + bottom) / 2 : height / 2;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? height : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 12 : 1;
      const camera = instance.get("camera");
      const currentScale = camera.scaling[0];
      const nextScale = limitTissueScale(currentScale * Math.exp(-delta * unit / height), cameraFit.current);

      event.preventDefault();
      event.stopPropagation();
      const factor = nextScale / currentScale;
      camera.scale([factor, factor], [(2 * pivotX - width) / height, 1 - 2 * pivotY / height]);
      instance.redraw();
    };

    element.addEventListener("wheel", handleWheel, { capture: true, passive: false });
    return () => element.removeEventListener("wheel", handleWheel, true);
  }, [handlesTissueWheel]);

  useEffect(()=>{
    const instance=plot.current;if(!ready||!instance||props.drafting)return;
    const ticket=++generation.current;setError("");setHover(null);hoverId.current++;
    queue.current=queue.current.catch(()=>{}).then(async()=>{
      if(!alive.current||ticket!==generation.current||latest.current.drafting||!props.data.x.length)return;
      const t=props.alignment??unaligned,positions=normalized(props.data,props.image||null,t);
      const w=new Float32Array(props.data.x.length);
      let min = Infinity, range = 0;
      const { data, values, image } = props;
      if (values) {
        let max = -Infinity;
        for (const value of values) {
          if (Number.isFinite(value)) {
            min = Math.min(min, value);
            max = Math.max(max, value);
          }
        }
        range = max - min;
        if (range > 0) {
          for (let i = 0; i < w.length; i++) {
            const value = values[data.rows[i]];
            if (Number.isFinite(value)) w[i] = (value - min) / range;
          }
        }
      }
      const current = latest.current;
      const paletteOverride = current.data === data && current.values === values && current.image === image
        ? current.pointColors : pointColors;
      const colorSource = { data, values, image, pointColors: paletteOverride };
      const palette = pointPalette(colorSource);
      stagedColors.current = { ...colorSource, palette, min, range };
      pendingFrame.current = { ticket, previousPoints: instance.get("points"), alignment: t };
      domains.current = { domainX: positions.domainX, domainY: positions.domainY };
      await instance.set({
        ...plotScales(domains.current), aspectRatio: positions.aspect,
        // Multi-color selections already inherit encoded colors. Preserve the
        // original color for single-color selections as well.
        pointColor: palette, pointColorActive: palette[0], colorBy: props.values ? "valueB" : "valueA",
        pointSize: renderedPointSize(latest.current, t, fitTissueImage(image, ...viewport.current)),
      });
      if (!alive.current || plot.current !== instance) return;
      const previous = fittedView.current;
      if (!previous || previous.datasetId !== props.dataset.id || previous.key !== data.key || previous.image !== image ||
          data.bounds.some((value, index) => value !== previous.bounds[index])) {
        // `set` updates the aspect matrix on the next frame. Fit only once that matrix is ready, before drawing.
        cameraFit.current = fitTissueImage(image, ...viewport.current).cameraZoom;
        resetPlotView(instance, cameraFit.current, domains.current);
        fittedView.current = { datasetId: props.dataset.id, key: data.key, bounds: data.bounds, image };
      }
      await instance.draw({x:positions.x,y:positions.y,z:props.data.codes,w},{zDataType:"categorical",wDataType:"continuous",preventFilterReset:true});
    }).catch(e=>{
      if (pendingFrame.current?.ticket === ticket) pendingFrame.current = null;
      if (alive.current && ticket === generation.current) setError(`绘图失败：${e instanceof Error ? e.message : String(e)}`);
    });
  },[ready,props.dataset.id,props.data,props.values,props.image,props.alignment,props.drafting]);

  useLayoutEffect(() => {
    const instance = plot.current;
    const frame = stagedColors.current;
    if (!ready || !instance || !frame || frame.data !== props.data || frame.values !== props.values ||
        frame.image !== props.image || frame.pointColors === pointColors) return;
    // The staged texture can belong to an indexing draw. Keep its encoding and
    // update only its colors; the renderer will reveal it with the matching points.
    const source = { ...frame, pointColors };
    const palette = pointPalette(source);
    stagedColors.current = { ...source, palette };
    void instance.set({ pointColor: palette, pointColorActive: palette[0] }).catch(error => {
      if (alive.current && plot.current === instance) setError(`绘图失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }, [ready, props.data, props.values, props.image, pointColors]);

  useLayoutEffect(() => {
    if (canvas.current && scales.current) applyPreview(canvas.current, scales.current, committed.current, props.alignment);
  }, [props.alignment]);

  useLayoutEffect(() => {
    showPoints.current = !pointsHidden;
    if (pointsHidden && canvas.current) canvas.current.style.opacity = "0";
    const instance = plot.current;
    if (!instance) return;
    const options: Parameters<Scatter["set"]>[0] & { lassoType: "rectangle" | "freeform" } = {
      pointSize: renderedPointSize(latest.current, pendingFrame.current?.alignment ?? committed.current, fitTissueImage(latest.current.image, ...viewport.current)),
      opacity: opacity > 0 ? opacity : .8,
      pointScaleMode: scaleMode,
      cameraIsFixed: !!props.dragPoints,
      mouseMode: mode === "rectangle" ? "lasso" : mode,
      lassoType: mode === "rectangle" ? "rectangle" : "freeform",
    };
    void instance.set(options);
  }, [ready, pointSize, opacity, pointsHidden, scaleMode, props.dragPoints, mode]);

  useEffect(() => {
    const publish = props.viewZoomControl;
    const instance = plot.current;
    if (!ready || !publish || !instance) return;
    publish({
      setZoom: (zoom) => {
        if (plot.current === instance) zoomPlotView(instance, zoom * cameraFit.current);
      },
      reset: () => {
        if (plot.current !== instance) return;
        setHover(null);
        resetPlotView(instance, cameraFit.current, domains.current);
      },
    });
    return () => publish(null);
  }, [ready, props.viewZoomControl]);

  useEffect(()=>{
    const instance=plot.current;if(!ready||!instance||!props.data.x.length)return;
    const hidden=props.hidden;
    queue.current=queue.current.catch(()=>{}).then(async()=>{
      if(!alive.current)return;
      if(!hidden?.size)await instance.unfilter();
      else {const indices:number[]=[];for(let i=0;i<props.data.codes.length;i++)if(!hidden.has(props.data.codes[i]))indices.push(i);await instance.filter(indices);}
    });
  },[ready,props.hidden,props.data]);

  const move=(event:React.PointerEvent<HTMLDivElement>)=>{
    const bounds=root.current!.getBoundingClientRect();pointer.current={px:event.clientX-bounds.left,py:event.clientY-bounds.top};
    if(drag.current&&props.onDraft){
      const d=drag.current;
      props.onDraft({...d.t,tx:d.t.tx+(event.clientX-d.x)/d.sx,ty:d.t.ty+(event.clientY-d.y)/d.sy});
    }else{
      if (!props.drafting && !pendingFrame.current) hoverPaused.current = false;
      if (hover) setHover(h=>h?{...h,...pointer.current}:h);
    }
  };
  const endDrag=(event:React.PointerEvent<HTMLDivElement>)=>{
    if (!drag.current) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    props.onCommit?.();
  };
  const hp=!pointsHidden&&hover&&paintedColors?.data===props.data&&paintedColors.values===props.values&&props.data.x[hover.index]!==undefined?hover:null;
  const category=hp?props.data.categories[props.data.codes[hp.index]]:null;
  const hoverValue=hp?props.values?.[props.data.rows[hp.index]]:undefined;
  const zoom = (factor: number) => {
    const instance = plot.current;
    const camera = instance?.get("camera");
    if (camera) {
      const distance = handlesTissueWheel
        ? 1 / limitTissueScale(camera.scaling[0] / factor, cameraFit.current) : camera.distance[0] * factor;
      camera.lookAt(camera.target, distance, camera.rotation);
    }
    instance?.redraw();
  };
  const zoomToPercent = (percent: number) => {
    const instance = plot.current;
    if (!instance) return;
    const scale = percent / 100 * cameraFit.current;
    zoomPlotView(instance, handlesTissueWheel ? limitTissueScale(scale, cameraFit.current) : scale);
  };

  return <>
    {!props.compact && props.toolbarHost && createPortal(
      <PlotToolbar
        mode={mode}
        onModeChange={setMode}
        onClear={clearSelection}
        onZoom={zoom}
        onZoomPercentChange={zoomToPercent}
        zoomPercent={zoomPercent}
        onFit={() => { if (plot.current) resetPlotView(plot.current, cameraFit.current, domains.current); }}
        busy={drawing}
        disabled={!ready || drawing || !!error || !props.data.x.length}
        selectionTools={props.selectionTools !== false}
        hasSelection={selected > 0}
      />,
      props.toolbarHost,
    )}
    <div className={cn("scatter-root",props.image&&"with-tissue",props.compact&&"compact")} ref={root}
    data-testid="scatter-plot" onPointerMove={move} onPointerLeave={()=>{if(!drag.current)setHover(null);}}
    onPointerDownCapture={event=>{
      if(!props.dragPoints||!props.image||event.button!==0||(event.target as HTMLElement).closest("button"))return;
      const s=scales.current;if(!s)return;
      hoverPaused.current = true;
      hoverId.current++;
      event.currentTarget.setPointerCapture(event.pointerId);props.onBegin?.();setHover(null);
      drag.current={x:event.clientX,y:event.clientY,t:props.alignment||identity(),sx:s.x(1)-s.x(0),sy:s.y(1)-s.y(0)};
    }} onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
    {props.image&&<img ref={tissue} className="tissue-layer" draggable={false} alt="组织切片参考图" src={props.image.url} style={{width:props.image.width,height:props.image.height,opacity:props.imageOpacity??1}}/>}
    <canvas ref={canvas} aria-label={props.image?"空间点位与组织切片叠加图":props.data.key==="spatial"?"空间坐标散点图":"细胞降维散点图"}
      className={cn("scatter-canvas",props.dragPoints&&"drag-points")}
      onDoubleClick={props.selectionTools === false ? undefined : clearSelection}
      data-x-domain={axes ? JSON.stringify(axes.x.domain()) : undefined}
      data-y-domain={axes ? JSON.stringify(axes.y.domain()) : undefined}
      data-x-range={axes ? JSON.stringify(axes.x.range()) : undefined}
      data-y-range={axes ? JSON.stringify(axes.y.range()) : undefined}
    />
    {!props.compact&&!props.image&&axes&&<div className="plot-axes" aria-hidden="true">
      {!props.hideAxisTicks && axes.x.ticks(5).map(t=><span key={t} className="x-tick" style={{left:axes.x(t)}}>{Number(t.toPrecision(4))}</span>)}
      {!props.hideAxisTicks && axes.y.ticks(5).map(t=><span key={t} className="y-tick" style={{top:axes.y(t)}}>{Number(t.toPrecision(4))}</span>)}
      <span className="axis-name-x">{props.data.key==="spatial"?"空间 X":`${props.data.key.replace(/^X_/,"").toUpperCase()} 1`}</span>
      <span className="axis-name-y">{props.data.key==="spatial"?"空间 Y":`${props.data.key.replace(/^X_/,"").toUpperCase()} 2`}</span>
    </div>}
    {hp&&!props.drafting&&<div className="point-tooltip" data-testid="point-tooltip" style={{left:Math.min((hp.px||root.current!.clientWidth/2)+16,root.current!.clientWidth-240),top:Math.min((hp.py||root.current!.clientHeight/2)+16,root.current!.clientHeight-150)}}>
      <strong>{hp.name}</strong><span><i style={{background:paintedColors ? tooltipColor(paintedColors, hp.index) : undefined}}/>{category?.name}</span>
      <small>X {props.data.x[hp.index].toFixed(3)} <b>·</b> Y {props.data.y[hp.index].toFixed(3)}</small>
      {hoverValue!==undefined&&Number.isFinite(hoverValue)&&<small>{props.gene} <b>{hoverValue.toPrecision(4)}</b></small>}
    </div>}
    {drawing&&!error&&<div className="plot-loading" role="status"><span className="loader"/>正在准备 {props.data.x.length.toLocaleString()} 个点位</div>}
    {!drawing&&!error&&!props.data.x.length&&<div className="empty-panel"><h2>没有可显示的有效坐标</h2><p>请检查所选 obsm 坐标是否包含有限数值。</p></div>}
    {error&&<div className="plot-error" role="alert"><AlertCircle/><strong>无法显示散点图</strong><p>{error}</p></div>}
    </div>
  </>;
}
