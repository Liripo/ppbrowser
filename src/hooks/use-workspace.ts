import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { desktop, openDataset, hasSpatialCoordinates, projection, expression, numericObservation, downloadExample, exampleCached, saveAlignedDataset, spatialReference } from "@/lib/api";
import { publicExamples, type ExampleId, type ExampleProgress } from "@/lib/example";
import { demoDataset } from "@/lib/demo";
import { filePathLabel, identity, initialImageAlignment, orderedProjections, storedSpatialTransform, type Dataset, type Projection, type TissueImage, type Transform } from "@/lib/data";
import { invoke } from "@tauri-apps/api/core";
import { useLocation, useNavigate } from "react-router-dom";
import { routeAt, routePaths, type Route } from "@/lib/routes";

export type { Route } from "@/lib/routes";
type DataRoute = Exclude<Route, "home">;
type ExampleCacheStatus = "checking" | "ready" | "missing" | "failed";
export interface Recent {path:string;name:string;cells:number;opened:string;hasSpatial?:boolean}
interface OpenOptions { target?: DataRoute; initialProjection?: string; initialGroup?: string }
interface SpatialResult {
  dataset: Dataset;
  group: string;
  valueKey: string;
  projection: Projection;
  values: Float32Array | null;
}
export function useWorkspace(){
  const navigate=useNavigate(),{pathname}=useLocation(),route=routeAt(pathname);
  const setRoute=(next:Route)=>{void navigate(routePaths[next]);};
  const [dataset,setDataset]=useState<Dataset|null>(null);
  const [key,setKey]=useState("X_umap"),[group,setGroup]=useState("");
  const [data,setData]=useState<Projection|null>(null);
  const [spatialResult, setSpatialResult] = useState<SpatialResult | null>(null);
  const [spatialColor, setSpatialColor] = useState("");
  const spatialGeneration = useRef(0);
  const spatialProjection = useRef<{ dataset: Dataset; group: string; pending: Promise<Projection> } | null>(null);
  const spatialNumericKey = dataset?.numericGroupings?.includes(spatialColor) ? spatialColor : "";
  const spatialGroup = spatialNumericKey ? "" : spatialColor;
  const validSpatial = spatialResult?.dataset === dataset ? spatialResult : null;
  const spatial = validSpatial?.projection ?? null;
  const spatialGroupKey = validSpatial?.group ?? "";
  const spatialValues = validSpatial?.values ?? null;
  const spatialValueKey = validSpatial?.valueKey || undefined;
  const [fileBusy,setFileBusy]=useState(false),[plotBusy,setPlotBusy]=useState(false),[spatialBusy,setSpatialBusy]=useState(false);
  const [error,setError]=useState(""),[notice,setNotice]=useState("");
  const [gene,setGene]=useState(""),[values,setValues]=useState<Float32Array|null>(null),[geneBusy,setGeneBusy]=useState(false);
  const [image,setImage]=useState<TissueImage|null>(null),[alignment,setAlignment]=useState<Transform>(identity),[drafting,setDrafting]=useState(false);
  const [referenceBusy, setReferenceBusy] = useState(false);
  const [recent,setRecent]=useState<Recent[]>(()=>{try{return JSON.parse(localStorage.getItem("ppbrowser:recent")||"[]")}catch{return []}});
  const opening=useRef(false);
  const [exampleCache, setExampleCache] = useState<Partial<Record<ExampleId, ExampleCacheStatus>>>({});
  const pendingCacheChecks = useRef(new Set<ExampleId>());
  const [exampleBusy, setExampleBusy] = useState(false);
  const [activeExample, setActiveExample] = useState<ExampleId | null>(null);
  const [exampleProgress, setExampleProgress] = useState<ExampleProgress | null>(null);
  const checkExampleCache = useCallback((example: ExampleId) => {
    if (!desktop || pendingCacheChecks.current.has(example)) return;
    pendingCacheChecks.current.add(example);
    setExampleCache(previous => ({ ...previous, [example]: "checking" }));
    const finish = (status: Exclude<ExampleCacheStatus, "checking">) => {
      pendingCacheChecks.current.delete(example);
      setExampleCache(previous => previous[example] === "checking" ? { ...previous, [example]: status } : previous);
    };
    void exampleCached(example).then(cached => finish(cached ? "ready" : "missing"), () => finish("failed"));
  }, []);
  useEffect(() => {
    for (const example of publicExamples) checkExampleCache(example.id);
  }, [checkExampleCache]);
  const updateRecent = (update: (previous: Recent[]) => Recent[]) => {
    setRecent(previous=>{
      const items = update(previous);
      try{localStorage.setItem("ppbrowser:recent",JSON.stringify(items))}catch{}
      return items;
    });
  };
  const remember = (next: Dataset) => {
    const entry: Recent = {
      path: next.path, name: next.name, cells: next.cells, opened: new Date().toISOString(), hasSpatial: next.hasSpatial,
    };
    updateRecent(previous => [entry, ...previous.filter(file => file.path !== entry.path)].slice(0, 6));
  };
  const dataRoute: DataRoute = route === "align" ? "align" : "explore";
  const adopt=(next:Dataset, target:DataRoute=dataRoute, initialProjection?:string, initialGroup?:string)=>{
    if(dataset&&!dataset.demo)void invoke("close_dataset",{id:dataset.id}).catch(()=>{});
    const available = orderedProjections(next);
    const nextKey = initialProjection && available.includes(initialProjection) ? initialProjection : available[0] ?? "";
    spatialProjection.current = null;
    const nextGroup = initialGroup && next.groupings.includes(initialGroup) ? initialGroup : next.groupings[0] ?? "";
    setDataset(next);setData(null);setSpatialResult(null);setKey(nextKey);setGroup(nextGroup);
    const preferred = ["orig.ident", "cell_type", "seurat_clusters", "leiden", "louvain"]
      .find(name => next.groupings.includes(name));
    setSpatialColor(preferred ?? next.groupings[0] ?? next.numericGroupings?.[0] ?? "");
    setGene("");setValues(null);setImage(null);setAlignment(identity());setDrafting(false);setRoute(target);setError("");
  };
  const open=async(path?:string, { target = dataRoute, initialProjection, initialGroup }: OpenOptions = {})=>{
    if(opening.current)return false;
    opening.current=true;setFileBusy(true);setError("");
    try{
      const next=await openDataset(path, target === "align");if(!next)return false;
      adopt(next, target, initialProjection, initialGroup);
      remember(next);
      return true;
    }catch(e){
      setError(String(e instanceof Error?e.message:e));
      return false;
    }finally{opening.current=false;setFileBusy(false);}
  };
  const inspectRecent = async (path: string): Promise<boolean | null> => {
    if (opening.current) return null;
    opening.current = true;
    setFileBusy(true);
    setError("");
    try {
      const hasSpatial = await hasSpatialCoordinates(path);
      updateRecent(previous => previous.map(file => file.path === path ? { ...file, hasSpatial } : file));
      return hasSpatial;
    } catch (error) {
      setError(String(error instanceof Error ? error.message : error));
      return null;
    } finally {
      opening.current = false;
      setFileBusy(false);
    }
  };
  const saveAligned = async () => {
    if (opening.current || !dataset || !spatial || !image || drafting) return null;
    opening.current = true;
    setFileBusy(true);
    setError("");
    try {
      return await saveAlignedDataset(dataset, storedSpatialTransform(alignment, image));
    } catch (error) {
      setError(String(error instanceof Error ? error.message : error));
      return null;
    } finally {
      opening.current = false;
      setFileBusy(false);
    }
  };
  const openExample=async(target: DataRoute = "align", example: ExampleId = target === "align" ? "visium" : "pbmc68k")=>{
    if(opening.current)return;opening.current=true;setFileBusy(true);setExampleBusy(true);setExampleProgress(null);setError("");
    setActiveExample(example);
    try{
      const path = await downloadExample(setExampleProgress, example);
      setExampleCache(previous => ({ ...previous, [example]: "ready" }));
      const next=await openDataset(path, target === "align");
      if (next) {
        adopt(next, target, example === "visium" ? "spatial" : undefined, example === "covid19-lung" ? "cell_type" : undefined);
        if (example === "visium" && next.groupings.includes("cluster")) {
          setGroup("cluster");
          setSpatialColor("cluster");
        }
        remember(next);
      }
    }catch(e){setError(String(e instanceof Error?e.message:e));}
    finally{opening.current=false;setFileBusy(false);setExampleBusy(false);setActiveExample(null);setExampleProgress(null);}
  };
  const demo=(n=100_000)=>{if(!opening.current)adopt(demoDataset(n));};
  const close=()=>{
    if(opening.current)return;
    if(dataset&&!dataset.demo)void invoke("close_dataset",{id:dataset.id}).catch(()=>{});
    spatialProjection.current = null;
    setDataset(null);setData(null);setSpatialResult(null);setImage(null);setValues(null);setGene("");setRoute("home");
  };
  useEffect(()=>{
    if(route!=="explore"||!dataset||!key){setData(null);setPlotBusy(false);return;}
    let active=true;setPlotBusy(true);setData(null);setError("");
    void projection(dataset,key,group).then(p=>{if(active)setData(p)}).catch(e=>{if(active)setError(String(e))}).finally(()=>{if(active)setPlotBusy(false)});
    return()=>{active=false;};
  },[dataset,key,group,route]);
  // Invalidate before paint when the selection or dataset changes, even if an
  // earlier IPC reply arrives before the previous passive effect is cleaned up.
  useLayoutEffect(() => () => {
    spatialGeneration.current++;
  }, [dataset, route, spatialGroup, spatialNumericKey]);
  useEffect(() => {
    if (!dataset?.hasSpatial || route !== "align" ||
        (validSpatial?.group === spatialGroup && validSpatial.valueKey === spatialNumericKey)) {
      setSpatialBusy(false);
      return;
    }

    const generation = ++spatialGeneration.current;
    const isCurrent = () => generation === spatialGeneration.current;
    setSpatialBusy(true);

    let points: Promise<Projection>;
    const cached = spatialProjection.current;
    if (validSpatial?.group === spatialGroup) {
      points = Promise.resolve(validSpatial.projection);
    } else if (cached?.dataset === dataset && cached.group === spatialGroup) {
      points = cached.pending;
    } else {
      points = projection(dataset, "spatial", spatialGroup);
      spatialProjection.current = { dataset, group: spatialGroup, pending: points };
      void points.catch(() => {
        if (spatialProjection.current?.pending === points) spatialProjection.current = null;
      });
    }

    const values = spatialNumericKey ? numericObservation(dataset, spatialNumericKey) : Promise.resolve(null);
    void Promise.all([points, values]).then(([nextProjection, nextValues]) => {
      if (isCurrent()) setSpatialResult({
        dataset, group: spatialGroup, valueKey: spatialNumericKey, projection: nextProjection, values: nextValues,
      });
    }).catch(error => {
      if (isCurrent()) setError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (isCurrent()) setSpatialBusy(false);
    });
    return () => { if (isCurrent()) spatialGeneration.current++; };
  }, [dataset, route, spatialGroup, spatialNumericKey, validSpatial]);
  useEffect(() => {
    if (!desktop || route !== "align" || !dataset?.hasSpatial || dataset.demo || image) {
      setReferenceBusy(false);
      return;
    }
    let active = true;
    setReferenceBusy(true);
    void spatialReference(dataset).then(reference => {
      if (!reference) return;
      if (!active) {
        URL.revokeObjectURL(reference.url);
        return;
      }
      setImage(reference);
      setAlignment(initialImageAlignment(reference));
    }).catch(error => {
      if (active) setError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (active) setReferenceBusy(false);
    });
    return () => { active = false; };
  }, [dataset, route, image]);
  useEffect(()=>{
    setValues(null);if(!dataset||!gene){setGeneBusy(false);return;}
    let active=true;setGeneBusy(true);
    void expression(dataset,gene).then(v=>{if(active)setValues(v)}).catch(e=>{if(active){setError(String(e));setGene("")}}).finally(()=>{if(active)setGeneBusy(false)});
    return()=>{active=false;};
  },[dataset,gene]);
  useEffect(()=>{if(notice){const timer=setTimeout(()=>setNotice(""),6000);return()=>clearTimeout(timer)}},[notice]);
  useEffect(()=>()=>{if(image)URL.revokeObjectURL(image.url)},[image]);
  const clearRecent=()=>{setRecent([]);try{localStorage.removeItem("ppbrowser:recent")}catch{}};
  const copyFilePath = async () => {
    if (!dataset || dataset.demo) return;
    try {
      await navigator.clipboard.writeText(filePathLabel(dataset.path));
      setNotice("文件路径已复制");
    } catch {
      setError("无法访问剪贴板");
    }
  };
  const begin=()=>setDrafting(true);
  const commit=()=>setDrafting(false);
  const apply=(t:Transform)=>{setAlignment(t);setDrafting(false);};
  return {route,setRoute,dataset,data,spatial,key,setKey,group,setGroup,fileBusy,plotBusy,spatialBusy,error,setError,notice,setNotice,
    gene,setGene,values,geneBusy,image,setImage,alignment,setAlignment,drafting,begin,commit,apply,recent,clearRecent,open,demo,close,copyFilePath,
    exampleCache,checkExampleCache,exampleBusy,activeExample,exampleProgress,openExample,saveAligned,referenceBusy,inspectRecent,
    spatialColor,setSpatialColor,spatialValues,spatialValueKey,spatialGroupKey};
}
export type Workspace=ReturnType<typeof useWorkspace>;
