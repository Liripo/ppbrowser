import manifest from "@/assets/visium-hero.json";
export const visiumHero = manifest;

export async function loadVisiumCloud(signal: AbortSignal) {
  const response = await fetch("/images/visium-hero.bin", { signal });
  if (!response.ok) throw new Error("无法读取 Visium 预览坐标");

  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== visiumHero.count * 4 * Float32Array.BYTES_PER_ELEMENT) {
    throw new Error("Visium 预览坐标大小不符");
  }

  const points = new Float32Array(bytes);
  for (let offset = 0; offset < points.length; offset += 4) {
    const cluster = points[offset + 3];
    if (!Number.isInteger(cluster) || cluster < 0 || cluster >= visiumHero.clusters.length) {
      throw new Error("Visium 预览分区编号无效");
    }
  }
  if (!points.every(Number.isFinite)) throw new Error("Visium 预览包含无效坐标");

  return { points, clusters: visiumHero.clusters };
}
