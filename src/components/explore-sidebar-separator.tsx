import { useCallback, useLayoutEffect, useRef, type PointerEvent } from "react";

const minimum = 196;
const maximum = 560;
const minimumPlotWidth = 390;
const preferenceKey = "ppbrowser:explore-sidebar-width";

interface SidebarDrag {
  pointerId: number;
  startX: number;
  startWidth: number;
  x: number;
}

export function ExploreSidebarSeparator({ panelId }: { panelId: string }) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<SidebarDrag | null>(null);
  const frame = useRef(0);
  const width = useRef(286);
  const limit = useRef(maximum);
  const preference = useRef<number | null>(null);

  const resize = useCallback((desired: number) => {
    const separator = handle.current;
    const grid = separator?.parentElement;
    if (!separator || !grid) return;
    const value = Math.round(Math.max(minimum, Math.min(limit.current, desired)));
    grid.style.gridTemplateColumns = `${value}px minmax(0, 1fr)`;
    separator.setAttribute("aria-valuenow", String(value));
    width.current = value;
  }, []);

  useLayoutEffect(() => {
    const separator = handle.current;
    const grid = separator?.parentElement;
    const panel = document.getElementById(panelId);
    if (!grid || !panel || !separator) return;
    try {
      const saved = Number(localStorage.getItem(preferenceKey));
      if (saved >= minimum && saved <= maximum) preference.current = saved;
    } catch { /* Width can still be adjusted when storage is unavailable. */ }

    const sync = () => {
      if (!separator.offsetWidth) {
        grid.style.removeProperty("grid-template-columns");
        return;
      }
      limit.current = Math.max(minimum, Math.min(maximum, grid.clientWidth - minimumPlotWidth));
      separator.setAttribute("aria-valuemax", String(limit.current));
      const current = drag.current;
      if (current) resize(current.startWidth + current.x - current.startX);
      else if (preference.current !== null) resize(preference.current);
      else {
        grid.style.removeProperty("grid-template-columns");
        width.current = Math.round(panel.getBoundingClientRect().width);
        separator.setAttribute("aria-valuenow", String(width.current));
      }
    };
    sync();
    let observedWidth = grid.clientWidth;
    let layoutFrame = 0;
    const observer = new ResizeObserver(() => {
      const available = grid.clientWidth;
      if (available === observedWidth) return;
      observedWidth = available;
      cancelAnimationFrame(layoutFrame);
      layoutFrame = requestAnimationFrame(sync);
    });
    observer.observe(grid);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(layoutFrame);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      grid.style.removeProperty("grid-template-columns");
    };
  }, [panelId, resize]);

  function saveWidth() {
    preference.current = width.current;
    try { localStorage.setItem(preferenceKey, String(width.current)); } catch { /* Keep the session value. */ }
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    const x = event.type === "pointerup" ? event.clientX : current.x;
    drag.current = null;
    delete event.currentTarget.dataset.dragging;
    if (x !== current.startX || width.current !== current.startWidth) {
      resize(current.startWidth + x - current.startX);
      saveWidth();
    }
  }

  return (
    <div
      ref={handle}
      className="ppbrowser-explore-sidebar-separator"
      role="separator"
      tabIndex={0}
      aria-label="调整侧边栏宽度"
      aria-controls={panelId}
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      aria-valuenow={286}
      onKeyDown={event => {
        const step = event.shiftKey ? 32 : 12;
        let next: number;
        switch (event.key) {
          case "ArrowLeft": next = width.current - step; break;
          case "ArrowRight": next = width.current + step; break;
          case "Home": next = minimum; break;
          case "End": next = limit.current; break;
          default: return;
        }
        event.preventDefault();
        resize(next);
        saveWidth();
      }}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || drag.current) return;
        event.preventDefault();
        const separator = event.currentTarget;
        separator.focus({ preventScroll: true });
        separator.setPointerCapture(event.pointerId);
        separator.dataset.dragging = "true";
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width.current, x: event.clientX };
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        current.x = event.clientX;
        if (frame.current) return;
        frame.current = requestAnimationFrame(() => {
          frame.current = 0;
          resize(current.startWidth + current.x - current.startX);
        });
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
    />
  );
}
