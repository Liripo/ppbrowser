import { lazy, Suspense, useEffect, useState } from "react";
import { Link, Navigate, Route, Routes } from "react-router-dom";
import {
  ArrowLeft, Check, CircleHelp, Copy, Ellipsis, File, FileOutput, FolderOpen, Layers2, Loader2, Save, X,
} from "lucide-react";
import { Home } from "@/components/home";
import { ExploreAnnotationDialogs, ExploreAnnotationPanel } from "@/components/explore-annotation";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Loading } from "@/components/workspace-state";
import { useWorkspace } from "@/hooks/use-workspace";
import { useExploreAnnotations } from "@/hooks/use-explore-annotations";
import { number } from "@/lib/data";
import { routePaths } from "@/lib/routes";

const Explore = lazy(() => import("@/components/explore").then(m => ({ default: m.Explore })));
const Alignment = lazy(() => import("@/components/alignment").then(m => ({ default: m.Alignment })));
const Overview = lazy(() => import("@/components/overview").then(m => ({ default: m.Overview })));

export default function App() {
  const w = useWorkspace();
  const annotations = useExploreAnnotations(w);
  const guardedWorkspace = { ...w, open: annotations.open, close: annotations.close };
  const [help, setHelp] = useState(false);
  const [details, setDetails] = useState(false);
  const explore = w.route === "explore";
  const fileBusy = w.fileBusy || annotations.saving;
  const canSaveDraft = annotations.canSave && annotations.drafts.size > 0;
  const shell = w.route === "home" ? "landing-shell"
    : explore ? "explore-shell" : "alignment-shell";

  const toggleDetails = () => {
    setHelp(false);
    setDetails(value => !value);
  };

  useEffect(() => {
    setHelp(false);
    setDetails(false);
  }, [w.route]);

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setHelp(false);
        setDetails(false);
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, []);

  return (
    <TooltipProvider delayDuration={260} skipDelayDuration={320}>
      <div className={shell}>
        <div className="app-body">
          {explore && (
            <header className="app-header plot-header glass-surface">
              <div className="workspace-location">
                <Button asChild variant="outline" size="icon" className="workspace-home-link">
                  <Link to={routePaths.home} aria-label="ppBrowser 首页" title="返回首页">
                    <ArrowLeft aria-hidden="true" />
                  </Link>
                </Button>
                <div className="workspace-heading">
                  <h1>细胞探索</h1>
                  {w.dataset && (
                    <div className="header-dataset">
                      <File aria-hidden="true" />
                      <span className="header-filename" title={w.dataset.name}>{w.dataset.name}</span>
                      {!w.dataset.demo && (
                        <Button type="button" variant="ghost" size="icon-xs" aria-label="复制文件路径" title="复制文件路径"
                          onClick={() => void w.copyFilePath()}><Copy aria-hidden="true" /></Button>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <div className="header-actions">
                {w.dataset && (
                  <span className="header-dataset-counts">
                    <span>{number(w.dataset.cells)} {w.key === "spatial" ? "个点位" : "个细胞"}</span>
                    <span>{number(w.dataset.genes)} 个基因</span>
                  </span>
                )}
                <div className="workspace-header-tools" role="group" aria-label="工作区工具">
                  <ThemeToggle compact />
                  <Button variant="ghost" size="icon-sm" aria-label="数据说明" title="数据说明" aria-expanded={details} onClick={toggleDetails}>
                    <Layers2 aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost" size="icon-sm" aria-label="查看操作帮助" title="查看操作帮助"
                    aria-expanded={help} onClick={() => { setDetails(false); setHelp(value => !value); }}
                  ><CircleHelp aria-hidden="true" /></Button>
                  {w.dataset && (
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label="文件操作" title="文件操作" disabled={fileBusy} aria-busy={fileBusy}>
                          {fileBusy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Ellipsis aria-hidden="true" />}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" aria-label="文件操作">
                        <DropdownMenuItem onSelect={() => void annotations.open()}><FolderOpen aria-hidden="true" />打开数据</DropdownMenuItem>
                        <DropdownMenuItem disabled={!canSaveDraft} onSelect={() => void annotations.save("copy")}>
                          <FileOutput aria-hidden="true" />另存 h5ad
                        </DropdownMenuItem>
                        {annotations.canReplace && <DropdownMenuItem disabled={!canSaveDraft} onSelect={() => annotations.setConfirmReplace(true)}>
                          <Save aria-hidden="true" />更新当前 h5ad
                        </DropdownMenuItem>}
                        <DropdownMenuItem onSelect={annotations.close}>
                          <X aria-hidden="true" />关闭当前数据集
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </div>
            </header>
          )}

          {w.error && (
            <div className="error-banner" role="alert">
              <span>{w.error}</span>
              <Button variant="ghost" size="icon-sm" aria-label="关闭错误提示" onClick={() => w.setError("")}><X /></Button>
            </div>
          )}

          <main>
            <Suspense fallback={<Loading text="正在准备工作台…" />}>
              <Routes>
                <Route path="/" element={<Home w={guardedWorkspace} />} />
                <Route path="/explore" element={
                  <Explore w={guardedWorkspace} preview={annotations.preview}
                    draftFields={{ names: [...annotations.drafts.keys()], select: annotations.selectDraft }} onSelectRows={annotations.setSelected}
                    annotationPanel={<ExploreAnnotationPanel key={w.dataset?.id} editor={annotations} dataset={w.dataset} />} />
                } />
                <Route path="/alignment" element={<Alignment w={guardedWorkspace} onDetails={toggleDetails} />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </main>
        </div>

        <ExploreAnnotationDialogs editor={annotations} fileName={w.dataset?.name} />

        {w.notice && (
          <div className="notice-toast" role="status">
            <Check size={16} />
            <span>{w.notice}</span>
            <Button variant="ghost" size="icon-xs" aria-label="关闭通知" onClick={() => w.setNotice("")}><X /></Button>
          </div>
        )}

        {help && (
          <aside className="help-popover" aria-label="操作帮助">
            <header>
              <h2>操作帮助</h2>
              <Button variant="ghost" size="icon-sm" aria-label="关闭操作帮助" onClick={() => setHelp(false)}><X /></Button>
            </header>
            <dl>
              <dt>打开文件</dt><dd><kbd>Ctrl / ⌘ + O</kbd></dd>
              <dt>平移画布</dt><dd><kbd>拖动</kbd></dd>
              <dt>缩放画布</dt><dd><kbd>滚轮</kbd></dd>
              <dt>套索 / 追加选择</dt><dd><kbd>Shift + 拖动</kbd></dd>
              <dt>清除选择</dt><dd><kbd>Esc</kbd> 或双击画布</dd>
            </dl>
          </aside>
        )}

        {details && (
          <aside className="dataset-details-panel" aria-label="数据说明">
            <header>
              <h2>数据说明</h2>
              <Button autoFocus variant="ghost" size="icon-sm" aria-label="关闭数据说明" onClick={() => setDetails(false)}><X /></Button>
            </header>
            <Suspense fallback={<Loading text="正在读取数据结构…" />}>
              <Overview w={w} onExplore={explore ? () => setDetails(false) : undefined} />
            </Suspense>
          </aside>
        )}
      </div>
    </TooltipProvider>
  );
}
