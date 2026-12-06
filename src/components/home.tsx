import { useEffect, useRef, useState, type MouseEvent } from "react";
import { NavLink } from "react-router-dom";
import {
  ArrowRight, ArrowUpRight, Download, File, FileInput, FolderOpen,
  Layers2, Loader2, RefreshCw, ScatterChart,
} from "lucide-react";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { desktop } from "@/lib/api";
import { filePathLabel, number } from "@/lib/data";
import { exampleProgressLabel, publicExamples, type PublicExample } from "@/lib/example";
import { routePaths } from "@/lib/routes";
import { useHomeDrop } from "@/hooks/use-home-drop";
import type { Recent, Workspace } from "@/hooks/use-workspace";
import { HomePreview } from "./home-preview";
import { ThemeToggle } from "./theme-toggle";
import "./home.css";

const relativeTime = new Intl.RelativeTimeFormat("zh-CN");
const dateLabel = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" });
const timestampLabel = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
const downloadSize = new Intl.NumberFormat("zh-CN", { style: "unit", unit: "megabyte", maximumFractionDigits: 1 });

function openedLabel(date: Date, now: number) {
  const minutes = (date.getTime() - now) / 60_000;
  if (Math.abs(minutes) < 1) return "刚刚";
  if (Math.abs(minutes) < 60) return relativeTime.format(Math.trunc(minutes), "minute");
  if (Math.abs(minutes) < 1_440) return relativeTime.format(Math.trunc(minutes / 60), "hour");
  if (Math.abs(minutes) < 10_080) return relativeTime.format(Math.trunc(minutes / 1_440), "day");
  return dateLabel.format(date);
}

function RecentFileButton({ file, w }: { file: Recent; w: Workspace }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const hoverMenu = useRef(false);
  const closeTimer = useRef<number | undefined>(undefined);
  const menuContent = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const canChooseWorkspace = file.hasSpatial === true;

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  function changeMenu(open: boolean) {
    window.clearTimeout(closeTimer.current);
    if (open) hoverMenu.current = false;
    setMenuOpen(open);
  }

  function leaveMenu() {
    if (!hoverMenu.current) return;
    window.clearTimeout(closeTimer.current);
    // Allow the pointer to cross the gap between the trigger and the menu.
    closeTimer.current = window.setTimeout(() => setMenuOpen(false), 150);
  }

  function focusMenu() {
    changeMenu(true);
    menuContent.current?.focus({ preventScroll: true });
  }

  async function openFile() {
    if (desktop && file.hasSpatial === undefined) {
      const hasSpatial = await w.inspectRecent(file.path);
      if (hasSpatial === null) return;
      if (hasSpatial) {
        changeMenu(true);
        return;
      }
    }
    await w.open(file.path, { target: "explore" });
  }

  const button = (
    <Button
      variant="ghost"
      className="home-file-button"
      aria-label={`${file.name}，${number(file.cells)} 个细胞`}
      disabled={w.fileBusy}
      onClick={canChooseWorkspace ? undefined : () => void openFile()}
    >
      <span className="home-file-name" title={filePathLabel(file.path)}>{file.name}</span>
    </Button>
  );

  if (!canChooseWorkspace) return button;
  return (
    <DropdownMenu open={menuOpen} onOpenChange={changeMenu} modal={false}>
      <DropdownMenuTrigger
        asChild
        ref={trigger}
        disabled={w.fileBusy}
        onPointerEnter={event => {
          if (event.pointerType !== "mouse") return;
          window.clearTimeout(closeTimer.current);
          if (!menuOpen) {
            hoverMenu.current = true;
            setMenuOpen(true);
          }
        }}
        onPointerLeave={leaveMenu}
        onPointerDown={event => {
          if (!menuOpen || !hoverMenu.current || event.button !== 0 || event.ctrlKey) return;
          event.preventDefault();
          focusMenu();
        }}
        onKeyDown={event => {
          if (!menuOpen || !hoverMenu.current || !["Enter", " ", "ArrowDown"].includes(event.key)) return;
          event.preventDefault();
          focusMenu();
        }}
      >
        {button}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="home-recent-menu"
        ref={menuContent}
        align="start"
        sideOffset={4}
        onPointerEnter={() => window.clearTimeout(closeTimer.current)}
        onPointerLeave={leaveMenu}
        onOpenAutoFocus={event => { if (hoverMenu.current) event.preventDefault(); }}
        onCloseAutoFocus={event => { if (hoverMenu.current) event.preventDefault(); }}
        onPointerDownOutside={event => { if (trigger.current?.contains(event.target as Node)) event.preventDefault(); }}
      >
        <DropdownMenuItem onSelect={() => void w.open(file.path, { target: "explore" })}>
          <ScatterChart aria-hidden="true" />细胞探索
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void w.open(file.path, { target: "align" })}>
          <Layers2 aria-hidden="true" />空间对齐
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function HomeExample({ example, w }: { example: PublicExample; w: Workspace }) {
  const busy = w.exampleBusy && w.activeExample === example.id;
  const cache = desktop ? w.exampleCache[example.id] ?? "checking" : "missing";
  const actions = {
    ready: { text: "打开示例", name: `打开 ${example.shortName} 示例`, Icon: FolderOpen },
    missing: { text: "下载并打开", name: `下载并打开 ${example.shortName} 示例`, Icon: Download },
    failed: { text: "重试检查", name: `重试检查 ${example.shortName} 示例缓存`, Icon: RefreshCw },
  };
  const action = cache === "checking" ? null : actions[cache];
  const downloading = busy && w.exampleProgress?.status === "downloading";
  const preparing = downloading || (busy && cache === "missing" && w.exampleProgress?.status !== "ready");
  const spatial = example.id === "visium";
  const cellUnit = spatial ? "点位" : example.id === "covid19-lung" ? "细胞核" : "细胞";
  const Icon = spatial ? Layers2 : ScatterChart;
  const percent = Math.min(100, Math.round((w.exampleProgress?.received ?? 0) / (w.exampleProgress?.total || example.bytes) * 100));
  return (
    <article className="home-example" aria-label={`${example.shortName} ${spatial ? "空间" : "细胞"}数据示例`}>
      <div className="home-example-copy">
        <h3>
          <span className="home-example-icon" data-example={example.id}><Icon size={16} strokeWidth={1.7} aria-hidden="true" /></span>
          {example.name}
        </h3>
        <p>{example.description}</p>
      </div>
      <div className="home-example-stats">
        <p className="home-example-count"><strong>{number(example.cells)}</strong> 个{cellUnit}</p>
        <p>{number(example.genes)} 个基因 · {downloadSize.format(example.bytes / 1_000_000)}</p>
      </div>
      <div className="home-example-source">
        <a href={example.paperUrl} target="_blank" rel="noreferrer">{example.paper}<ArrowUpRight size={13} aria-hidden="true" /></a>
        <a href={example.dataUrl} target="_blank" rel="noreferrer">数据说明<ArrowUpRight size={13} aria-hidden="true" /></a>
        <a href={example.licenseUrl} target="_blank" rel="noreferrer">数据许可 · CC BY 4.0<ArrowUpRight size={13} aria-hidden="true" /></a>
      </div>
      <div className="home-example-actions" aria-busy={cache === "checking" || undefined}>
        {action && <Button
          variant={cache === "ready" ? "secondary" : "outline"}
          size="sm"
          disabled={w.fileBusy}
          onClick={() => {
            if (cache === "failed") w.checkExampleCache(example.id);
            else void w.openExample(example.target, example.id);
          }}
          aria-busy={busy}
          aria-label={action.name}
        >
          {preparing ? <Loader2 className="animate-spin" aria-hidden="true" /> : <action.Icon aria-hidden="true" />}
          {preparing ? exampleProgressLabel(w.exampleProgress) : action.text}
        </Button>}
        {action && downloading && (
          <div className="example-progress" role="progressbar" aria-label={`${example.shortName} 示例下载进度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <span style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
    </article>
  );
}

export function Home({ w }: { w: Workspace }) {
  const [tab, setTab] = useState<"recent" | "demo">("demo");
  const drop = useHomeDrop(w);
  const now = Date.now();

  function launch(event: MouseEvent<HTMLAnchorElement>, destination: "explore" | "align") {
    if (!desktop || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    if (!w.fileBusy) void w.open(undefined, { target: destination });
  }

  return (
    <div className="file-home">
      <div className="home-content">
        <header className="home-topbar">
          <div className="home-wordmark">
            <img src="/icon.svg" alt="" width={28} height={28} />
            <strong className="home-brand">ppBrowser</strong>
          </div>
          <ThemeToggle />
        </header>
        <section className="home-hero" aria-labelledby="home-title">
          <div className="home-intro">
            <h1 id="home-title" className="home-title">
              <span className="home-title-name"><span className="home-brand">ppBrowser</span><span className="sr-only">：</span></span>
              <span className="home-title-detail">单细胞浏览器</span>
            </h1>
            <nav className="home-primary-actions" aria-label="选择工作空间">
              <Button asChild size="lg" className="home-launch">
                <NavLink to={routePaths.explore} onClick={event => launch(event, "explore")} aria-label="启动细胞探索">
                  <FolderOpen aria-hidden="true" />细胞探索<ArrowRight aria-hidden="true" />
                </NavLink>
              </Button>
              <Button asChild variant="outline" size="lg" className="home-launch">
                <NavLink to={routePaths.align} onClick={event => launch(event, "align")} aria-label="启动空间对齐">
                  <Layers2 aria-hidden="true" />空间对齐<ArrowRight aria-hidden="true" />
                </NavLink>
              </Button>
            </nav>
          </div>

          <div className="home-visual">
            <HomePreview />
          </div>
        </section>

        <section className="home-library" aria-label="数据与文件记录">
          <Tabs value={tab} onValueChange={value => setTab(value === "recent" ? "recent" : "demo")} className="home-tabs">
            <div className="home-tabs-toolbar">
              <TabsList variant="line" aria-label="数据集来源">
                <TabsTrigger value="demo">示例数据</TabsTrigger>
                <TabsTrigger value="recent">最近文件</TabsTrigger>
              </TabsList>
              {tab === "recent" && w.recent.length > 0 && (
                <Button variant="ghost" size="sm" className="home-clear-recent" onClick={w.clearRecent}>清空记录</Button>
              )}
            </div>

            <TabsContent value="recent">
              {w.recent.length > 0 ? (
                <div className="home-table-scroll">
                  <table className="home-file-table" aria-label="最近打开的文件">
                    <colgroup>
                      <col />
                      <col className="home-file-count-column" />
                      <col className="home-file-time-column" />
                    </colgroup>
                    <thead><tr>
                      <th scope="col">文件名</th>
                      <th scope="col" className="home-file-count">细胞数</th>
                      <th scope="col" className="home-file-time">打开时间</th>
                    </tr></thead>
                    <tbody>
                      {w.recent.map(file => {
                        const opened = new Date(file.opened);
                        const cells = number(file.cells);
                        return (
                          <tr key={file.path}>
                            <td>
                              <div className="home-file-entry">
                                <span className="home-file-icon"><File aria-hidden="true" /></span>
                                <RecentFileButton file={file} w={w} />
                              </div>
                            </td>
                            <td className="home-file-meta home-file-count">{cells}</td>
                            <td className="home-file-meta home-file-time">
                              {Number.isNaN(opened.getTime()) ? "—" : (
                                <time dateTime={file.opened} title={timestampLabel.format(opened)}>{openedLabel(opened, now)}</time>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="home-empty">
                  <span className="home-empty-icon"><FolderOpen size={20} strokeWidth={1.6} aria-hidden="true" /></span>
                  <p>暂无最近文件</p>
                  <Button variant="ghost" size="sm" onClick={() => setTab("demo")}>查看示例<ArrowRight /></Button>
                </div>
              )}
            </TabsContent>

            <TabsContent value="demo">
              <div className="home-example-list">
                {publicExamples.map(example => <HomeExample key={example.id} example={example} w={w} />)}
              </div>
            </TabsContent>
          </Tabs>
        </section>
      </div>
      {drop && (
        <div className="home-drop-overlay" data-invalid={Boolean(drop.error)} role="status">
          <span><FileInput aria-hidden="true" />{drop.error ?? "松开以打开 h5ad"}</span>
        </div>
      )}
    </div>
  );
}
