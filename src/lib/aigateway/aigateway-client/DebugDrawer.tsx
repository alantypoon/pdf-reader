"use client";

import { createContext, useCallback, useEffect, useState, type Dispatch, type PointerEvent as ReactPointerEvent, type ReactNode, type SetStateAction } from "react";
import { ClockArrowDown, ClockArrowUp, Eraser, Maximize2, Minimize2, X } from "lucide-react";
import { useDebugVisibility } from "./debugVisibility";

export type DebugDrawerLanguage = "en" | "zh";
export type DebugSortOrder = "newest-first" | "oldest-first";

/** Case-insensitive filter text for generation log groups in the debug drawer. */
export const DebugSearchQueryContext = createContext("");

const DRAWER_WIDTH_KEY = "debug-drawer-width";
const DEFAULT_DRAWER_WIDTH = 448; // 28rem
const MIN_DRAWER_WIDTH = 280;

function clampDrawerWidth(width: number): number {
  const max = typeof window !== "undefined" ? Math.max(MIN_DRAWER_WIDTH, window.innerWidth - 48) : DEFAULT_DRAWER_WIDTH;
  return Math.min(max, Math.max(MIN_DRAWER_WIDTH, Math.round(width)));
}

/** `true` while a generation the drawer should track is running. */
export const DebugGenerationActivityContext = createContext<((active: boolean) => void) | null>(null);

export function useDebugDrawerState(sidebarMode: number, feedEnabled: boolean) {
  const { showDebug, setShowDebug } = useDebugVisibility();
  const enabled = sidebarMode >= 1;
  const autoOpenOnGeneration = sidebarMode === 2;
  const [minimized, setMinimized] = useState(false);
  const [autoVisible, setAutoVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortOrder, setSortOrder] = useState<DebugSortOrder>("newest-first");

  const generationStarted = useCallback(() => {
    // Mode 2 auto-opens for the request. Mode 1 stays manual (Ctrl+Shift+/ only).
    // Do not expand a user-minimized header — only open/keep visibility.
    if (!autoOpenOnGeneration) return;
    setAutoVisible(true);
  }, [autoOpenOnGeneration]);

  // Completion must not hide an open drawer — only closeDrawer (X or Escape) does.
  const generationFinished = useCallback(() => {}, []);

  const closeDrawer = useCallback(() => {
    setAutoVisible(false);
    setShowDebug(false);
    setMinimized(false);
  }, [setShowDebug]);

  useEffect(() => {
    // Ctrl+Shift+/ just turned the drawer on — expand it so the user sees the panel.
    if (showDebug) setMinimized(false);
  }, [showDebug]);

  const visible = enabled && feedEnabled;
  // Pin from Ctrl+Shift+/ or mode-2 auto-open. Completion never clears autoVisible.
  const showDrawer = visible && (showDebug || autoVisible);

  useEffect(() => {
    if (!showDrawer) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.defaultPrevented) return;
      // A dialog, native <dialog>, or SweetAlert above the drawer owns this Escape.
      if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], .swal2-container')) return;
      event.preventDefault();
      closeDrawer();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showDrawer, closeDrawer]);

  return {
    enabled,
    visible,
    showDebug,
    showDrawer,
    minimized,
    setMinimized,
    searchQuery,
    setSearchQuery,
    sortOrder,
    setSortOrder,
    generationStarted,
    generationFinished,
    closeDrawer,
  };
}

type DebugDrawerPanelProps = {
  language: DebugDrawerLanguage;
  minimized: boolean;
  setMinimized: Dispatch<SetStateAction<boolean>>;
  searchQuery: string;
  setSearchQuery: Dispatch<SetStateAction<string>>;
  sortOrder: DebugSortOrder;
  setSortOrder: Dispatch<SetStateAction<DebugSortOrder>>;
  onClear: () => void;
  onClose: () => void;
  setLogTarget: (node: HTMLDivElement | null) => void;
};

function DebugDrawerPanel({
  language,
  minimized,
  setMinimized,
  searchQuery,
  setSearchQuery,
  sortOrder,
  setSortOrder,
  onClear,
  onClose,
  setLogTarget,
}: DebugDrawerPanelProps): ReactNode {
  const [widthPx, setWidthPx] = useState(DEFAULT_DRAWER_WIDTH);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(DRAWER_WIDTH_KEY);
      if (!saved) return;
      const parsed = Number(saved);
      if (Number.isFinite(parsed)) setWidthPx(clampDrawerWidth(parsed));
    } catch {
      /* ignore storage failures */
    }
  }, []);

  const onResizePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = widthPx;
    handle.setPointerCapture(event.pointerId);
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";

    const onMove = (moveEvent: PointerEvent) => {
      // Left edge: drag left widens, drag right narrows.
      setWidthPx(clampDrawerWidth(startWidth + (startX - moveEvent.clientX)));
    };
    const onUp = (upEvent: PointerEvent) => {
      handle.releasePointerCapture(upEvent.pointerId);
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      document.body.style.userSelect = previousUserSelect;
      setWidthPx(current => {
        try {
          sessionStorage.setItem(DRAWER_WIDTH_KEY, String(current));
        } catch {
          /* ignore storage failures */
        }
        return current;
      });
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  }, [widthPx]);

  const toggleLabel = language === "zh"
    ? minimized ? "展開生成日誌" : "最小化生成日誌"
    : minimized ? "Expand generation logs" : "Minimize generation logs";
  const clearLabel = language === "zh" ? "清除生成日誌" : "Clear generation logs";
  const closeLabel = language === "zh" ? "關閉生成日誌" : "Close generation logs";
  const resizeLabel = language === "zh" ? "調整日誌寬度" : "Resize generation logs";
  const searchLabel = language === "zh" ? "搜尋生成日誌" : "Search generation logs";
  const sortLabel = sortOrder === "newest-first"
    ? (language === "zh" ? "顯示最舊日誌在前" : "Show oldest logs first")
    : (language === "zh" ? "顯示最新日誌在前" : "Show newest logs first");

  return (
    <aside
      aria-label={language === "zh" ? "生成日誌" : "Generation logs"}
      style={minimized ? undefined : { width: widthPx }}
      className={`fixed right-0 top-0 z-[60] flex flex-col border-l border-theme-border-light bg-white text-theme-text-dark shadow-xl ${minimized ? "w-auto rounded-bl-xl" : "h-dvh max-w-[calc(100vw-3rem)]"}`}
    >
      {!minimized && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={resizeLabel}
          title={resizeLabel}
          aria-valuenow={widthPx}
          aria-valuemin={MIN_DRAWER_WIDTH}
          onPointerDown={onResizePointerDown}
          className="absolute left-0 top-0 z-10 h-full w-1.5 -translate-x-1/2 cursor-col-resize touch-none hover:bg-theme-main/30 active:bg-theme-main/40"
        />
      )}
      <div className="flex shrink-0 items-center gap-1 border-b border-theme-border-light p-2">
        {!minimized && (
          <input
            type="search"
            value={searchQuery}
            onChange={event => setSearchQuery(event.target.value)}
            placeholder="search..."
            aria-label={searchLabel}
            className="min-w-0 flex-1 rounded-lg border border-theme-border-light bg-white px-3 py-2 text-sm text-theme-text-dark placeholder:text-theme-text-dark/40 focus-visible:outline-2 focus-visible:outline-theme-main"
          />
        )}
        <button
          type="button"
          aria-label={toggleLabel}
          title={toggleLabel}
          aria-expanded={!minimized}
          aria-controls="ai-generation-logs"
          onClick={() => setMinimized(current => !current)}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-theme-bg-light focus-visible:outline-2 focus-visible:outline-theme-main"
        >
          {minimized ? <Maximize2 className="h-5 w-5" aria-hidden="true" /> : <Minimize2 className="h-5 w-5" aria-hidden="true" />}
        </button>
        <button
          type="button"
          aria-label={clearLabel}
          title={clearLabel}
          onClick={onClear}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-theme-bg-light focus-visible:outline-2 focus-visible:outline-theme-main"
        >
          <Eraser className="h-5 w-5" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-theme-bg-light focus-visible:outline-2 focus-visible:outline-theme-main"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
        {!minimized && (
          <button
            type="button"
            aria-label={sortLabel}
            title={sortLabel}
            onClick={() => setSortOrder(current => (
              current === "newest-first" ? "oldest-first" : "newest-first"
            ))}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-theme-bg-light focus-visible:outline-2 focus-visible:outline-theme-main"
          >
            {sortOrder === "newest-first"
              ? <ClockArrowDown className="h-5 w-5" aria-hidden="true" />
              : <ClockArrowUp className="h-5 w-5" aria-hidden="true" />}
          </button>
        )}
      </div>
      <div id="ai-generation-logs" hidden={minimized} className={minimized ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
        <div ref={setLogTarget} className="min-h-0 flex-1 space-y-4 overflow-y-scroll overscroll-contain p-4">
          <p className="hidden text-sm only:block">
            {language === "zh" ? "等待生成日誌…" : "Waiting for generation logs…"}
          </p>
        </div>
      </div>
    </aside>
  );
}

export function renderDebugDrawer({
  show,
  language,
  minimized,
  setMinimized,
  searchQuery,
  setSearchQuery,
  sortOrder,
  setSortOrder,
  onClear,
  onClose,
  setLogTarget,
}: {
  show: boolean;
  language: DebugDrawerLanguage;
  minimized: boolean;
  setMinimized: Dispatch<SetStateAction<boolean>>;
  searchQuery: string;
  setSearchQuery: Dispatch<SetStateAction<string>>;
  sortOrder: DebugSortOrder;
  setSortOrder: Dispatch<SetStateAction<DebugSortOrder>>;
  onClear: () => void;
  onClose: () => void;
  setLogTarget: (node: HTMLDivElement | null) => void;
}): ReactNode {
  if (!show) return false;
  return (
    <DebugDrawerPanel
      language={language}
      minimized={minimized}
      setMinimized={setMinimized}
      searchQuery={searchQuery}
      setSearchQuery={setSearchQuery}
      sortOrder={sortOrder}
      setSortOrder={setSortOrder}
      onClear={onClear}
      onClose={onClose}
      setLogTarget={setLogTarget}
    />
  );
}
