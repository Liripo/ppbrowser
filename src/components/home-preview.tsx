import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useTheme } from "@/hooks/use-theme";
import { loadVisiumCloud, visiumHero } from "./home-hero-data";
import type { createHomeCloud } from "./home-cloud-renderer";

type Cloud = NonNullable<ReturnType<typeof createHomeCloud>>;
type ClusterHit = { cluster: number; x: number; y: number };

export function HomePreview() {
  const { theme } = useTheme();
  const canvas = useRef<HTMLCanvasElement>(null);
  const cloud = useRef<Cloud | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "fallback">("loading");
  const [hit, setHit] = useState<ClusterHit | null>(null);
  const [paused, setPaused] = useState(false);
  const hintId = useId();

  useEffect(() => {
    const surface = canvas.current;
    if (!surface) return;
    const controller = new AbortController();
    const unavailable = () => {
      if (!controller.signal.aborted) {
        setHit(null);
        setStatus("fallback");
      }
    };

    void Promise.all([import("./home-cloud-renderer"), loadVisiumCloud(controller.signal)])
      .then(([renderer, data]) => {
        if (controller.signal.aborted) return;
        cloud.current = renderer.createHomeCloud(surface, data, setHit, unavailable);
        if (cloud.current) setStatus("ready");
        else unavailable();
      })
      .catch(unavailable);

    return () => {
      controller.abort();
      cloud.current?.dispose();
      cloud.current = null;
    };
  }, []);

  useEffect(() => {
    if (status === "ready") {
      setHit(null);
      cloud.current?.setTheme(theme);
    }
  }, [status, theme]);

  useEffect(() => {
    if (status === "ready") cloud.current?.setPaused(paused);
  }, [status, paused]);

  function handleKeyboard(event: KeyboardEvent<HTMLCanvasElement>) {
    const step = 18;
    switch (event.key) {
      case " ":
        if (!event.repeat) setPaused(value => !value);
        break;
      case "ArrowLeft": cloud.current?.rotate(-step, 0); break;
      case "ArrowRight": cloud.current?.rotate(step, 0); break;
      case "ArrowUp": cloud.current?.rotate(0, -step); break;
      case "ArrowDown": cloud.current?.rotate(0, step); break;
      case "+":
      case "=": cloud.current?.zoomBy(1.2); break;
      case "-": cloud.current?.zoomBy(1 / 1.2); break;
      case "Home": cloud.current?.reset(); break;
      default: return;
    }
    event.preventDefault();
  }

  return (
    <figure className="home-preview" aria-busy={status === "loading"} hidden={status === "fallback"}>
      <canvas
        className="preview-cloud"
        ref={canvas}
        role="img"
        aria-label="Visium 3D UMAP 点云"
        aria-describedby={hintId}
        aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown = - Home Space"
        tabIndex={status === "ready" ? 0 : -1}
        onKeyDown={handleKeyboard}
      />
      {hit && status === "ready" && (
        <div className="home-cluster-label" data-testid="home-cluster-label"
          style={{ left: hit.x, top: hit.y }} data-side={hit.x > (canvas.current?.clientWidth ?? 0) * .63 ? "left" : "right"}>
          {visiumHero.clusters[hit.cluster]}
        </div>
      )}
      <figcaption className="sr-only" id={hintId}>
        拖动或按方向键旋转。用滚轮或加减键缩放，按 Home 复位，按空格暂停或继续旋转。
      </figcaption>
    </figure>
  );
}
