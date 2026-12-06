import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Dna, Layers2, Search, SlidersHorizontal, X } from "lucide-react";
import { Popover } from "radix-ui";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "./ui/select";
import { Slider } from "./ui/slider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { AlignmentColorEditor } from "./alignment-color-editor";
import { ExploreGenePicker } from "./explore-gene-picker";
import { ExploreGeneSets, type ExploreGeneSet, type ExploreGeneSetInput } from "./explore-gene-sets";
import { ScatterPlot } from "./scatter-plot";
import { EmptyDataset, Loading } from "./workspace-state";
import { desktop, meanExpression, numericObservation } from "@/lib/api";
import { colorRamp, defaultRampColors, defaultRampRange, type ColorRampStops } from "@/lib/alignment-colors";
import { colors, number, orderedProjections, title, type Dataset, type Projection } from "@/lib/data";
import { exampleProgressLabel } from "@/lib/example";
import { useTheme } from "@/hooks/use-theme";
import type { Workspace } from "@/hooks/use-workspace";
import "./explore.css";

interface ExploreProps {
  w: Workspace;
  annotationPanel?: ReactNode;
  onSelectRows?: (rows: Uint32Array) => void;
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
  selectedId: string | null;
}

const expressionStops: Record<"light" | "dark", ColorRampStops> = {
  light: ["#e2ebe5", "#146e4e"],
  dark: ["#304d45", "#a1e4b2"],
};
const formatValue = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 5 });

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

function untitledName(sets: ExploreGeneSet[]): string {
  const names = new Set(sets.map(set => set.name));
  if (!names.has("Untitled")) return "Untitled";
  let suffix = 2;
  while (names.has(`Untitled ${suffix}`)) suffix++;
  return `Untitled ${suffix}`;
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
  const nextGeneSetId = useRef(1);
  const [tab, setTab] = useState<ExploreTab>("clusters");
  const [hidden, setHidden] = useState(() => new Set<number>());
  const [groupSearch, setGroupSearch] = useState("");
  const [pointSize, setPointSize] = useState(2.5);
  const [opacity, setOpacity] = useState(0.75);
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const [numericField, setNumericField] = useState("");
  const [geneSets, setGeneSets] = useState<GeneSetState>(() => ({
    sets: [{ id: "1", name: "Untitled", genes: [] }],
    selectedId: "1",
  }));
  const [groupColors, setGroupColors] = useState(() => new Map<string, Map<string, string>>());
  const [rampEdits, setRampEdits] = useState<{ field: string; colors: ColorRampStops; range: [number, number] } | null>(null);
  const clusterData = preview?.projection ?? w.data;
  const data = tab === "clusters" ? clusterData : w.data;
  const groupScope = preview ? `draft:${preview.name}` : `group:${w.group}`;
  const explicitColors = groupColors.get(groupScope);
  const activeSet = geneSets.sets.find(set => set.id === geneSets.selectedId) ?? null;
  const selectedGenes = activeSet?.genes;
  const selectedField = preview ? `draft:${preview.name}` : numericField ? `numeric:${numericField}` : w.group ? `group:${w.group}` : "all";
  const draftNames = draftFields?.names ?? (preview ? [preview.name] : []);
  const numericActive = tab === "clusters" && !preview && !!numericField;
  const numericRequest = useMemo<ValueRequest | null>(() => numericField ? { kind: "numeric", key: numericField } : null, [numericField]);
  const meanRequest = useMemo<ValueRequest | null>(() => selectedGenes?.length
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
  const categories = clusterData?.categories;
  const groups = useMemo(() => categories?.map(({ name, count }, code) => ({
    code, name, count, color: explicitColors?.get(name) ?? colors[code % colors.length],
  })) ?? [], [categories, explicitColors]);
  const categoricalPalette = useMemo(() => explicitColors ? groups.map(group => group.color) : undefined,
    [explicitColors, groups]);
  const geneBackground = useMemo(() => w.data?.categories.map(() => theme === "light" ? "#8b9caf" : "#7f93aa"),
    [w.data?.categories, theme]);

  useEffect(() => {
    setHidden(new Set());
    setGroupSearch("");
  }, [dataset, groupScope]);

  const previewName = preview?.name;
  const previewRevision = preview?.revision;
  useEffect(() => {
    if (previewName) setTab("clusters");
  }, [previewName, previewRevision]);

  const projections = orderedProjections(dataset);
  const groupQuery = groupSearch.trim().toLowerCase();
  const matchedGroups = groups.filter(({ name }) => name.toLowerCase().includes(groupQuery));
  const visibleGroups = groups.filter(({ code }) => !hidden.has(code)).length;
  const plotBusy = !(tab === "clusters" && preview) && (w.plotBusy || Boolean(w.key && !data && !w.error));
  const expressionName = activeSet?.genes.length ? activeSet.name : "";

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

  function selectGeneSet(id: string | null) {
    setGeneSets(previous => ({ ...previous, selectedId: id }));
  }

  function createGeneSet(input: ExploreGeneSetInput) {
    const id = String(++nextGeneSetId.current);
    setGeneSets(previous => ({ sets: [...previous.sets, { id, ...input }], selectedId: id }));
  }

  function addToGeneSet(gene: string) {
    const id = String(++nextGeneSetId.current);
    setGeneSets(previous => {
      const set = previous.sets.find(item => item.id === previous.selectedId);
      if (!set) {
        const draft = { id, name: untitledName(previous.sets), genes: [gene] };
        return { sets: [...previous.sets, draft], selectedId: id };
      }
      if (set.genes.includes(gene)) return previous;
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
        <aside className="ppbrowser-inspector" aria-label="着色与筛选">
          <Tabs value={tab} onValueChange={value => setTab(value === "genes" ? "genes" : "clusters")} className="ppbrowser-inspector-tabs">
            <TabsList variant="line" className="ppbrowser-inspector-tab-list" aria-label="着色方式">
              <TabsTrigger value="clusters"><Layers2 aria-hidden="true" />分群</TabsTrigger>
              <TabsTrigger value="genes"><Dna aria-hidden="true" />基因</TabsTrigger>
            </TabsList>
            <TabsContent value="clusters" className="ppbrowser-inspector-content">
              <div className="ppbrowser-inspector-fields">
                <label htmlFor="explore-grouping">obs 着色字段</label>
                <Select value={selectedField} onValueChange={selectField}>
                  <SelectTrigger id="explore-grouping" className="ppbrowser-explore-select w-full" aria-label="分群依据">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="start" className="ppbrowser-field-options">
                    {draftNames.map(name => <SelectItem key={name} value={`draft:${name}`}>{name}（草稿）</SelectItem>)}
                    <SelectItem value="all">全部细胞</SelectItem>
                    {!!dataset.groupings.length && <SelectGroup>
                      <SelectLabel>分类字段</SelectLabel>
                      {dataset.groupings.map(group => <SelectItem key={group} value={`group:${group}`} title={group}>{title(group)}</SelectItem>)}
                    </SelectGroup>}
                    {!!dataset.numericGroupings?.length && <SelectGroup>
                      <SelectLabel>数值字段</SelectLabel>
                      {dataset.numericGroupings.map(key => <SelectItem key={key} value={`numeric:${key}`} title={key}>{title(key)}</SelectItem>)}
                    </SelectGroup>}
                  </SelectContent>
                </Select>
                {(!numericField || preview) && <div className="ppbrowser-explore-search">
                  <Search aria-hidden="true" />
                  <Input
                    type="search"
                    aria-label="查找分群"
                    placeholder="查找分群…"
                    value={groupSearch}
                    onChange={(event) => setGroupSearch(event.target.value)}
                  />
                </div>}
              </div>
              {numericField && !preview ? (
                <div className="ppbrowser-numeric-legend">
                  <div className="ppbrowser-numeric-heading">
                    <strong title={title(numericField)}>{title(numericField)}</strong>
                    <AlignmentColorEditor kind="ramp" colors={ramp.colors} range={ramp.range}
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
                  {numericDomain && <>
                    <div className="ppbrowser-numeric-scale" aria-label="连续色阶"
                      style={rampDomain
                        ? { backgroundImage: `linear-gradient(90deg, ${ramp.colors.join(", ")})` }
                        : { backgroundColor: ramp.colors[0] }} />
                    <div className="ppbrowser-numeric-ticks">
                      {(rampDomain ? ramp.range : [0]).map(percent => {
                        const fraction = percent / 100;
                        const value = numericDomain[0] * (1 - fraction) + numericDomain[1] * fraction;
                        return <span key={percent}>{formatValue.format(value)}</span>;
                      })}
                    </div>
                  </>}
                </div>
              ) : <>
                <div className="ppbrowser-inspector-list-header">
                  <span>{visibleGroups} / {groups.length} 组可见</span>
                  {!!groups.length && <div className="ppbrowser-group-visibility" role="group" aria-label="分群显隐">
                    <Button variant="ghost" size="xs" aria-label="显示全部分群" disabled={visibleGroups === groups.length}
                      onClick={() => setHidden(new Set())}>显示全部</Button>
                    <Button variant="ghost" size="xs" aria-label="隐藏全部分群" disabled={!visibleGroups}
                      onClick={() => setHidden(new Set(groups.map(group => group.code)))}>隐藏全部</Button>
                  </div>}
                </div>
                <div className="ppbrowser-inspector-list">
                  {matchedGroups.map(({ code, name, count, color }) => (
                    <div className="ppbrowser-cluster-row" key={code}>
                      <label className="ppbrowser-cluster-label" title={name}>
                        <Checkbox
                          aria-label={`显示 ${name}`}
                          checked={!hidden.has(code)}
                          onCheckedChange={(checked) => toggleGroup(code, checked === true)}
                        />
                        <span className="ppbrowser-cluster-name">{name}</span>
                        <span className="ppbrowser-cluster-count" title="数据集中的细胞数">{number(count)}</span>
                      </label>
                      <Input type="color" className="alignment-color-input ppbrowser-cluster-swatch" value={color}
                        aria-label={`${name} 颜色`} title={`编辑 ${name} 的颜色`}
                        onInput={event => editGroupColor(name, event.currentTarget.value)} />
                    </div>
                  ))}
                  {plotBusy && !groups.length && <p className="ppbrowser-inspector-note">正在读取分群…</p>}
                  {!plotBusy && !matchedGroups.length && (
                    <p className="ppbrowser-inspector-note">{groups.length ? "没有匹配的分群" : "暂无可显示的分群"}</p>
                  )}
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
              {expressionName && activeSet && (
                <div className="ppbrowser-inspector-action">
                  <div className="ppbrowser-gene-key">
                    <strong title={expressionName}>{expressionName} · Mean</strong>
                    <Button variant="ghost" size="icon-xs" aria-label={numericField && !preview ? "恢复数值着色" : "恢复分群着色"}
                      onClick={() => setTab("clusters")}><X aria-hidden="true" /></Button>
                  </div>
                  <p className="ppbrowser-expression-count">{number(activeSet.genes.length)} 个基因</p>
                  {!meanResult && <span role="status">正在读取表达…</span>}
                  {meanResult?.kind === "error" && <p role="alert" className="ppbrowser-gene-set-error">{meanResult.message}</p>}
                  {values && <div className="ppbrowser-expression-key" aria-label="表达强度由低到高">
                    <span>低</span><span className="ppbrowser-expression-scale" aria-hidden="true"
                      style={{ backgroundImage: `linear-gradient(90deg, ${expressionStops[theme].join(", ")})` }} /><span>高</span>
                  </div>}
                </div>
              )}
            </TabsContent>
          </Tabs>
        </aside>

        <section className="ppbrowser-plot-card" aria-label="细胞散点图工作区">
          <div className="ppbrowser-plot-controls glass-surface">
            <div className="ppbrowser-plot-options">
              <label htmlFor="explore-projection">坐标</label>
              <Select value={w.key || undefined} onValueChange={w.setKey} disabled={!projections.length}>
                <SelectTrigger id="explore-projection" className="ppbrowser-explore-select ppbrowser-projection-select" aria-label="投影类型">
                  <SelectValue placeholder="无可用坐标" />
                </SelectTrigger>
                <SelectContent position="popper" align="start">
                  {projections.map((key) => <SelectItem key={key} value={key}>{title(key)}</SelectItem>)}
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
                    <h3 id={settingsTitle}>显示设置</h3>
                    <div className="ppbrowser-plot-setting">
                      <span>点大小</span>
                      <Slider min={0.5} max={6} step={0.25} value={[pointSize]}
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
            ) : data ? (
              <ScatterPlot
                data={data}
                dataset={dataset}
                hidden={tab === "clusters" && !numericActive ? hidden : undefined}
                values={values}
                gene={tab === "genes" ? expressionName && `${expressionName} · Mean` : numericActive ? title(numericField) : undefined}
                pointColors={tab === "genes" ? (values ? undefined : geneBackground) : (values ? numericPalette : categoricalPalette)}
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
