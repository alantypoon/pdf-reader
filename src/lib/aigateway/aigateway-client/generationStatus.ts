/**
 * Shared generation-status model for AI jobs (exam / case / voice / cover / translate).
 * Framework-agnostic: UI lives in GenerationStatusControl.tsx.
 *
 * Status line always prefers: step label + bytes (while streaming) + elapsed time.
 * Phase "N of M" is only shown when there are 2+ phases.
 */

export type GenerationLanguage = "en" | "zh";
/** sm = inline/compact (translate); md = secondary actions; lg = primary generate */
export type GenerationUiSize = "sm" | "md" | "lg";

export type GenerationPhaseDef = {
  id: string;
  labelEn: string;
  labelZh: string;
};

export type GenerationSnapshot = {
  running: boolean;
  done: boolean;
  failed: boolean;
  size: GenerationUiSize;
  language: GenerationLanguage;
  phases: GenerationPhaseDef[];
  phaseIndex: number;
  /** Human step text for the current moment (may override the phase label). */
  stepLabel: string;
  sentBytes: number | null;
  receivedBytes: number | null;
  bytesLabel: string | null;
  elapsedMs: number;
  elapsedLabel: string;
  /** False for single-phase jobs (translate, one-shot voice, etc.). */
  showPhaseFraction: boolean;
  phaseFractionLabel: string | null;
  /** 0–1 progress across known phases only (not token-budget %). */
  phaseProgress: number | null;
  canStop: boolean;
};

export type GenerationStatusOptions = {
  language?: GenerationLanguage;
  size?: GenerationUiSize;
  phases?: GenerationPhaseDef[];
};

function labelOf(phase: GenerationPhaseDef | undefined, language: GenerationLanguage): string {
  if (!phase) return "";
  return language === "zh" ? phase.labelZh : phase.labelEn;
}

export class GenerationStatus {
  private language: GenerationLanguage;
  private size: GenerationUiSize;
  private phases: GenerationPhaseDef[];
  private phaseIndex = 0;
  private stepOverride: string | null = null;
  private sentBytes: number | null = null;
  private receivedBytes: number | null = null;
  private running = false;
  private done = false;
  private failed = false;
  private startedAt: number | null = null;
  private controller: AbortController | null = null;
  private listeners = new Set<() => void>();

  constructor(options: GenerationStatusOptions = {}) {
    this.language = options.language ?? "en";
    this.size = options.size ?? "md";
    this.phases = options.phases ?? [];
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }

  setLanguage(language: GenerationLanguage) {
    this.language = language;
    this.emit();
  }

  setSize(size: GenerationUiSize) {
    this.size = size;
    this.emit();
  }

  setPhases(phases: GenerationPhaseDef[]) {
    this.phases = phases;
    if (this.phaseIndex >= phases.length) this.phaseIndex = Math.max(0, phases.length - 1);
    this.emit();
  }

  /** Begin a run. Returns an AbortSignal callers should pass to fetch/stream. */
  start(options: { phases?: GenerationPhaseDef[]; phaseId?: string } = {}): AbortSignal {
    if (options.phases) this.phases = options.phases;
    this.running = true;
    this.done = false;
    this.failed = false;
    this.sentBytes = null;
    this.receivedBytes = null;
    this.stepOverride = null;
    this.startedAt = Date.now();
    this.controller?.abort();
    this.controller = new AbortController();
    this.phaseIndex = 0;
    if (options.phaseId) {
      const idx = this.phases.findIndex(p => p.id === options.phaseId);
      if (idx >= 0) this.phaseIndex = idx;
    }
    this.emit();
    return this.controller.signal;
  }

  setPhase(idOrIndex: string | number, stepOverride?: string) {
    if (typeof idOrIndex === "number") {
      this.phaseIndex = Math.max(0, Math.min(idOrIndex, Math.max(0, this.phases.length - 1)));
    } else {
      const idx = this.phases.findIndex(p => p.id === idOrIndex);
      if (idx >= 0) this.phaseIndex = idx;
    }
    this.stepOverride = stepOverride ?? null;
    // Bytes usually reset between distinct stream phases
    if (stepOverride === undefined) {
      this.sentBytes = null;
      this.receivedBytes = null;
    }
    this.emit();
  }

  setStep(label: string) {
    this.stepOverride = label;
    this.emit();
  }

  setBytes(bytes: number | null, sentBytes?: number | null) {
    this.receivedBytes = bytes;
    if (sentBytes !== undefined) this.sentBytes = sentBytes;
    this.emit();
  }

  setTraffic(sentBytes: number | null, receivedBytes: number | null) {
    this.sentBytes = sentBytes;
    this.receivedBytes = receivedBytes;
    this.emit();
  }

  finish() {
    this.running = false;
    this.done = true;
    this.failed = false;
    this.controller = null;
    this.emit();
  }

  fail() {
    this.running = false;
    this.done = false;
    this.failed = true;
    this.controller = null;
    this.emit();
  }

  /** Abort the in-flight signal (if any) and mark the run stopped. */
  stop() {
    this.controller?.abort();
    this.controller = null;
    this.running = false;
    this.done = false;
    this.failed = true;
    this.emit();
  }

  reset() {
    this.controller?.abort();
    this.controller = null;
    this.running = false;
    this.done = false;
    this.failed = false;
    this.phaseIndex = 0;
    this.stepOverride = null;
    this.sentBytes = null;
    this.receivedBytes = null;
    this.startedAt = null;
    this.emit();
  }

  get signal(): AbortSignal | null {
    return this.controller?.signal ?? null;
  }

  getSnapshot(now = Date.now()): GenerationSnapshot {
    const phase = this.phases[this.phaseIndex];
    const showPhaseFraction = this.phases.length > 1;
    const elapsedMs = this.startedAt != null ? Math.max(0, now - this.startedAt) : 0;
    const stepLabel = this.stepOverride ?? labelOf(phase, this.language);
    const phaseProgress = showPhaseFraction && this.phases.length > 0
      ? (this.phaseIndex + (this.done ? 1 : 0.35)) / this.phases.length
      : null;

    return {
      running: this.running,
      done: this.done,
      failed: this.failed,
      size: this.size,
      language: this.language,
      phases: this.phases,
      phaseIndex: this.phaseIndex,
      stepLabel,
      sentBytes: this.sentBytes,
      receivedBytes: this.receivedBytes,
      bytesLabel: GenerationStatus.formatTrafficLabel(this.sentBytes, this.receivedBytes, this.language),
      elapsedMs,
      elapsedLabel: GenerationStatus.formatElapsed(elapsedMs),
      showPhaseFraction,
      phaseFractionLabel: showPhaseFraction
        ? (this.language === "zh"
          ? `階段 ${this.phaseIndex + 1}/${this.phases.length}`
          : `Phase ${this.phaseIndex + 1} of ${this.phases.length}`)
        : null,
      phaseProgress: phaseProgress != null ? Math.min(1, Math.max(0, phaseProgress)) : null,
      canStop: this.running && this.controller != null,
    };
  }

  /** UTF-8 size of a request body. Objects are measured as JSON. */
  static payloadBytes(payload: unknown): number {
    try {
      const text = typeof payload === "string" ? payload : JSON.stringify(payload);
      return new TextEncoder().encode(text || "").byteLength;
    } catch {
      return 0;
    }
  }

  /** Byte size of a FormData body (field names, text, and file sizes). */
  static formDataBytes(formData: FormData): number {
    let total = 0;
    const encoder = new TextEncoder();
    for (const [key, value] of formData.entries()) {
      total += encoder.encode(String(key)).byteLength;
      if (typeof value === "string") total += encoder.encode(value).byteLength;
      else if (typeof value.size === "number") total += value.size;
    }
    return total;
  }

  static formatBytes(bytes: number): string {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = Math.max(0, bytes);
    let unit = 0;
    while (value >= 999.5 && unit < units.length - 1) {
      value /= 1000;
      unit += 1;
    }
    if (value === 0) return `0 ${units[unit]}`;
    const digits = Math.max(0, 2 - Math.floor(Math.log10(value)));
    return `${Number(value.toFixed(digits))} ${units[unit]}`;
  }

  static formatBytesLabel(bytes: number, language: GenerationLanguage): string {
    const formatted = GenerationStatus.formatBytes(bytes);
    return language === "zh" ? `已接收 ${formatted}` : `${formatted} received`;
  }

  /** Status traffic line: sent and/or received, with B / KB / MB / GB / TB. */
  static formatTrafficLabel(
    sentBytes: number | null | undefined,
    receivedBytes: number | null | undefined,
    language: GenerationLanguage,
  ): string | null {
    const parts: string[] = [];
    if (sentBytes != null) {
      const formatted = GenerationStatus.formatBytes(sentBytes);
      parts.push(language === "zh" ? `已傳送 ${formatted}` : `${formatted} sent`);
    }
    if (receivedBytes != null) {
      const formatted = GenerationStatus.formatBytes(receivedBytes);
      parts.push(language === "zh" ? `已接收 ${formatted}` : `${formatted} received`);
    }
    return parts.length > 0 ? parts.join(" · ") : null;
  }

  static formatElapsed(ms: number): string {
    const totalSec = Math.floor(ms / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${sec.toString().padStart(2, "0")}`;
  }

  /** Build a single-line status string (useful for tiny inline slots). */
  static formatStatusLine(snapshot: GenerationSnapshot, opts?: { includePhase?: boolean; includeBytes?: boolean; includeElapsed?: boolean }): string {
    const includePhase = opts?.includePhase ?? snapshot.showPhaseFraction;
    const includeBytes = opts?.includeBytes ?? true;
    const includeElapsed = opts?.includeElapsed ?? snapshot.size !== "sm";
    const parts: string[] = [];
    if (snapshot.stepLabel) parts.push(snapshot.stepLabel);
    if (includePhase && snapshot.phaseFractionLabel) parts.push(snapshot.phaseFractionLabel);
    if (includeBytes && snapshot.bytesLabel) parts.push(snapshot.bytesLabel);
    if (includeElapsed && snapshot.running && snapshot.elapsedLabel) parts.push(snapshot.elapsedLabel);
    return parts.join(" · ");
  }
}
