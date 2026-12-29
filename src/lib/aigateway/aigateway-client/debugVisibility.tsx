"use client";

import { useEffect, createContext, useContext, useState, type ReactNode } from "react";
import { getClientVerboseDebugLevel, parseVerboseDebugLevel, setClientVerboseDebugLevel } from "./debugLevel";

const DebugVisibilityContext = createContext<{
  showDebug: boolean;
  setShowDebug: (value: boolean | ((current: boolean) => boolean)) => void;
  toggleDebug: () => void;
  verboseLevel: number;
} | null>(null);

export function DebugVisibilityProvider({
  sidebarMode,
  verboseLevel,
  children,
}: {
  sidebarMode: number;
  verboseLevel: number;
  children: ReactNode;
}) {
  const [showDebug, setShowDebug] = useState(false);

  useEffect(() => {
    setClientVerboseDebugLevel(verboseLevel);
  }, [verboseLevel]);

  useEffect(() => {
    // Mode 0: shortcut disabled. Always start closed after load — never restore a pin.
    setShowDebug(false);
    if (sidebarMode < 1) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl+Shift+/ — on many layouts Shift+/ is "?", so accept both
      if (e.ctrlKey && e.shiftKey && (e.key === "/" || e.key === "?")) {
        e.preventDefault();
        setShowDebug(current => !current);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [sidebarMode]);

  return (
    <DebugVisibilityContext.Provider
      value={{
        showDebug,
        setShowDebug,
        toggleDebug: () => setShowDebug(s => !s),
        verboseLevel,
      }}
    >
      {children}
    </DebugVisibilityContext.Provider>
  );
}

export function useDebugVisibility() {
  const context = useContext(DebugVisibilityContext);
  if (!context) throw new Error("useDebugVisibility must be used within DebugVisibilityProvider");
  return context;
}

/** Server-passed VERBOSE_DEBUG_LEVEL, then the published client copy, then the build-time public value. */
export function useVerboseDebugLevel(): number {
  const context = useContext(DebugVisibilityContext);
  if (context) return context.verboseLevel;
  const published = getClientVerboseDebugLevel();
  if (published !== null) return published;
  return parseVerboseDebugLevel(process.env.NEXT_PUBLIC_VERBOSE_DEBUG_LEVEL);
}
