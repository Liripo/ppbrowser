import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Dna, Layers2, SlidersHorizontal, X } from "lucide-react";
import { Popover, RadioGroup } from "radix-ui";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "./ui/select";
import { Slider } from "./ui/slider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { AlignmentColorEditor, ColorRampRange } from "./alignment-color-editor";
import { ExploreGenePicker } from "./explore-gene-picker";
import { ExploreGeneSets, type ExploreGeneSet, type ExploreGeneSetInput } from "./explore-gene-sets";
import { ExploreSidebarSeparator } from "./explore-sidebar-separator";
import { ScatterPlot, type PlotProps } from "./scatter-plot";
import { EmptyDataset, Loading } from "./workspace-state";
import { desktop, meanExpression, numericObservation } from "@/lib/api";
import { colorRamp, defaultRampColors, defaultRampRange, type ColorRampStops } from "@/lib/alignment-colors";
import { categoricalColors } from "@/lib/categorical-colors";
import { number, orderedProjections, title, type Dataset, type Projection } from "@/lib/data";
import { exampleProgressLabel } from "@/lib/example";
import { useTheme } from "@/hooks/use-theme";
import { useExploreSpatialReference } from "@/hooks/use-explore-spatial-reference";
import type { Workspace } from "@/hooks/use-workspace";
import "./explore.css";

interface ExploreProps {
  w: Workspace;
  annotationPanel?: ReactNode;
  onSelectRows?: PlotProps["onSelectRows"];
  preview?: { name: string; projection: Projection; dismiss: () => void; revision?: number };
  draftFields?: { names: string[]; select: (name: string) => void };
}

type ValueRequest = { kind: "numeric"; key: string } | { kind: "set"; genes: readonly string[] };
type ValueResult = { dataset: Dataset; request: ValueRequest } & (
  | { kind: "ready"; values: Float32Array }
  | { kind: "error"; message: string }
);
type ExploreTab = "clusters" | "genes";
interface GeneSetState {
  sets: ExploreGeneSet[];
  selectedId: string;
}

const expressionStops: Record<"light" | "dark", ColorRampStops> = {
  light: ["#e2ebe5", "#146e4e"],
  dark: ["#304d45", "#a1e4b2"],
};
const formatValue = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 5 });
const defaultPointSize = 4.5;

const formatShare = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });

function groupShare(count: number, total: number): string {
  if (count <= 0 || total <= 0) return "0%";
  const share = count / total;
  return share < 0.001 ? "<0.1%" : formatShare.format(share);
}

function valueDomain(values?: Float32Array): [number, number] | null {
  if (!values) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return min <= max ? [min, max] : null;
}

function useExploreValues(dataset: Dataset, request: ValueRequest | null) {
  const [result, setResult] = useState<ValueResult | null>(null);
  useEffect(() => {
    setResult(null);
    if (!request) return;
    let current = true;
    const pending = request.kind === "set"
      ? meanExpression(dataset, request.genes)
      : numericObservation(dataset, request.key);
    void pending.then(values => {
      if (current) setResult({ dataset, request, kind: "ready", values });
    }).catch(error => {
      if (current) setResult({ dataset, request, kind: "error", message: error instanceof Error ? error.message : String(error) });
    });
    return () => { current = false; };
  }, [dataset, request]);
  return result?.dataset === dataset && result.request === request ? result : null;
}

export function Explore(props: ExploreProps) {
  const { w } = props;
  if (w.dataset) return <ExploreDataset key={w.dataset.id} {...props} dataset={w.dataset} />;
  return <EmptyDataset
    opening={w.fileBusy}
    exampleBusy={w.exampleBusy}
    exampleLabel={w.exampleBusy ? exampleProgressLabel(w.exampleProgress) : desktop ? "打开 PBMC68K 示例" : "探索演示数据"}
    onOpen={() => void w.open()}
    onExample={() => desktop ? void w.openExample("explore") : w.demo()}
  />;
}

function ExploreDataset({ w, dataset, annotationPanel, onSelectRows, preview, draftFields }: ExploreProps & { dataset: Dataset }) {
  const { theme } = useTheme();
  const settingsTitle = useId();
  const sidebarId = useId();
  const nextGeneSetId = useRef(1);
  const [tab, setTab] = useState<ExploreTab>("clusters");
  const [groupStatistic, setGroupStatistic] = useState<"count" | "share">("count");
  const [hidden, setHidden] = useState(() => new Set<number>());
  const [pointSize, setPointSize] = useState(defaultPointSize);
  const [opacity, setOpacity] = useState(1);
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const [numericField, setNumericField] = useState("");
  const [geneSets, setGeneSets] = useState<GeneSetState>(() => ({
    sets: [{ id: "1", name: "Untitled", genes: [] }],
    selectedId: "1",
  }));
  const [expressionRanges, setExpressionRanges] = useState(() => new Map<string, [number, number]>());
  const [groupColors, setGroupColors] = useState(() => new Map<string, Map<string, string>>());
  const [rampEdits, setRampEdits] = useState<{ field: string; colors: ColorRampStops; range: [number, number] } | null>(null);
  const clusterData = preview?.projection ?? w.data;
  const activeData = tab === "clusters" ? clusterData : w.data;
  const data = activeData?.key === w.key ? activeData : null;
  const spatialReference = useExploreSpatialReference(dataset, w.key);
  const spatialOverlay = spatialReference.kind === "ready" ? spatialReference : null;
  const groupScope = preview ? `draft:${preview.name}` : `group:${w.group}`;
  const explicitColors = groupColors.get(groupScope);
  const activeSet = geneSets.sets.find(set => set.id === geneSets.selectedId) ?? geneSets.sets[0];
  const selectedGenes = activeSet.genes;
  const selectedField = preview ? `draft:${preview.name}` : numericField ? `numeric:${numericField}` : w.group ? `group:${w.group}` : "all";
  const draftNames = draftFields?.names ?? (preview ? [preview.name] : []);
  const numericActive = tab === "clusters" && !preview && !!numericField;
  const numericRequest = useMemo<ValueRequest | null>(() => numericField ? { kind: "numeric", key: numericField } : null, [numericField]);
  const meanRequest = useMemo<ValueRequest | null>(() => selectedGenes.length
    ? { kind: "set", genes: selectedGenes }
    : null, [selectedGenes]);
  const numericResult = useExploreValues(dataset, numericRequest);
  const meanResult = useExploreValues(dataset, meanRequest);
  const result = tab === "genes" ? meanResult : numericActive ? numericResult : null;
  const values = result?.kind === "ready" ? result.values : null;
  const numericValues = numericResult?.kind === "ready" ? numericResult.values : undefined;
  const numericDomain = useMemo(() => valueDomain(numericValues), [numericValues]);
  const rampDomain = numericDomain && numericDomain[0] < numericDomain[1] ? numericDomain : null;
  const ramp = rampEdits?.field === numericField ? rampEdits : { colors: defaultRampColors, range: defaultRampRange };
  const numericPalette = useMemo(() => numericActive ? colorRamp(ramp.colors, ramp.range) : undefined,
    [numericActive, ramp.colors, ramp.range]);
  const meanValues = meanResult?.kind === "ready" ? meanResult.values : undefined;
  const meanDomain = useMemo(() => valueDomain(meanValues), [meanValues]);
  const expressionDomain = meanDomain && meanDomain[0] < meanDomain[1] ? meanDomain : null;
  const expressionColors = expressionStops[theme];
  const expressionRange = expressionDomain ? expressionRanges.get(activeSet.id) ?? defaultRampRange : defaultRampRange;
  const expressionPalette = useMemo(() => colorRamp(expressionColors, expressionRange),
    [expressionColors, expressionRange]);
  const categories = clusterData?.categories;
  const groups = useMemo(() => categories?.map(({ name, count }, code) => ({
    code, name, count, color: explicitColors?.get(name) ?? categoricalColors[code],
  })) ?? [], [categories, explicitColors]);
  const categoricalPalette = useMemo(() => groups.map(group => group.color), [groups]);
  const groupTotal = useMemo(() => categories?.reduce((total, category) => total + category.count, 0) ?? 0, [categories]);
  const geneBackground = useMemo(() => w.data?.categories.map(() => theme === "light" ? "#8b9caf" : "#7f93aa"),
    [w.data?.categories, theme]);

  useEffect(() => {
    setHidden(new Set());
  }, [dataset, groupScope]);

  const previewName = preview?.name;
  const previewRevision = preview?.revision;
  useEffect(() => {
    if (previewName) setTab("clusters");
  }, [previewName, previewRevision]);

  const projections = orderedProjections(dataset);
  const visibleGroups = groups.filter(({ code }) => !hidden.has(code)).length;
  const allGroupsChecked = visibleGroups === groups.length ? true : visibleGroups > 0 ? "indeterminate" : false;
  const plotBusy = (!(tab === "clusters" && preview) && w.plotBusy) || Boolean(w.key && !data && !w.error);
  const expressionName = selectedGenes.length ? activeSet.name : "";

  function selectField(field: string) {
    if (field.startsWith("draft:")) {
      draftFields?.select(field.slice("draft:".length));
      return;
    }
    preview?.dismiss();
    if (field.startsWith("numeric:")) {
      setNumericField(field.slice("numeric:".length));
      return;
    }
    setNumericField("");
    w.setGroup(field === "all" ? "" : field.slice("group:".length));
  }

  function selectGeneSet(id: string) {
    setGeneSets(previous => ({ ...previous, selectedId: id }));
  }

  function createGeneSet(input: ExploreGeneSetInput) {
    const id = String(++nextGeneSetId.current);
    setGeneSets(previous => ({ sets: [...previous.sets, { id, ...input }], selectedId: id }));
  }

  function addToGeneSet(gene: string) {
    setGeneSets(previous => {
      const set = previous.sets.find(item => item.id === previous.selectedId);
      if (!set || set.genes.includes(gene)) return previous;
      const updated = { ...set, genes: [...set.genes, gene] };
      return { ...previous, sets: previous.sets.map(item => item.id === set.id ? updated : item) };
    });
  }

  function editGeneSet(id: string, update: (set: ExploreGeneSet) => ExploreGeneSet) {
    setGeneSets(previous => ({ ...previous, sets: previous.sets.map(set => set.id === id ? update(set) : set) }));
  }

  function editGroupColor(name: string, color: string) {
    setGroupColors(previous => {
      const next = new Map(previous);
      const field = new Map(next.get(groupScope));
      field.set(name, color);
      next.set(groupScope, field);
      return next;
    });
  }

  function toggleGroup(code: number, show: boolean) {
    setHidden((previous) => {
      const next = new Set(previous);
      if (show) next.delete(code);
      else next.add(code);
      return next;
    });
  }

  return (
    <div className="ppbrowser-explore">
      <div className="ppbrowser-explore-grid">
        <aside id={sidebarId} className="ppbrowser-inspector" aria-label="着色与筛选">
          <Tabs value={tab} onValueChange={value => setTab(value === "genes" ? "genes" : "clusters")} className="ppbrowser-inspector-tabs">
            <TabsList variant="line" className="ppbrowser-inspector-tab-list" aria-label="着色方式">
              <TabsTrigger value="clusters"><Layers2 aria-hidden="true" />分群</TabsTrigger>
              <TabsTrigger value="genes"><Dna aria-hidden="true" />基因</TabsTrigger>
            </TabsList>
            <TabsContent value="clusters" className="ppbrowser-inspector-content">
              <div className="ppbrowser-inspector-fields">
                <Select value={selectedField} onValueChange={selectField}>
                  <SelectTrigger className="ppbrowser-explore-select w-full" aria-label="分群依据">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="start" className="ppbrowser-field-options">
                    {draftNames.map(name => <SelectItem key={name} value={`draft:${name}`}>{name}（草稿）</SelectItem>)}
                    <SelectItem value="all">全部细胞</SelectItem>
                    {!!dataset.groupings.length && <SelectGroup>
                      <SelectLabel>分类字段</SelectLabel>
                      {dataset.groupings.map(group => <SelectItem key={group} value={`group:${group}`} title={group}>{group}</SelectItem>)}
                    </SelectGroup>}
                    {!!dataset.numericGroupings?.length && <SelectGroup>
                      <SelectLabel>数值字段</SelectLabel>
                      {dataset.numericGroupings.map(key => <SelectItem key={key} value={`numeric:${key}`} title={key}>{key}</SelectItem>)}
                    </SelectGroup>}
                  </SelectContent>
                </Select>
              </div>
              {numericField && !preview ? (
                <div className="ppbrowser-numeric-legend">
                  <div className="ppbrowser-numeric-heading">
                    <strong title={numericField}>{numericField}</strong>
                    <AlignmentColorEditor kind="ramp" colors={ramp.colors} range={ramp.range} hideRange
                      domain={rampDomain}
                      disabled={!numericActive || !numericDomain} onReset={() => setRampEdits(null)}
                      onColorsChange={colors => setRampEdits({ field: numericField, colors, range: ramp.range })}
                      onRangeChange={range => setRampEdits({ field: numericField, colors: ramp.colors, range })} />
                  </div>
                  {numericActive && !result && <p className="ppbrowser-inspector-note" role="status">正在读取数值字段…</p>}
                  {numericActive && result?.kind === "error" && <p className="ppbrowser-gene-set-error" role="alert">{result.message}</p>}
                  {numericActive && result?.kind === "ready" && !numericDomain && (
                    <p className="ppbrowser-inspector-note">该字段没有有限数值</p>
                  )}
                  {rampDomain ? (
                    <ColorRampRange inline colors={ramp.colors} range={ramp.range} domain={rampDomain}
                      disabled={!numericActive} onRangeChange={range => setRampEdits({ field: numericField, colors: ramp.colors, range })} />
                  ) : numericDomain && (
                    <div className="ppbrowser-numeric-constant" role="group" aria-label="连续色阶">
                      <div className="ppbrowser-numeric-scale" style={{ backgroundColor: ramp.colors[0] }} />
                      <span>{formatValue.format(numericDomain[0])}</span>
                    </div>
                  )}
                </div>
              ) : <>
                {!!groups.length && <div className="ppbrowser-group-visibility">
                  <label>
                    <Checkbox aria-label="显示全部分群" checked={allGroupsChecked}
                      onCheckedChange={checked => setHidden(new Set(checked ? [] : groups.map(group => group.code)))} />
                    全部
                  </label>
                  <RadioGroup.Root className="ppbrowser-group-statistic" aria-label="分群统计方式" orientation="horizontal"
                    value={groupStatistic} onValueChange={value => setGroupStatistic(value === "share" ? "share" : "count")}>
                    <RadioGroup.Item value="count">数量</RadioGroup.Item>
                    <RadioGroup.Item value="share">比例</RadioGroup.Item>
                  </RadioGroup.Root>
                </div>}
                <div className="ppbrowser-inspector-list">
                  {groups.map(({ code, name, count, color }) => (
                    <div className="ppbrowser-cluster-row" key={code}>
                      <label className="ppbrowser-cluster-label" title={name}>
                        <Checkbox
                          aria-label={`显示 ${name}`}
                          checked={!hidden.has(code)}
                          onCheckedChange={(checked) => toggleGroup(code, checked === true)}
                        />
                        <span className="ppbrowser-cluster-name">{name}</span>
                        <span className="ppbrowser-cluster-count"
                          title={groupStatistic === "share" ? "占该字段所有分组总数的比例" : "数据集中的细胞数"}>
                          {groupStatistic === "share" ? groupShare(count, groupTotal) : number(count)}
                        </span>
                      </label>
                      <Input type="color" className="alignment-color-input ppbrowser-cluster-swatch" value={color}
                        aria-label={`${name} 颜色`} title={`编辑 ${name} 的颜色`}
                        onInput={event => editGroupColor(name, event.currentTarget.value)} />
                    </div>
                  ))}
                  {plotBusy && !groups.length && <p className="ppbrowser-inspector-note">正在读取分群…</p>}
                  {!plotBusy && !groups.length && <p className="ppbrowser-inspector-note">暂无可显示的分群</p>}
                </div>
              </>}
            </TabsContent>

            <TabsContent value="genes" className="ppbrowser-inspector-content">
              <div className="ppbrowser-inspector-fields">
                <span className="ppbrowser-field-title">基因表达</span>
                <ExploreGenePicker genes={dataset.geneNames} members={selectedGenes} onSelect={addToGeneSet} />
              </div>
              <ExploreGeneSets allGenes={dataset.geneNames} sets={geneSets.sets} active={activeSet} onSelect={selectGeneSet}
                onAdd={createGeneSet} onRename={(id, name) => editGeneSet(id, set => ({ ...set, name }))}
                onRemoveGene={(id, gene) => editGeneSet(id, set => ({ ...set, genes: set.genes.filter(name => name !== gene) }))} />
              {expressionName && (
                <div className="ppbrowser-inspector-action">
                  <div className="ppbrowser-gene-key">
                    <strong title={expressionName}>{expressionName} · Mean</strong>
                    <Button variant="ghost" size="icon-xs" aria-label={numericField && !preview ? "恢复数值着色" : "恢复分群着色"}
                      onClick={() => setTab("clusters")}><X aria-hidden="true" /></Button>
                  </div>
                  <p className="ppbrowser-expression-count">{number(activeSet.genes.length)} 个基因</p>
                  {!meanResult && <span role="status">正在读取表达…</span>}
                  {meanResult?.kind === "error" && <p role="alert" className="ppbrowser-gene-set-error">{meanResult.message}</p>}
                  {meanValues && (
                    <div className="ppbrowser-expression-key" role="group" aria-label="表达强度由低到高">
                      {expressionDomain ? (
                        <ColorRampRange inline colors={expressionColors} range={expressionRange} domain={expressionDomain}
                          onRangeChange={range => setExpressionRanges(previous => new Map(previous).set(activeSet.id, range))} />
                      ) : (
                        <div className="ppbrowser-numeric-constant">
                          <div className="ppbrowser-numeric-scale" style={{ backgroundColor: expressionColors[0] }} />
                          <span>{meanDomain ? formatValue.format(meanDomain[0]) : "没有有限的表达值"}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </TabsContent>
          </Tabs>
        </aside>

        <ExploreSidebarSeparator panelId={sidebarId} />

        <section className="ppbrowser-plot-card" aria-label="细胞散点图工作区">
          <div className="ppbrowser-plot-controls glass-surface">
            <div className="ppbrowser-plot-options">
              <label htmlFor="explore-projection">坐标</label>
              <Select value={w.key || undefined} onValueChange={w.setKey} disabled={!projections.length}>
                <SelectTrigger id="explore-projection" className="ppbrowser-explore-select ppbrowser-projection-select" aria-label="投影类型">
                  <SelectValue placeholder="无可用坐标" />
                </SelectTrigger>
                <SelectContent position="popper" align="start">
                  {projections.map((key) => <SelectItem key={key} value={key}>{key === "spatial" ? key : title(key)}</SelectItem>)}
                </SelectContent>
              </Select>
              <Popover.Root>
                <Popover.Trigger asChild>
                  <Button variant="outline" size="icon" className="ppbrowser-display-settings" aria-label="显示设置" title="显示设置">
                    <SlidersHorizontal aria-hidden="true" />
                  </Button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content align="start" sideOffset={8} collisionPadding={12} className="ppbrowser-explore-popover ppbrowser-plot-settings"
                    aria-labelledby={settingsTitle}>
                    <div className="ppbrowser-plot-settings-heading">
                      <h3 id={settingsTitle}>显示设置</h3>
                      <Button type="button" variant="ghost" size="xs" disabled={pointSize === defaultPointSize}
                        onClick={() => setPointSize(defaultPointSize)}>恢复默认点大小</Button>
                    </div>
                    <div className="ppbrowser-plot-setting">
                      <span>点大小</span>
                      <Slider min={0.5} max={20} step={0.25} value={[pointSize]}
                        onValueChange={([value]) => setPointSize(value)} aria-label="点大小" />
                      <output>{pointSize}</output>
                    </div>
                    <div className="ppbrowser-plot-setting">
                      <span>不透明度</span>
                      <Slider min={0.1} max={1} step={0.05} value={[opacity]}
                        onValueChange={([value]) => setOpacity(value)} aria-label="点不透明度" />
                      <output>{Math.round(opacity * 100)}%</output>
                    </div>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              {!!data?.invalid && <span className="ppbrowser-coordinate-warning" role="status">{number(data.invalid)} 个无效点已跳过</span>}
            </div>
            <div className="ppbrowser-plot-actions">
              <div ref={setToolbarHost} className="plot-toolbar-host ppbrowser-plot-toolbar-host" />
            </div>
          </div>

          <div className="ppbrowser-plot-canvas">
            {plotBusy ? (
              <Loading text="正在读取坐标…" />
            ) : data && spatialReference.kind === "loading" ? (
              <Loading text="正在读取组织切片…" />
            ) : data ? (
              <ScatterPlot
                data={data}
                dataset={dataset}
                hidden={tab === "clusters" && !numericActive ? hidden : undefined}
                values={values}
                gene={tab === "genes" ? expressionName && `${expressionName} · Mean` : numericActive ? numericField : undefined}
                pointColors={tab === "genes" ? (values ? expressionPalette : geneBackground) : (values ? numericPalette : categoricalPalette)}
                image={spatialOverlay?.image}
                alignment={spatialOverlay?.alignment}
                imageOpacity={0.85}
                scalePointsWithZoom={!!spatialOverlay}
                opacity={opacity}
                pointSize={pointSize}
                hideAxisTicks
                toolbarHost={toolbarHost}
                onSelectRows={onSelectRows}
              />
            ) : (
              <div className="empty-panel">
                <Layers2 className="empty-icon" aria-hidden="true" />
                <h2>没有可用的坐标</h2>
                <p>选择包含 UMAP、t-SNE、PCA 或空间坐标的 h5ad 文件。</p>
              </div>
            )}
            {annotationPanel}
          </div>
        </section>
      </div>
    </div>
  );
}
