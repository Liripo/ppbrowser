import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { ExampleId, ExampleProgress } from "./example";
import type { AnnotationColumn, AnnotationDraft } from "./annotations";
import { alignmentDocument, decodeProjection, type Dataset, type TissueImage, type Transform } from "./data";
import { demoExpression, demoProjection } from "./demo";
export const desktop=isTauri();
const exampleCommands = {
  pbmc68k: { cached: "example_cached", download: "download_example" },
  "covid19-lung": { cached: "covid_example_cached", download: "download_covid_example" },
  visium: { cached: "visium_example_cached", download: "download_visium_example" },
} satisfies Record<ExampleId, { cached: string; download: string }>;
export async function exampleCached(example: ExampleId = "visium"): Promise<boolean> {
  return desktop ? invoke<boolean>(exampleCommands[example].cached) : false;
}
export async function downloadExample(onProgress: (p: ExampleProgress) => void, example: ExampleId = "visium"): Promise<string> {
  if (!desktop) throw new Error("请在 ppBrowser 桌面版下载并打开 h5ad 示例。");
  const channel = new Channel<ExampleProgress>();
  channel.onmessage = onProgress;
  return invoke<string>(exampleCommands[example].download, {onProgress: channel});
}
export async function openDataset(path?:string, requireSpatial = false):Promise<Dataset|null>{
  if(!desktop)throw new Error("本地 h5ad 需要桌面版。请运行 npm run desktop；浏览器中可以探索演示数据。");
  return invoke<Dataset|null>("open_h5ad",{path:path||null,requireSpatial});
}
export async function hasSpatialCoordinates(path: string): Promise<boolean> {
  return invoke<boolean>("has_spatial_coordinates", { path });
}
export async function projection(dataset:Dataset,key:string,group:string){
  if(dataset.demo){
    const data = demoProjection(dataset.cells,key);
    if (!group) {
      data.codes.fill(0);
      data.categories = [{ name: key === "spatial" ? "全部点位" : "全部细胞", count: data.x.length }];
    }
    return data;
  }
  const bytes=await invoke<ArrayBuffer>("read_projection",{id:dataset.id,key,group});
  return decodeProjection(bytes,key);
}
export async function expression(dataset:Dataset,gene:string){
  if(dataset.demo)return demoExpression(dataset.cells,gene);
  const buffer=await invoke<ArrayBuffer>("read_expression",{id:dataset.id,gene});
  if(buffer.byteLength!==dataset.cells*4)throw new Error("表达数据长度不一致");
  return new Float32Array(buffer);
}
export async function meanExpression(dataset: Dataset, genes: readonly string[]): Promise<Float32Array> {
  const unique = [...new Set(genes)];
  if (!unique.length) throw new Error("请至少选择一个基因");
  if (dataset.demo) {
    const available = new Set(dataset.geneNames);
    if (unique.some(gene => !available.has(gene))) throw new Error("基因集合含有当前数据中不存在的基因");
    const sums = new Float64Array(dataset.cells);
    for (const gene of unique) {
      const values = demoExpression(dataset.cells, gene);
      for (let row = 0; row < sums.length; row++) sums[row] += values[row];
    }
    return Float32Array.from(sums, sum => sum / unique.length);
  }
  const buffer = await invoke<ArrayBuffer>("read_mean_expression", { id: dataset.id, genes: unique });
  if (buffer.byteLength !== dataset.cells * 4) throw new Error("基因集合分数长度不一致");
  return new Float32Array(buffer);
}

export async function annotationColumn(dataset: Dataset, key: string): Promise<AnnotationColumn> {
  if (dataset.demo) {
    const data = demoProjection(dataset.cells, "X_umap");
    return { name: key, categories: data.categories.map(category => category.name), codes: Int32Array.from(data.codes), overwriteAllowed: true };
  }
  const packet = await invoke<ArrayBuffer>("read_obs_categories", { id: dataset.id, key });
  if (packet.byteLength < 4) throw new Error("分类列数据不完整");
  const size = new DataView(packet).getUint32(0, true);
  const offset = 4 + Math.ceil(size / 4) * 4;
  if (packet.byteLength !== offset + dataset.cells * 4) throw new Error("分类列数据长度不一致");
  const header: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(packet, 4, size)));
  if (!header || typeof header !== "object" || !("categories" in header) || !Array.isArray(header.categories) ||
      !header.categories.every(category => typeof category === "string") ||
      !("overwriteAllowed" in header) || typeof header.overwriteAllowed !== "boolean") {
    throw new Error("分类列数据格式无效");
  }
  const codes = new Int32Array(packet, offset, dataset.cells);
  return { name: key, categories: header.categories, codes, overwriteAllowed: header.overwriteAllowed };
}

export async function saveAnnotation(dataset: Dataset, drafts: AnnotationDraft[], mode: "copy" | "replace"): Promise<string | null> {
  if (!desktop || dataset.demo) throw new Error("保存分类需要桌面版和本地 h5ad 文件");
  const columns = drafts.map(({ name, categories, replaceExisting }) => ({ name, categories, replaceExisting }));
  const header = new TextEncoder().encode(JSON.stringify({ id: dataset.id, mode, columns }));
  const packet = new Uint8Array(4 + header.byteLength + drafts.length * dataset.cells * 4);
  const view = new DataView(packet.buffer);
  view.setUint32(0, header.byteLength, true);
  packet.set(header, 4);
  let offset = 4 + header.byteLength;
  for (const draft of drafts) {
    for (const code of draft.codes) {
      view.setInt32(offset, code, true);
      offset += 4;
    }
  }
  return invoke<string | null>("save_obs_annotation", packet);
}
export async function numericObservation(dataset: Dataset, key: string): Promise<Float32Array> {
  const buffer = await invoke<ArrayBuffer>("read_numeric_observation", { id: dataset.id, key });
  if (buffer.byteLength !== dataset.cells * 4) throw new Error("数值字段长度不一致");
  return new Float32Array(buffer);
}
export async function cellName(dataset:Dataset,row:number){
  return dataset.demo?`DEMO-${String(row+1).padStart(7,"0")}`:invoke<string>("cell_name",{id:dataset.id,row});
}
export async function exportAlignment(dataset:Dataset,image:TissueImage,transform:Transform){
  if(!desktop){
    const blob=new Blob([JSON.stringify(alignmentDocument(dataset,image,transform),null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="spatial-alignment.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return a.download;
  }
  return invoke<string|null>("export_alignment",{alignment:{source:dataset.name,demo:!!dataset.demo,imageName:image.name,imageWidth:image.width,imageHeight:image.height,transform}});
}
export async function saveAlignedDataset(dataset: Dataset, transform: Transform): Promise<string | null> {
  if (!desktop || dataset.demo) throw new Error("保存对齐后的 h5ad 需要桌面版和本地数据文件。");
  return invoke<string | null>("save_aligned_h5ad", { id: dataset.id, transform });
}
export async function spatialReference(dataset: Dataset): Promise<TissueImage | null> {
  if (!desktop || dataset.demo) return null;
  const packet = await invoke<ArrayBuffer>("read_spatial_reference", { id: dataset.id });
  if (!packet.byteLength) return null;
  if (packet.byteLength < 16) throw new Error("组织切片数据不完整");
  const header = new DataView(packet);
  const width = header.getUint32(0, true);
  const height = header.getUint32(4, true);
  const spatialScale = header.getFloat64(8, true);
  const pixels = width * height;
  const offset = packet.byteLength === 24 + pixels * 3 ? 24 : 16;
  if (!width || !height || width > 4096 || height > 4096 || pixels > 8 * 1024 * 1024 ||
      !Number.isFinite(spatialScale) || spatialScale <= 0 || packet.byteLength !== offset + pixels * 3) {
    throw new Error("组织切片尺寸或坐标比例无效");
  }
  const diameter = offset === 24 ? header.getFloat64(16, true) : 0;
  const spotDiameterFullres = Number.isFinite(diameter) && diameter > 0 ? diameter : undefined;
  const rgb = new Uint8Array(packet, offset);
  const rgba = new ImageData(width, height);
  for (let pixel = 0; pixel < pixels; pixel++) {
    const source = pixel * 3, target = pixel * 4;
    rgba.data[target] = rgb[source];
    rgba.data[target + 1] = rgb[source + 1];
    rgba.data[target + 2] = rgb[source + 2];
    rgba.data[target + 3] = 255;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法生成组织切片预览");
  ctx.putImageData(rgba, 0, 0);
  return { url: await imageUrl(canvas), name: "内嵌组织切片", width, height, previewWidth: width, previewHeight: height, spatialScale, spotDiameterFullres };
}

async function imageUrl(canvas: HTMLCanvasElement): Promise<string> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(result => result ? resolve(result) : reject(new Error("图片预览生成失败")), "image/png");
  });
  return URL.createObjectURL(blob);
}

export async function tissueImage(file:File):Promise<TissueImage>{
  if(!/image\/(png|jpeg|webp)/.test(file.type))throw new Error("请使用 PNG、JPEG 或 WebP 组织图片");
  const bitmap=await createImageBitmap(file),width=bitmap.width,height=bitmap.height;
  const scale=Math.min(1,4096/Math.max(width,height));
  const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
  const ctx=canvas.getContext("2d");if(!ctx){bitmap.close();throw new Error("无法解码组织图片");}
  ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
  return {url:await imageUrl(canvas),name:file.name,width,height,previewWidth:canvas.width,previewHeight:canvas.height};
}
