export const pbmcExample = {
  id: "pbmc68k", target: "explore", shortName: "PBMC68K",
  name: "PBMC68K · 人外周血",
  cells: 65_877, genes: 33_939, bytes: 123_707_283,
  paper: "Zheng et al. · Nature Communications, 2017",
  paperUrl: "https://www.nature.com/articles/ncomms14049",
  dataUrl: "https://scvelo.readthedocs.io/en/stable/scvelo.datasets.pbmc68k.html",
  licenseUrl: "https://www.10xgenomics.com/datasets/fresh-68-k-pbm-cs-donor-a-1-standard-1-1-0",
  description: "scVelo 公开处理版，保留全部质控后细胞、t-SNE 与细胞类型注释",
} as const;

export const visiumExample = {
  id: "visium", target: "align", shortName: "Visium",
  name: "Visium · 小鼠脑切片",
  cells: 2_688, genes: 18_078, bytes: 329_316_778,
  paper: "Palla et al. · Nature Methods, 2022",
  paperUrl: "https://www.nature.com/articles/s41592-021-01358-2",
  dataUrl: "https://squidpy.scverse.org/en/latest/notebooks/tutorials/tutorial_visium_hne.html",
  licenseUrl: "https://www.10xgenomics.com/datasets/mouse-brain-section-coronal-1-standard-1-1-0",
  description: "完整 H&E 切片，打开即叠加空间点位",
} as const;

export const publicExamples = [pbmcExample, visiumExample] as const;
export type PublicExample = (typeof publicExamples)[number];
export type ExampleId = PublicExample["id"];

export interface ExampleProgress {
  status: "downloading" | "verifying" | "ready";
  received: number;
  total: number;
}

export function exampleProgressLabel(progress: ExampleProgress | null) {
  if (!progress) return "正在准备示例…";
  if (progress.status === "verifying") return "正在校验文件…";
  if (progress.status === "ready") return "正在打开示例…";
  return `正在下载 ${Math.min(100, Math.floor(progress.received / progress.total * 100))}%`;
}
