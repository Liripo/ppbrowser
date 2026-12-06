import { Layers2 } from "lucide-react";
import { Button } from "./ui/button";

interface EmptyDatasetProps {
  onOpen: () => void;
  onExample: () => void;
  exampleLabel: string;
  description?: string;
  opening?: boolean;
  exampleBusy?: boolean;
}

export function EmptyDataset({
  onOpen, onExample, exampleLabel, description, opening = false, exampleBusy = false,
}: EmptyDatasetProps) {
  return (
    <div className="empty-panel">
      <Layers2 className="empty-icon" strokeWidth={1.3} />
      <h2>先打开一个数据集</h2>
      {description && <p>{description}</p>}
      <div className="flex gap-3">
        <Button disabled={opening} onClick={onOpen}>{opening && !exampleBusy ? "正在打开…" : "打开 h5ad 文件"}</Button>
        <Button disabled={opening} variant="outline" onClick={onExample}>{exampleLabel}</Button>
      </div>
    </div>
  );
}

export function Loading({ text }: { text: string }) {
  return <div className="empty-panel" role="status"><span className="loader" /><p>{text}</p></div>;
}
