import { useId, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ListPlus, Pencil, Upload, X } from "lucide-react";
import { Popover } from "radix-ui";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { number } from "@/lib/data";
import "./explore-gene-sets.css";

export interface ExploreGeneSet {
  id: string;
  name: string;
  genes: string[];
}

export type ExploreGeneSetInput = Pick<ExploreGeneSet, "name" | "genes">;

const geneHeaders = new Set(["gene", "genes", "symbol", "gene_name", "gene_symbol", "gene_id", "feature", "基因"]);
const isGeneHeader = (field: string) => geneHeaders.has(field.toLowerCase().replace(/[\s-]+/g, "_"));

function splitUnquoted(text: string, delimiter: string): string[] {
  const fields: string[] = [];
  let start = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '"') quoted = !quoted;
    if (text[index] !== delimiter || quoted) continue;
    fields.push(text.slice(start, index));
    start = index + 1;
  }
  fields.push(text.slice(start));
  return fields;
}

function geneTokens(text: string): string[] {
  const rows = splitUnquoted(text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"), "\n")
    .filter(line => line.trim());
  if (!rows.length) return [];
  const unquote = (field: string) => field.trim().replace(/^"|"$/g, "").replace(/""/g, '"');
  const first = rows[0].replace(/"(?:[^"]|"")*"/g, "");
  const delimiter = [",", "\t", ";"].find(mark => first.includes(mark));
  if (!delimiter) {
    const lines = isGeneHeader(unquote(rows[0])) ? rows.slice(1) : rows;
    return lines.flatMap(line => (line.match(/"(?:[^"]|"")*"|[^\s,;]+/g) ?? []).map(unquote)).filter(Boolean);
  }

  const fields = (line: string) => splitUnquoted(line, delimiter).map(unquote);
  const header = fields(rows[0]).findIndex(isGeneHeader);
  return (header >= 0 ? rows.slice(1).map(row => fields(row)[header] ?? "") : rows.flatMap(fields)).filter(Boolean);
}

const membersPerPage = 32;

function GeneSetNameEditor({ set, sets, onFinish }: {
  set: ExploreGeneSet;
  sets: ExploreGeneSet[];
  onFinish: (name: string | null, restoreFocus: boolean) => void;
}) {
  const errorId = useId();
  const [name, setName] = useState(set.name);
  const keyboardExit = useRef<"commit" | "cancel" | null>(null);
  const trimmed = name.trim();
  const nameError = !trimmed ? "请输入基因集名称"
    : sets.some(item => item.id !== set.id && item.name === trimmed) ? "已有同名基因集" : "";

  return (
    <div className="ppbrowser-set-rename">
      <Input
        aria-label="基因集名称"
        aria-invalid={!!nameError}
        aria-describedby={nameError ? errorId : undefined}
        maxLength={80}
        autoFocus
        value={name}
        onFocus={event => event.currentTarget.select()}
        onChange={event => setName(event.currentTarget.value)}
        onBlur={() => onFinish(keyboardExit.current === "cancel" || nameError ? null : trimmed, keyboardExit.current !== null)}
        onKeyDown={event => {
          if (event.key === "Escape") event.stopPropagation();
          if (event.nativeEvent.isComposing || event.key !== "Enter") return;
          event.preventDefault();
          if (nameError) return;
          keyboardExit.current = "commit";
          event.currentTarget.blur();
        }}
        onKeyUp={event => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          if (event.nativeEvent.isComposing) return;
          keyboardExit.current = "cancel";
          event.currentTarget.blur();
        }}
      />
      {nameError && <p id={errorId} className="ppbrowser-set-error" role="alert">{nameError}</p>}
    </div>
  );
}

function GeneSetMembers({ set, onRemoveGene }: {
  set: ExploreGeneSet;
  onRemoveGene: (id: string, gene: string) => void;
}) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(set.genes.length / membersPerPage));
  const current = Math.min(page, pages - 1);
  const first = current * membersPerPage;
  const members = set.genes.slice(first, first + membersPerPage);

  if (!members.length) return <p className="ppbrowser-set-member-empty">暂无成员</p>;

  return (
    <div className="ppbrowser-set-current">
      <ul className="ppbrowser-set-members" role="list" aria-label="基因集成员">
        {members.map(gene => (
          <li key={gene}>
            <span title={gene}>{gene}</span>
            <Button type="button" size="icon-xs" variant="ghost" aria-label={`移除 ${gene}`} onClick={() => onRemoveGene(set.id, gene)}>
              <X aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
      {pages > 1 && <div className="ppbrowser-set-pages">
        <span>{number(first + 1)}–{number(first + members.length)} / {number(set.genes.length)}</span>
        <Button type="button" size="icon-xs" variant="ghost" disabled={!current} aria-label="上一页基因成员"
          onClick={() => setPage(current - 1)}><ChevronLeft aria-hidden="true" /></Button>
        <Button type="button" size="icon-xs" variant="ghost" disabled={current === pages - 1} aria-label="下一页基因成员"
          onClick={() => setPage(current + 1)}><ChevronRight aria-hidden="true" /></Button>
      </div>}
    </div>
  );
}

export function ExploreGeneSets({ allGenes, sets, active, onSelect, onAdd, onRename, onRemoveGene }: {
  allGenes: string[];
  sets: ExploreGeneSet[];
  active: ExploreGeneSet | null;
  onSelect: (id: string) => void;
  onAdd: (set: ExploreGeneSetInput) => void;
  onRename: (id: string, name: string) => void;
  onRemoveGene: (id: string, gene: string) => void;
}) {
  const headingId = useId();
  const nameId = useId();
  const contentId = useId();
  const methodId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const fileSequence = useRef(0);
  const focusSetPicker = useRef(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [error, setError] = useState("");
  const indexed = useMemo(() => {
    const exact = new Set(allGenes);
    const folded = new Map<string, string | null>();
    for (const gene of allGenes) {
      const key = gene.toLowerCase();
      folded.set(key, folded.has(key) ? null : gene);
    }
    return { exact, folded };
  }, [allGenes]);
  const parsed = useMemo(() => {
    const genes = new Set<string>();
    const missing = new Set<string>();
    for (const token of geneTokens(content)) {
      const resolved = indexed.exact.has(token) ? token : indexed.folded.get(token.toLowerCase());
      if (resolved) genes.add(resolved);
      else missing.add(token);
    }
    return { genes: [...genes], missing: missing.size };
  }, [content, indexed]);
  const trimmedName = name.trim();
  const duplicate = sets.some(set => set.name === trimmedName);
  const renamingSet = active?.id === renamingId ? active : null;

  function finishRename(nextName: string | null, restoreFocus: boolean) {
    if (renamingSet && nextName !== null && nextName !== renamingSet.name) onRename(renamingSet.id, nextName);
    focusSetPicker.current = restoreFocus;
    setRenamingId(null);
  }

  function changeOpen(next: boolean) {
    setOpen(next);
    if (next) return;
    fileSequence.current++;
    setReading(false);
    setName("");
    setContent("");
    setError("");
  }

  async function readFile(file?: File) {
    if (!file) return;
    const ticket = ++fileSequence.current;
    setReading(true);
    setError("");
    try {
      const text = await file.text();
      if (ticket !== fileSequence.current) return;
      setContent(text);
      setName(previous => previous || file.name.replace(/\.[^.]+$/, "").slice(0, 80));
    } catch {
      if (ticket === fileSequence.current) setError("无法读取该文件");
    } finally {
      if (ticket === fileSequence.current) setReading(false);
    }
  }

  return (
    <section className="ppbrowser-set-panel" aria-labelledby={headingId}>
      <div className="ppbrowser-set-heading">
        <h3 id={headingId}>基因集</h3>
        {active && !renamingSet && (
          <Button type="button" size="icon-xs" variant="ghost" aria-label="重命名基因集" title="重命名基因集"
            onClick={() => setRenamingId(active.id)}>
            <Pencil aria-hidden="true" />
          </Button>
        )}
      </div>
      <div className="ppbrowser-set-toolbar">
        {renamingSet ? <GeneSetNameEditor key={renamingSet.id} set={renamingSet} sets={sets} onFinish={finishRename} /> : (
          <Select disabled={!sets.length} value={active?.id ?? ""} onValueChange={onSelect}>
            <SelectTrigger aria-label="选择基因集" className="ppbrowser-set-select" ref={element => {
              if (element && focusSetPicker.current) {
                focusSetPicker.current = false;
                element.focus({ preventScroll: true });
              }
            }}>
              <SelectValue placeholder={sets.length ? "选择基因集" : "暂无基因集"}>{active?.name}</SelectValue>
            </SelectTrigger>
            <SelectContent position="popper" align="start">
              {sets.map(set => <SelectItem key={set.id} value={set.id}>{set.name} · {number(set.genes.length)} 基因</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Popover.Root open={open} onOpenChange={changeOpen}>
          <Popover.Trigger asChild>
            <Button type="button" size="sm" variant="outline" className="ppbrowser-set-new" aria-label="新建基因集">
              <ListPlus aria-hidden="true" /><span>新建</span>
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="start" side="right" sideOffset={10} collisionPadding={12}
              aria-labelledby={`${nameId}-heading`} className="ppbrowser-set-editor"
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                document.getElementById(nameId)?.focus({ preventScroll: true });
              }}>
              <header className="ppbrowser-set-editor-header">
                <h3 id={`${nameId}-heading`}>新建基因集</h3>
                <Popover.Close asChild>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label="关闭新建基因集"><X aria-hidden="true" /></Button>
                </Popover.Close>
              </header>
              <form onSubmit={(event) => {
                event.preventDefault();
                if (!trimmedName || duplicate || !parsed.genes.length || reading) return;
                onAdd({ name: trimmedName, genes: parsed.genes });
                changeOpen(false);
              }}>
                <div className="ppbrowser-set-editor-body">
                  <div className="ppbrowser-set-name">
                    <label htmlFor={nameId}>名称</label>
                    <Input id={nameId} placeholder="如 T 细胞标记" value={name} maxLength={80} required
                      aria-invalid={duplicate} onChange={event => setName(event.target.value)} />
                  </div>
                  {duplicate && <p className="ppbrowser-set-error" role="alert">已有同名基因集</p>}
                  <div className="ppbrowser-set-content-heading">
                    <label htmlFor={contentId}>基因列表</label>
                    <p role="status">{content.trim()
                      ? `${number(parsed.genes.length)} 个匹配${parsed.missing ? ` · ${number(parsed.missing)} 个未匹配` : ""}`
                      : ""}</p>
                  </div>
                  <textarea id={contentId} value={content} onChange={event => setContent(event.target.value)} required
                    spellCheck={false} placeholder="粘贴基因名，每行一个或用逗号分隔" />
                  <div className="ppbrowser-set-import">
                    <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" ref={fileInput} hidden
                      onChange={event => {
                        void readFile(event.currentTarget.files?.[0]);
                        event.currentTarget.value = "";
                      }} />
                    <Button type="button" size="sm" variant="outline" disabled={reading} onClick={() => fileInput.current?.click()}>
                      <Upload aria-hidden="true" />{reading ? "正在读取…" : "导入 CSV / TXT"}
                    </Button>
                    {error && <p className="ppbrowser-set-error" role="alert">{error}</p>}
                  </div>
                </div>
                <footer className="ppbrowser-set-editor-actions">
                  <Popover.Close asChild><Button type="button" variant="ghost" size="sm">取消</Button></Popover.Close>
                  <Button type="submit" size="sm" disabled={!trimmedName || duplicate || !parsed.genes.length || reading}>创建并着色</Button>
                </footer>
              </form>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
      {active && <GeneSetMembers key={active.id} set={active} onRemoveGene={onRemoveGene} />}
      {!!sets.length && <div className="ppbrowser-set-method">
        <label htmlFor={methodId}>汇总方法</label>
        <Select value="mean">
          <SelectTrigger id={methodId} aria-label="基因集汇总方法" className="ppbrowser-set-select" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end"><SelectItem value="mean">Mean</SelectItem></SelectContent>
        </Select>
      </div>}
    </section>
  );
}
