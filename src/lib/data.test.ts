import { describe,it,expect } from "vitest";
import { alignmentPivot, decodeProjection, filePathLabel, identity, initialImageAlignment, matrix, normalized, previewMatrix, alignmentDocument, spatialMarkerSize, storedSpatialTransform, transformAt } from "./data";
import { demoDataset,demoProjection } from "./demo";
import { colorExtent, colorRamp } from "./alignment-colors";

describe("file path labels", () => {
  it("uses conventional Windows syntax for drive and network paths", () => {
    expect(filePathLabel(String.raw`\\?\C:\data\sample.h5ad`)).toBe(String.raw`C:\data\sample.h5ad`);
    expect(filePathLabel(String.raw`\\?\UNC\host\data\sample.h5ad`)).toBe(String.raw`\\host\data\sample.h5ad`);
  });

  it("preserves other path formats", () => {
    const volume = String.raw`\\?\Volume{sample}\sample.h5ad`;
    expect(filePathLabel(volume)).toBe(volume);
    expect(filePathLabel("/Users/example/sample.h5ad")).toBe("/Users/example/sample.h5ad");
  });
});

describe("alignment geometry",()=>{
  it("exports the same clockwise pixel matrix used by normalized rendering",()=>{
    const t={tx:10,ty:20,scale:2,rotation:90},m=matrix(t);
    const p=demoProjection(1,"spatial");p.x[0]=3;p.y[0]=4;
    const img={url:"blob:test",name:"tissue.png",width:100,height:100,previewWidth:100,previewHeight:100};
    const out=normalized(p,img,t);
    expect(m[0][0]*3+m[0][1]*4+m[0][2]).toBeCloseTo(2);
    expect(out.domainX).toEqual([-8, 108]);
    expect(out.domainY).toEqual([108, -8]);
    expect(out.x[0]).toBeCloseTo(2 * (2 + 8) / 116 - 1);
    expect(out.y[0]).toBeCloseTo(1 - 2 * (26 + 8) / 116);
    expect(alignmentDocument(demoDataset(),img,t).matrix).toEqual(m);
  });
  it("previews a relative transform in screen coordinates without changing the image",()=>{
    const previous={tx:5,ty:7,scale:2,rotation:30},next={tx:14,ty:-6,scale:3,rotation:75};
    const css=previewMatrix(previous,next,2,3,100,200);
    const [a,b,c,d,tx,ty]=css.slice(7,-1).split(",").map(Number);
    const p=matrix(previous),q=matrix(next),x=8,y=9;
    const sx=(p[0][0]*x+p[0][1]*y+p[0][2])*2+100,sy=(p[1][0]*x+p[1][1]*y+p[1][2])*3+200;
    expect(a*sx+c*sy+tx).toBeCloseTo((q[0][0]*x+q[0][1]*y+q[0][2])*2+100);
    expect(b*sx+d*sy+ty).toBeCloseTo((q[1][0]*x+q[1][1]*y+q[1][2])*3+200);
  });
  it("rejects invalid transforms",()=>{
    expect(()=>matrix({...identity(),scale:0})).toThrow();
  });
  it("keeps image-oriented spatial coordinates when opened in Explore", () => {
    const p = demoProjection(2, "spatial");
    p.x.set([5, 10]); p.y.set([20, 80]); p.bounds = [5, 20, 10, 80];
    const out = normalized(p, null, identity());
    expect(out.domainY[0]).toBeGreaterThan(out.domainY[1]);
    expect(out.y[0]).toBeGreaterThan(out.y[1]);
  });
  it("keeps embedded Visium coordinates in full-resolution units when saving", () => {
    const image = {url:"blob:test",name:"H&E",width:600,height:600,previewWidth:600,previewHeight:600,spatialScale:.17};
    expect(storedSpatialTransform(initialImageAlignment(image), image)).toEqual(identity());
    const saved = storedSpatialTransform({tx:17,ty:-8.5,scale:.34,rotation:30}, image);
    expect(saved.tx).toBeCloseTo(100);
    expect(saved.ty).toBeCloseTo(-50);
    expect(saved.scale).toBe(2);
    expect(saved.rotation).toBe(30);
  });
  it("projects the measured Visium diameter at the fitted image scale", () => {
    const image = {url:"blob:test",name:"H&E",width:2_000,height:1_800,previewWidth:2_000,previewHeight:1_800,spatialScale:.17,spotDiameterFullres:84};
    expect(spatialMarkerSize(image, .5)).toBe(7.1);
    expect(spatialMarkerSize(image, 1)).toBe(14.3);
    expect(spatialMarkerSize({ ...image, spotDiameterFullres: undefined }, .5)).toBe(6);
  });
  it("flips and rotates around the chosen image point, without moving the pivot", () => {
    const before = { tx: 10, ty: 20, scale: 2, rotation: 0 };
    const pivot = [100, 160] as const;
    const changed = transformAt(before, { flipX: true, rotation: 90 }, pivot);
    const m = matrix(changed);
    expect(m[0][0] * 45 + m[0][1] * 70 + m[0][2]).toBeCloseTo(100);
    expect(m[1][0] * 45 + m[1][1] * 70 + m[1][2]).toBeCloseTo(160);
    expect(m[0][0] * m[1][1] - m[0][1] * m[1][0]).toBeCloseTo(-4);
    const restored = transformAt(changed, { flipX: false, rotation: 0 }, pivot);
    expect(restored.tx).toBeCloseTo(before.tx);
    expect(restored.ty).toBeCloseTo(before.ty);
  });
  it("carries the embedded image pivot with the translated point layer", () => {
    const image = {url:"blob:test",name:"H&E",width:600,height:400,previewWidth:600,previewHeight:400,spatialScale:.25};
    const before = { ...initialImageAlignment(image), tx: 15, ty: 20 };
    const pivot = alignmentPivot(before, image, undefined);
    expect(pivot).toEqual([315, 220]);
    const flipped = transformAt(before, { flipX: true }, pivot);
    expect(alignmentPivot(flipped, image, undefined)).toEqual(pivot);
  });
});
describe("binary transport",()=>{
  it("rejects truncation and unsupported versions before creating typed arrays",()=>{
    expect(()=>decodeProjection(new ArrayBuffer(2),"X_umap")).toThrow();
    const b=new ArrayBuffer(16);new Uint8Array(b).set(new TextEncoder().encode("PPB1"));
    expect(()=>decodeProjection(b,"X_umap")).toThrow();
  });
});

describe("alignment colors", () => {
  it("uses a numeric range only when finite values vary", () => {
    expect(colorExtent(new Float32Array([NaN, -2, 3, Infinity]))).toEqual([-2, 3]);
    expect(colorExtent(new Float32Array([NaN, 5, 5]))).toBeNull();
  });

  it("keeps colors constant outside the edited gradient range", () => {
    const colors = colorRamp(["#000000", "#ffffff"], [25, 75]);
    expect(colors).toHaveLength(128);
    expect(colors[25]).toBe("#000000");
    expect(colors[64]).toBe("#828282");
    expect(colors[102]).toBe("#ffffff");
  });
});
