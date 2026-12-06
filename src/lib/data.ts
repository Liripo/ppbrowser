export interface Dataset {
  id: number; name: string; path: string; bytes: number; cells: number; genes: number;
  geneNames: string[]; projections: string[]; groupings: string[]; hasSpatial: boolean; demo?: boolean;
  numericGroupings?: string[];
  managedExample?: boolean;
}

export function orderedProjections(dataset: Pick<Dataset, "hasSpatial" | "projections">): string[] {
  const preferred = [
    ...(dataset.hasSpatial ? ["spatial"] : []),
    ...(dataset.projections.includes("X_umap") ? ["X_umap"] : []),
  ];
  return [...new Set([...preferred, ...dataset.projections])];
}
export interface Category { name: string; count: number }
export interface Projection {
  key: string; x: Float32Array; y: Float32Array; codes: Uint32Array; rows: Uint32Array;
  categories: Category[]; total: number; invalid: number; bounds: [number,number,number,number];
}
export interface Transform { tx: number; ty: number; scale: number; rotation: number; flipX?: boolean }
export interface TissueImage {
  url: string; name: string; width: number; height: number; previewWidth: number; previewHeight: number;
  spatialScale?: number;
  spotDiameterFullres?: number;
}
export const identity = (): Transform => ({tx:0,ty:0,scale:1,rotation:0});
export const initialImageAlignment = (image: TissueImage | null): Transform =>
  ({ ...identity(), scale: image?.spatialScale ?? 1 });

const imageFitPadding = .08;
const imageFitFraction = .74;

export function fitTissueImage(image: TissueImage | null | undefined, width: number, height: number) {
  if (!image || width <= 0 || height <= 0) return { scale: 1, cameraZoom: 1 };
  const scale = Math.min(width / image.width, height / image.height) * imageFitFraction;
  // The plot's unzoomed image domain is fitted to its height.
  const cameraZoom = scale * (image.height * (1 + 2 * imageFitPadding)) / height;
  return { scale, cameraZoom };
}

export function spatialMarkerSize(image: TissueImage | null, imageFitScale: number): number {
  if (!image?.spotDiameterFullres || !image.spatialScale) return 6;
  const diameter = image.spotDiameterFullres * image.spatialScale * imageFitScale;
  return Number.isFinite(diameter) && diameter > 0
    ? Math.min(60, Math.max(1, Math.round(diameter * 10) / 10))
    : 6;
}

export function storedSpatialTransform(transform: Transform, image: TissueImage): Transform {
  const imageScale = image.spatialScale ?? 1;
  return {
    ...transform,
    tx: transform.tx / imageScale,
    ty: transform.ty / imageScale,
    scale: transform.scale / imageScale,
  };
}
export const number = (n: number) => n.toLocaleString("en-US");
export const title = (key: string) => ({X_umap:"UMAP",X_tsne:"t-SNE",X_pca:"PCA",cell_type:"细胞类型",celltype:"细胞类型",bulk_labels:"细胞类型",leiden:"Leiden",louvain:"Louvain",spatial:"空间坐标"})[key] || key.replace(/^X_/,"");
export const bytes = (n:number) => n ? n < 1024**3 ? `${(n/1024**2).toFixed(1)} MB` : `${(n/1024**3).toFixed(2)} GB` : "合成数据";

export function filePathLabel(path: string) {
  const prefix = "\\\\?\\";
  if (!path.startsWith(prefix)) return path;

  const suffix = path.slice(prefix.length);
  if (/^UNC\\/i.test(suffix)) return "\\\\" + suffix.slice(4);
  return /^[a-z]:\\/i.test(suffix) ? suffix : path;
}

export function decodeProjection(buffer: ArrayBuffer, key: string): Projection {
  if(buffer.byteLength<16) throw new Error("坐标数据包不完整");
  const view=new DataView(buffer);
  if(new TextDecoder().decode(new Uint8Array(buffer,0,4))!=="PPB1" || view.getUint32(4,true)!==1) throw new Error("不支持的坐标数据版本");
  const size=view.getUint32(8,true), n=view.getUint32(12,true), offset=16+Math.ceil(size/4)*4;
  if(offset+n*16!==buffer.byteLength) throw new Error("坐标数据长度校验失败");
  const meta=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,16,size))) as Pick<Projection,"categories"|"total"|"invalid"|"bounds">;
  return {...meta,key,x:new Float32Array(buffer,offset,n),y:new Float32Array(buffer,offset+n*4,n),codes:new Uint32Array(buffer,offset+n*8,n),rows:new Uint32Array(buffer,offset+n*12,n)};
}
export function boundsOf(x: Float32Array,y: Float32Array): Projection["bounds"] {
  let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
  for(let i=0;i<x.length;i++){x0=Math.min(x0,x[i]);y0=Math.min(y0,y[i]);x1=Math.max(x1,x[i]);y1=Math.max(y1,y[i]);}
  return x.length?[x0,y0,x1,y1]:[0,0,1,1];
}
export function matrix(t:Transform):number[][] {
  if(![t.tx,t.ty,t.scale,t.rotation].every(Number.isFinite)||t.scale<=0) throw new Error("变换参数无效");
  const a=t.scale*Math.cos(t.rotation*Math.PI/180),b=t.scale*Math.sin(t.rotation*Math.PI/180);
  const xDirection = t.flipX ? -1 : 1;
  return [[a*xDirection,-b,t.tx],[b*xDirection,a,t.ty],[0,0,1]];
}

/** Adjust a point-layer transform while keeping the image-space pivot stationary. */
export function transformAt(
  before: Transform,
  change: Partial<Pick<Transform, "scale" | "rotation" | "flipX">>,
  [x, y]: readonly [number, number],
): Transform {
  const after = { ...before, ...change };
  const [[a,b],[c,d]] = matrix(before);
  const [[e,f],[g,h]] = matrix(after);
  const det = a*d - b*c;
  const dx = x - before.tx, dy = y - before.ty;
  const u = (d*dx - b*dy) / det, v = (a*dy - c*dx) / det;
  return { ...after, tx: x - e*u - f*v, ty: y - g*u - h*v };
}

export function alignmentPivot(
  transform: Transform,
  image: TissueImage | null,
  bounds: Projection["bounds"] | undefined,
): [number, number] {
  if (!image) return [0, 0];
  // Embedded Visium coordinates address the full-resolution image.
  const [x0, y0, x1, y1] = bounds ?? [0, 0, image.width, image.height];
  const [x, y] = image.spatialScale
    ? [image.width / (2 * image.spatialScale), image.height / (2 * image.spatialScale)]
    : [(x0 + x1) / 2, (y0 + y1) / 2];
  const [[a,b,tx],[c,d,ty]] = matrix(transform);
  return [a*x + b*y + tx, c*x + d*y + ty];
}
/** Screen-space matrix for a draft transform, relative to already drawn points. */
export function previewMatrix(previous:Transform,next:Transform,sx:number,sy:number,ox:number,oy:number):string {
  if(!sx||!sy) return "none";
  const p=matrix(previous),q=matrix(next),det=p[0][0]*p[1][1]-p[0][1]*p[1][0];
  const a=(q[0][0]*p[1][1]-q[0][1]*p[1][0])/det,b=(q[1][0]*p[1][1]-q[1][1]*p[1][0])/det;
  const c=(-q[0][0]*p[0][1]+q[0][1]*p[0][0])/det,d=(-q[1][0]*p[0][1]+q[1][1]*p[0][0])/det;
  const tx=next.tx-a*previous.tx-c*previous.ty,ty=next.ty-b*previous.tx-d*previous.ty;
  return `matrix(${a},${b*sy/sx},${c*sx/sy},${d},${ox+sx*tx-a*ox-c*sx/sy*oy},${oy+sy*ty-b*sy/sx*ox-d*oy})`;
}
export function normalized(p:Projection,image:TissueImage|null,t:Transform){
  const n=p.x.length,x=new Float32Array(n),y=new Float32Array(n);
  let domainX:[number,number],domainY:[number,number],aspect:number;
  if(image){
    // Fit the image with room around it in image coordinates. Zoom can still use the entire plot.
    const paddingX = image.width * imageFitPadding, paddingY = image.height * imageFitPadding;
    const width = image.width + 2 * paddingX, height = image.height + 2 * paddingY;
    domainX = [-paddingX, image.width + paddingX];
    domainY = [image.height + paddingY, -paddingY];
    aspect = width / height;
    const m = matrix(t);
    for (let i = 0; i < n; i++) {
      const imageX = m[0][0] * p.x[i] + m[0][1] * p.y[i] + t.tx;
      const imageY = m[1][0] * p.x[i] + m[1][1] * p.y[i] + t.ty;
      x[i] = 2 * (imageX + paddingX) / width - 1;
      y[i] = 1 - 2 * (imageY + paddingY) / height;
    }
  }else{
    const [x0,y0,x1,y1]=p.bounds,dx=Math.max(1e-9,x1-x0),dy=Math.max(1e-9,y1-y0);
    domainX=[x0-dx*.07,x1+dx*.07];
    domainY=p.key==="spatial"?[y1+dy*.07,y0-dy*.07]:[y0-dy*.07,y1+dy*.07];
    aspect=dx/dy;
    for(let i=0;i<n;i++){x[i]=(p.x[i]-domainX[0])*2/(domainX[1]-domainX[0])-1;y[i]=(p.y[i]-domainY[0])*2/(domainY[1]-domainY[0])-1;}
  }
  return {x,y,domainX,domainY,aspect};
}
export function alignmentDocument(dataset:Dataset,image:TissueImage,t:Transform){
  return {format:"ppbrowser-spatial-alignment",version:1,source:{h5ad:dataset.name,obsm:"spatial",demo:!!dataset.demo},referenceImage:{name:image.name,width:image.width,height:image.height},coordinateSystem:{origin:"top-left",x:"right",y:"down",units:"image-pixels"},convention:"[x_image,y_image,1]^T = matrix * [x_spatial,y_spatial,1]^T",transform:t,matrix:matrix(t)};
}
