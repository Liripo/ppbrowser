import { Check, Copy, FileJson2, FolderOpen, HardDrive, Layers2, MapPin, Table2 } from "lucide-react";
import { Button } from "./ui/button";
import { bytes, filePathLabel, number } from "@/lib/data";
import type { Workspace } from "@/hooks/use-workspace";

export function Overview({ w, onExplore }: { w: Workspace; onExplore?: () => void }) {
  const dataset = w.dataset;
  const fields = [
    {
      icon: Layers2, path: "obsm / X_umap, X_tsne", label: "降维坐标",
      result: dataset ? dataset.projections.join(", ") || "未检测到" : "二维数值矩阵",
      available: !!dataset?.projections.length,
    },
    {
      icon: Table2, path: "obs / cell_type, leiden…", label: "分群标签",
      result: dataset ? dataset.groupings.join(", ") || "使用全部细胞" : "分类列或字符串列",
      available: !!dataset?.groupings.length,
    },
    {
      icon: MapPin, path: "obsm / spatial", label: "空间坐标",
      result: dataset ? (dataset.hasSpatial ? "可用" : "未检测到") : "每个细胞两列坐标",
      available: !!dataset?.hasSpatial,
    },
    {
      icon: HardDrive, path: "X + var / _index", label: "基因表达",
      result: dataset ? `${number(dataset.genes)} 个基因` : "dense、CSR 或 CSC 矩阵",
      available: !!dataset?.genes,
    },
  ];

  return (
    <div className="overview-page">
      <h1>{dataset ? "数据集概览" : "h5ad 格式"}</h1>
      <p className="overview-intro">ppBrowser 以只读方式读取 AnnData 文件。</p>
      {dataset && (
        <section className="dataset-detail" aria-label="当前数据集">
          <div className="dataset-file">
            <FileJson2 aria-hidden="true" />
            <div>
              <h2>{dataset.name}</h2>
              <span>{dataset.demo ? "合成演示数据" : `${bytes(dataset.bytes)} · 本地文件`}</span>
            </div>
            {!dataset.demo && (
              <Button
                variant="ghost" size="icon" aria-label="复制文件路径"
                onClick={() => void w.copyFilePath()}
              ><Copy /></Button>
            )}
          </div>
          {!dataset.demo && <code className="file-path">{filePathLabel(dataset.path)}</code>}
          <div className="dataset-stats">
            <div><strong>{number(dataset.cells)}</strong><span>细胞</span></div>
            <div><strong>{number(dataset.genes)}</strong><span>基因</span></div>
            <div><strong>{dataset.projections.length}</strong><span>降维结果</span></div>
            <div><strong>{dataset.groupings.length}</strong><span>分群列</span></div>
          </div>
        </section>
      )}
      <section className="schema-section">
        <h2>数据结构</h2>
        <div className="schema-table">
          <div><span>字段与位置</span><span>{dataset ? "检测结果" : "支持的格式"}</span></div>
          {fields.map(field => (
            <div key={field.path}>
              <div className="schema-field">
                <strong>{field.label}</strong>
                <span><field.icon size={14} aria-hidden="true" /><code>{field.path}</code></span>
              </div>
              <span className={field.available ? "schema-ok" : undefined}>
                {field.available && <Check size={14} aria-hidden="true" />}
                {field.result}
              </span>
            </div>
          ))}
        </div>
      </section>
      <div className="overview-actions">
        <Button onClick={() => void w.open()} disabled={w.fileBusy}><FolderOpen />打开 h5ad 文件</Button>
        {dataset && onExplore && <Button variant="outline" onClick={onExplore}>返回图表</Button>}
      </div>
    </div>
  );
}
