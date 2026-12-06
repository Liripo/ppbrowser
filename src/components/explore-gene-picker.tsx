import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Popover } from "radix-ui";
import { Input } from "./ui/input";
import { number } from "@/lib/data";
import "./explore-gene-picker.css";

const rowHeight = 32;
const viewportRows = 8;
const overscan = 3;

export function ExploreGenePicker({ genes, members, onSelect }: {
  genes: string[];
  members?: readonly string[];
  onSelect: (gene: string) => void;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const anchor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const [scrollTop, setScrollTop] = useState(0);
  const indexed = useMemo(() => genes.map(gene => gene.toLowerCase()), [genes]);
  const included = useMemo(() => new Set(members), [members]);
  const trimmed = query.trim();
  const search = trimmed.toLowerCase();
  const matches = useMemo(() => {
    if (!search) return genes;
    const exact = genes.indexOf(trimmed);
    const preferred = exact >= 0 ? exact : indexed.indexOf(search);
    const filtered = genes.filter((_, index) => index !== preferred && indexed[index].includes(search));
    if (preferred >= 0) filtered.unshift(genes[preferred]);
    return filtered;
  }, [genes, indexed, search, trimmed]);

  const active = activeIndex >= 0 && activeIndex < matches.length ? activeIndex : -1;
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(matches.length, first + viewportRows + 2 * overscan + 1);
  const renderedRows = Array.from({ length: Math.max(0, last - first) }, (_, index) => first + index);
  if (active >= 0 && active < first) renderedRows.unshift(active);
  if (active >= last) renderedRows.push(active);

  useLayoutEffect(() => {
    const viewport = list.current;
    if (!open || !viewport || active < 0) return;
    const top = active * rowHeight;
    if (top < viewport.scrollTop) viewport.scrollTop = top;
    if (top + rowHeight > viewport.scrollTop + viewport.clientHeight) {
      viewport.scrollTop = top + rowHeight - viewport.clientHeight;
    }
    setScrollTop(viewport.scrollTop);
  }, [active, open]);

  function show(index = -1) {
    if (!genes.length) return;
    setQuery("");
    setScrollTop(0);
    setActiveIndex(index);
    setOpen(true);
  }

  function choose(gene: string) {
    setOpen(false);
    setQuery("");
    onSelect(gene);
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const down = event.key === "ArrowDown";
      if (!open) {
        show(down ? 0 : genes.length - 1);
        return;
      }
      const next = active < 0 ? (down ? 0 : matches.length - 1) : active + (down ? 1 : -1);
      setActiveIndex(Math.max(0, Math.min(matches.length - 1, next)));
    } else if (open && event.key === "Enter") {
      event.preventDefault();
      const gene = matches[Math.max(0, active)];
      if (gene !== undefined) choose(gene);
    } else if (open && event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
    } else if (open && event.key === "Tab") {
      setOpen(false);
    }
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <div className="ppbrowser-gene-picker" ref={anchor}>
          <Search className="ppbrowser-gene-picker-search" aria-hidden="true" />
          <Input
            ref={input}
            role="combobox"
            aria-label="搜索基因"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={open && active >= 0 ? `${id}-gene-${active}` : undefined}
            autoComplete="off"
            spellCheck={false}
            disabled={!genes.length}
            placeholder={genes.length ? "搜索并添加基因" : "无可用基因"}
            value={open ? query : ""}
            onClick={() => { if (!open) show(); }}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setActiveIndex(0);
              setScrollTop(0);
              if (list.current) list.current.scrollTop = 0;
              setOpen(true);
            }}
            onKeyDown={handleKey}
          />
          <button
            type="button"
            className="ppbrowser-gene-picker-toggle"
            tabIndex={-1}
            aria-label={open ? "收起基因列表" : "展开基因列表"}
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            disabled={!genes.length}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              input.current?.focus();
              if (open) setOpen(false);
              else show();
            }}
          ><ChevronDown aria-hidden="true" /></button>
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          role="presentation"
          align="start"
          sideOffset={5}
          collisionPadding={12}
          className="ppbrowser-gene-popup"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (event.target instanceof Node && anchor.current?.contains(event.target)) event.preventDefault();
          }}
        >
          <div
            ref={list}
            className="ppbrowser-gene-options"
            id={listId}
            role="listbox"
            aria-label="基因列表"
            style={{ maxHeight: `min(${viewportRows * rowHeight}px, calc(var(--radix-popover-content-available-height, 320px) - 36px))` }}
            onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
          >
            <div role="presentation" className="ppbrowser-gene-options-space" style={{ height: matches.length * rowHeight }}>
              {renderedRows.map(index => (
                <div
                  role="option"
                  className="ppbrowser-gene-option"
                  key={index}
                  id={`${id}-gene-${index}`}
                  aria-selected={index === active}
                  aria-description={included.has(matches[index]) ? "已在基因集中" : undefined}
                  aria-posinset={index + 1}
                  aria-setsize={matches.length}
                  data-active={index === active ? "true" : undefined}
                  style={{ top: index * rowHeight, height: rowHeight }}
                  title={matches[index]}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(matches[index])}
                >
                  <span>{matches[index]}</span>
                  {included.has(matches[index]) && <Check aria-hidden="true" />}
                </div>
              ))}
            </div>
          </div>
          <div role="status" className="ppbrowser-gene-results">
            {matches.length ? `${number(matches.length)} 个${search ? "匹配" : "基因"}` : "没有匹配的基因"}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
