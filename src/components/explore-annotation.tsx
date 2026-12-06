import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { AlertDialog, DropdownMenu as Menu, Popover } from "radix-ui";
import { ChevronDown, Tag, X } from "lucide-react";
import { annotationColumn } from "@/lib/api";
import type { AnnotationColumn } from "@/lib/annotations";
import { number, type Dataset } from "@/lib/data";
import type { ExploreAnnotations } from "@/hooks/use-explore-annotations";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Input } from "./ui/input";
import "./explore-annotation.css";

const historyKey = "ppbrowser:annotation-name-history";
const historyLimit = 40;

interface AnnotationName { field: string; category: string }

function readHistory(): AnnotationName[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(historyKey) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter((entry: unknown): entry is AnnotationName => entry !== null && typeof entry === "object"
      && "field" in entry && typeof entry.field === "string" && entry.field.length > 0 && entry.field.length <= 128
      && "category" in entry && typeof entry.category === "string" && entry.category.length > 0 && entry.category.length <= 128
    ).slice(0, historyLimit);
  } catch {
    return [];
  }
}

function AnnotationNameInput({ id, value, placeholder, options, menuLabel, emptyMessage, required, onChange }: {
  id: string; value: string; placeholder: string; options: string[]; menuLabel: string;
  emptyMessage: string; required?: boolean; onChange: (value: string) => void;
}) {
  return (
    <div className="explore-annotation-name-field">
      <Input id={id} value={value} maxLength={128} aria-required={required} placeholder={placeholder}
        onChange={event => onChange(event.target.value)} />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" className="explore-annotation-name-trigger"
            aria-label={menuLabel} title={menuLabel}>
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent surface="plain" className="explore-annotation-name-menu" align="end" sideOffset={4} aria-label={menuLabel}>
          {!options.length && <Menu.Label className="explore-annotation-menu-empty">{emptyMessage}</Menu.Label>}
          {[...new Set(options)].map(choice => (
            <DropdownMenuItem key={choice} onSelect={() => onChange(choice)}>{choice || "空字符串"}</DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

type ColumnRead = { dataset: Dataset; name: string } & ({ data: AnnotationColumn } | { error: string });

export function ExploreAnnotationPanel({ editor, dataset }: {
  editor: ExploreAnnotations; dataset: Dataset | null;
}) {
  const fieldId = useId(), categoryId = useId();
  const [field, setField] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [columnRead, setColumnRead] = useState<ColumnRead | null>(null);
  const [history, setHistory] = useState(readHistory);
  const existing = dataset?.groupings ?? [];
  const column = existing.includes(field) ? field : field.trim();
  const draft = editor.drafts.get(column);
  const sourceKey = editor.cardOpen && existing.includes(column) && !draft ? column : "";
  const source = columnRead?.dataset === dataset && columnRead.name === sourceKey ? columnRead : null;
  const sourceData = source && "data" in source ? source.data : undefined;
  const reading = Boolean(sourceKey && !source);
  const sourceError = source && "error" in source ? source.error : "";
  const readOnly = sourceData?.overwriteAllowed === false;
  const categories = draft?.categories ?? sourceData?.categories ?? [];
  const draftNames = [...editor.drafts.keys()];
  const historyFields = [...new Set(history.map(item => item.field))].filter(name =>
    !existing.includes(name) && !editor.drafts.has(name) && !dataset?.numericGroupings?.includes(name));
  const historyCategories = [...new Set([
    ...history.filter(item => item.field === column).map(item => item.category),
    ...history.map(item => item.category),
  ])].filter(name => !categories.includes(name));
  const categoryToApply = editor.canStage && column && !reading && !sourceError && !readOnly ? category : null;

  useEffect(() => {
    if (!dataset || !sourceKey || sourceData) return;
    let alive = true;
    void annotationColumn(dataset, sourceKey).then(data => {
      if (alive) setColumnRead({ dataset, name: sourceKey, data });
    }).catch(error => {
      if (alive) setColumnRead({ dataset, name: sourceKey, error: error instanceof Error ? error.message : String(error) });
    });
    return () => { alive = false; };
  }, [dataset, sourceKey, sourceData]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (categoryToApply === null) return;
    const result = editor.stage(column, categoryToApply, sourceData);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    setError("");
    const recorded = { field: column, category: result.category };
    const next = [recorded, ...history.filter(item => item.field !== recorded.field || item.category !== recorded.category)].slice(0, historyLimit);
    setHistory(next);
    try { localStorage.setItem(historyKey, JSON.stringify(next)); } catch { /* History remains available for this session. */ }
    setCategory(null);
  }

  return (
    <Popover.Root open={editor.cardOpen} onOpenChange={editor.setCardOpen}>
      <Popover.Anchor asChild>
        <div className="explore-annotation-anchor">
          {editor.showDraftShortcut && (
            <Button variant="outline" size="sm" aria-label="打开未保存的分类草稿" onClick={() => editor.setCardOpen(true)}>
              <Tag aria-hidden="true" />未保存<span className="explore-annotation-draft-name">
                {draftNames.length === 1 ? draftNames[0] : `${number(draftNames.length)} 个分类列`}
              </span>
            </Button>
          )}
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content className="explore-annotation-card" align="start" sideOffset={2} collisionPadding={12}
          aria-label="分类标注" onCloseAutoFocus={event => event.preventDefault()}
          onEscapeKeyDown={event => {
            if (event.target instanceof HTMLInputElement && event.target.closest(".plot-toolbar")) {
              event.preventDefault();
            }
          }}
          onInteractOutside={event => {
            if (event.target instanceof Element && event.target.closest(".scatter-canvas, .plot-toolbar")) {
              event.preventDefault();
            }
          }}>
          <div className="explore-annotation-top">
            <h2>分类标注</h2>
            {editor.selected.length > 0 && (
              <span className="explore-annotation-selection-count" role="status">
                {number(editor.selected.length)} 个细胞已选
              </span>
            )}
            <Popover.Close asChild>
              <Button variant="ghost" size="icon-xs" aria-label="关闭分类面板"><X aria-hidden="true" /></Button>
            </Popover.Close>
          </div>
          {!editor.selected.length && <p className="explore-annotation-count">用套索或矩形选择细胞</p>}
          <form className="explore-annotation-form" onSubmit={submit}>
            <label htmlFor={fieldId}>obs 分类列</label>
            <AnnotationNameInput id={fieldId} value={field} required options={[
              ...existing.filter(name => !editor.drafts.has(name)), ...draftNames, ...historyFields,
            ]} menuLabel="选择分类列" emptyMessage="输入名称新建分类列" onChange={value => {
              setField(value);
              setCategory(null);
              setError("");
            }} placeholder="输入新列名或选择已有列名" />
            <label htmlFor={categoryId}>类别名称</label>
            <AnnotationNameInput id={categoryId} value={category ?? ""} options={[...categories, ...historyCategories]}
              menuLabel="选择类别" emptyMessage={reading ? "正在读取类别…" : "输入名称新建类别"}
              onChange={value => { setCategory(value); setError(""); }}
              placeholder="输入新类名或选择已有类别" />
            {reading && <p className="explore-annotation-count" role="status">正在读取分类列…</p>}
            {readOnly && <p className="explore-annotation-count">此列为只读，可选择其他列或输入新列名。</p>}
            {!!sourceError && <p className="explore-annotation-error" role="alert">{sourceError}</p>}
            {error && <p className="explore-annotation-error" role="alert">{error}</p>}
            <Button type="submit" size="sm" disabled={categoryToApply === null}>
              应用
            </Button>
          </form>
          {draftNames.length > 0 && (
            <div className="explore-annotation-save">
              <div className="explore-annotation-draft">
                <span>{draftNames.length === 1 && draft && !draft.replaceExisting
                  ? `${number(draft.categories.length)} 个类别待保存` : `${number(draftNames.length)} 个分类列待保存`}</span>
                {draft && editor.preview?.name !== column && <Button variant="ghost" size="xs" onClick={() => editor.selectDraft(column)}>查看草稿</Button>}
              </div>
              {!editor.canSave && <p className="explore-annotation-count">保存分类需要桌面版和本地 h5ad。</p>}
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function AnnotationDialog({ open, title, description, saving, error, cancel, leadingAction, children }: {
  open: boolean; title: string; description: string; saving: boolean; error: string; cancel: () => void;
  leadingAction?: ReactNode; children: ReactNode;
}) {
  return (
    <AlertDialog.Root open={open} onOpenChange={value => { if (!value && !saving) cancel(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="explore-annotation-overlay" />
        <AlertDialog.Content className="explore-annotation-dialog" onEscapeKeyDown={event => { if (saving) event.preventDefault(); }}>
          <AlertDialog.Title>{title}</AlertDialog.Title>
          <AlertDialog.Description>{description}</AlertDialog.Description>
          {error && <p className="explore-annotation-error" role="alert">{error}</p>}
          <div className="explore-annotation-buttons">
            {leadingAction}
            <div className="explore-annotation-dialog-actions">
              <AlertDialog.Cancel asChild>
                <Button variant={leadingAction ? "ghost" : "outline"} size={leadingAction ? "sm" : "default"} disabled={saving}>
                  继续编辑
                </Button>
              </AlertDialog.Cancel>
              {children}
            </div>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function ExploreAnnotationDialogs({ editor, fileName }: { editor: ExploreAnnotations; fileName?: string }) {
  return (
    <>
      <AnnotationDialog open={editor.leaving} title="分类尚未保存" description="离开前可以另存分类，或放弃这次编辑。"
        saving={editor.saving} error={editor.saveError} cancel={editor.cancelLeave}
        leadingAction={<Button variant="ghost" size="sm" className="explore-annotation-dialog-discard"
          disabled={editor.saving} onClick={editor.discardAndLeave}>放弃并离开</Button>}>
        {editor.canSave && <Button size="sm" disabled={editor.saving} onClick={() => void editor.save("copy", true)}>另存并离开</Button>}
      </AnnotationDialog>
      <AnnotationDialog open={editor.confirmReplace && !editor.leaving} title="更新当前 h5ad？"
        description={`将 ${number(editor.drafts.size)} 个 obs 分类列的草稿保存到 ${fileName ?? "当前文件"}。`}
        saving={editor.saving} error={editor.saveError} cancel={() => editor.setConfirmReplace(false)}>
        <Button disabled={editor.saving} onClick={() => void editor.save("replace")}>确认更新</Button>
      </AnnotationDialog>
    </>
  );
}
