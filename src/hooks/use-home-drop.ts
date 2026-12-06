import { useEffect, useEffectEvent, useState } from "react";
import type { DragDropEvent } from "@tauri-apps/api/webview";
import { desktop } from "@/lib/api";
import type { Workspace } from "./use-workspace";

function dropError(paths: string[]) {
  if (paths.length !== 1) return "请一次拖入一个 h5ad 文件";
  if (!/\.h5ad$/i.test(paths[0])) return "请拖入扩展名为 .h5ad 的文件";
  return null;
}

export function useHomeDrop(w: Workspace) {
  const [offer, setOffer] = useState<{ error: string | null } | null>(null);

  const onDragDrop = useEffectEvent((event: DragDropEvent) => {
    if (event.type === "enter") {
      if (!w.fileBusy) setOffer({ error: dropError(event.paths) });
    } else if (event.type === "leave" || event.type === "drop") {
      setOffer(null);
      if (event.type !== "drop" || w.fileBusy) return;
      const error = dropError(event.paths);
      if (error) w.setError(error);
      else void w.open(event.paths[0], { target: "explore" });
    }
  });

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/webview").then(async ({ getCurrentWebview }) => {
      if (!active) return;
      const release = await getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (active) onDragDrop(payload);
      });
      if (active) unlisten = release;
      else release();
    }).catch(() => {
      if (active) setOffer(null);
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  return offer;
}
