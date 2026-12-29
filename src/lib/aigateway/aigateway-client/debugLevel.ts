/**
 * VERBOSE_DEBUG_LEVEL: 0 = debug channel off; 1–5 match aigateway
 * (errors → warnings/decisions → info → truncated bodies → full bodies/stream).
 */
export function parseVerboseDebugLevel(value: unknown): number {
  const level = Number(value);
  if (!Number.isFinite(level) || level < 0) return 0;
  return Math.min(5, Math.floor(level));
}

/**
 * ENABLE_DEBUG_SIDEBAR:
 * 0 = completely off
 * 1 = Ctrl+Shift+/ toggles; default closed; no auto-open
 * 2 = Ctrl+Shift+/ toggles; default closed; auto-open on request; manual close only
 *
 * When >= 1, the debug sidebar always shows full AI Gateway diagnostics
 * (request payload, chunks, thinking, reasoning, aggregated response),
 * independent of VERBOSE_DEBUG_LEVEL.
 */
export function parseEnableDebugSidebar(value: unknown): 0 | 1 | 2 {
  const mode = Number(value);
  if (!Number.isFinite(mode) || mode < 1) return 0;
  if (mode >= 2) return 2;
  return 1;
}

/**
 * Browser copy of the server-passed VERBOSE_DEBUG_LEVEL.
 * Set by DebugVisibilityProvider so non-React helpers can gate UI.
 * `null` means not yet published — callers should defer to safer defaults.
 */
let clientVerboseDebugLevel: number | null = null;

export function setClientVerboseDebugLevel(level: number): void {
  clientVerboseDebugLevel = Number.isFinite(level) ? level : 0;
}

export function getClientVerboseDebugLevel(): number | null {
  return clientVerboseDebugLevel;
}

export function clientVerboseDebugEnabled(): boolean {
  if (clientVerboseDebugLevel === null) return true;
  return clientVerboseDebugLevel >= 1;
}
