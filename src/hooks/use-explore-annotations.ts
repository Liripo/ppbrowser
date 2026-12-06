import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { CloseRequestedEvent, Window as DesktopWindow } from "@tauri-apps/api/window";
import { useBlocker } from "react-router-dom";
import { annotationProjection, assignAnnotation, unassignedLabel, type AnnotationColumn, type AnnotationDraft } from "@/lib/annotations";
import { desktop, saveAnnotation } from "@/lib/api";
import type { Dataset } from "@/lib/data";
import type { Workspace } from "./use-workspace";

const noRows = new Uint32Array();
const noDrafts: ReadonlyMap<string, AnnotationDraft> = new Map();

interface ScopedDrafts {
  dataset: Dataset;
  columns: ReadonlyMap<string, AnnotationDraft>;
}

export function useExploreAnnotations(w: Workspace) {
  const [draftState, setDraftState] = useState<ScopedDrafts | null>(null);
  const [selection, setSelection] = useState<{ dataset: Dataset; rows: Uint32Array } | null>(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [hideDraftShortcut, setHideDraftShortcut] = useState(false);
  const [previewName, setPreviewName] = useState("");
  const [previewRevision, setPreviewRevision] = useState(0);
  const [pending, setPending] = useState<{ run: () => void } | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const writing = useRef(false);
  const closing = useRef(false);
  const dirty = useRef<ScopedDrafts | null>(null);
  const dataset = w.dataset;
  const drafts = draftState?.dataset === dataset ? draftState.columns : noDrafts;
  const hasDrafts = drafts.size > 0;
  const selected = selection?.dataset === dataset ? selection.rows : noRows;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty.current?.dataset === dataset
    && currentLocation.pathname !== nextLocation.pathname);
  const canSave = Boolean(desktop && dataset && !dataset.demo);
  const canReplace = canSave && !dataset?.managedExample;
  const previewDraft = drafts.get(previewName);
  const projected = useMemo(() => previewDraft && w.data ? annotationProjection(w.data, previewDraft) : null,
    [previewDraft, w.data]);
  const preview = previewDraft && projected ? {
    name: previewDraft.name, projection: projected, revision: previewRevision, dismiss: () => setPreviewName(""),
  } : undefined;

  function selectDraft(name: string) {
    setPreviewName(name);
    setPreviewRevision(revision => revision + 1);
  }

  function clearDraft() {
    dirty.current = null;
    setDraftState(null);
    setSelection(null);
    setCardOpen(false);
    setHideDraftShortcut(false);
    setPreviewName("");
  }

  function setSelected(rows: Uint32Array, reason?: "deselect") {
    setSelection(dataset && rows.length ? { dataset, rows } : null);
    if (reason === "deselect") {
      setCardOpen(false);
      setHideDraftShortcut(true);
    } else if (rows.length && dataset && !w.fileBusy && !writing.current) {
      setHideDraftShortcut(false);
      setCardOpen(true);
    }
  }

  function request(action: () => void) {
    if (writing.current || pending || blocker.state === "blocked") return;
    if (hasDrafts) setPending({ run: action });
    else action();
  }

  const open: Workspace["open"] = async (...args) => {
    if (writing.current) return false;
    if (!hasDrafts) return w.open(...args);
    request(() => { void w.open(...args); });
    return false;
  };

  const keyboard = useEffectEvent((event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
      event.preventDefault();
      void open();
    }
  });

  const beforeUnload = useEffectEvent((event: BeforeUnloadEvent) => {
    if (closing.current || !hasDrafts) return;
    event.preventDefault();
    event.returnValue = "";
  });

  useEffect(() => {
    if (!hasDrafts && blocker.state === "blocked") blocker.reset();
  }, [hasDrafts, blocker]);

  const windowClose = useEffectEvent((event: CloseRequestedEvent, host: DesktopWindow) => {
    if (!hasDrafts || closing.current) return;
    event.preventDefault();
    request(() => {
      closing.current = true;
      void host.destroy().catch(error => { closing.current = false; w.setError(String(error)); });
    });
  });

  useEffect(() => {
    window.addEventListener("keydown", keyboard);
    window.addEventListener("beforeunload", beforeUnload);
    let live = true;
    let unlisten: (() => void) | undefined;
    if (desktop) {
      void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
        if (!live) return;
        const host = getCurrentWindow();
        const release = await host.onCloseRequested(event => { if (live) windowClose(event, host); });
        if (live) unlisten = release;
        else release();
      }).catch(() => {});
    }
    return () => {
      live = false;
      unlisten?.();
      window.removeEventListener("keydown", keyboard);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, []);

  function stage(name: string, rawCategory: string, source?: AnnotationColumn): { error: string } | { category: string } {
    if (w.fileBusy || writing.current) return { error: "请等当前文件操作完成" };
    if (!dataset || !selected.length) return { error: "请先用 Lasso 或矩形选中细胞" };
    const replaceExisting = dataset.groupings.includes(name);
    const columns = dirty.current?.dataset === dataset ? dirty.current.columns : drafts;
    const draft = columns.get(name);
    if (!replaceExisting && (!name || name === "." || name === ".." || name.startsWith("_") || /[\x00-\x1f/\\]/.test(name) || name.length > 128)) {
      return { error: "分类列名须为 1–128 个字符，不能以下划线开头或含斜杠" };
    }
    if (dataset.numericGroupings?.includes(name)) return { error: "该名称已用于数值列，请输入其他列名" };
    if (replaceExisting && !draft && (source?.name !== name || !source.overwriteAllowed)) {
      return { error: "此列无法应用编辑，请选择其他分类列或新建一列" };
    }
    const base = draft ?? (replaceExisting ? source : null) ?? null;
    const category = base?.categories.includes(rawCategory) ? rawCategory : rawCategory.trim();
    if (!base?.categories.includes(category) && (!category || category === unassignedLabel || /[\x00-\x1f]/.test(category) || category.length > 128)) {
      return { error: "新类别名称须为 1–128 个字符，请为选区使用独立名称" };
    }
    if (base && base.categories.length >= 512 && !base.categories.includes(category)) return { error: "每个分类列最多包含 512 个类别" };
    try {
      const annotation = assignAnnotation(base, name, category, selected, dataset.cells);
      const next = { dataset, columns: new Map(columns).set(name, { ...annotation, replaceExisting }) };
      dirty.current = next;
      setDraftState(next);
      selectDraft(name);
      return { category };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  function cancelLeave() {
    if (writing.current) return;
    setPending(null);
    setSaveError("");
    if (blocker.state === "blocked") blocker.reset();
  }

  function finishLeave() {
    setPending(null);
    if (pending) {
      if (blocker.state === "blocked") blocker.reset();
      pending.run();
    } else if (blocker.state === "blocked") {
      blocker.proceed();
    }
  }

  async function save(mode: "copy" | "replace", andLeave = false) {
    if (!hasDrafts || !dataset || writing.current || w.fileBusy || !canSave || (mode === "replace" && !canReplace)) return;
    writing.current = true;
    setSaving(true);
    setSaveError("");
    w.setError("");
    try {
      const columns = [...drafts.values()];
      const path = await saveAnnotation(dataset, columns, mode);
      if (!path) return;
      clearDraft();
      setConfirmReplace(false);
      w.setNotice(mode === "replace" ? "已更新当前 h5ad 的分类" : "已另存含分类的 h5ad");
      if (andLeave) finishLeave();
      else await w.open(path, { target: "explore", initialProjection: w.key, initialGroup: previewName || columns[0]?.name });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (mode === "copy" && !andLeave) w.setError(message);
      else setSaveError(message);
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  return {
    drafts, selected, setSelected, preview, selectDraft, canSave, canReplace, saving, saveError, stage, save,
    cardOpen: cardOpen && Boolean(selected.length || hasDrafts), setCardOpen,
    showDraftShortcut: hasDrafts && !cardOpen && !hideDraftShortcut,
    canStage: Boolean(selected.length) && !saving && !w.fileBusy,
    open, close: () => request(w.close), leaving: Boolean(pending) || blocker.state === "blocked", cancelLeave,
    discardAndLeave: () => { clearDraft(); finishLeave(); }, confirmReplace, setConfirmReplace,
  };
}

export type ExploreAnnotations = ReturnType<typeof useExploreAnnotations>;
