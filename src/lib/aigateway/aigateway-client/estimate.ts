/**
 * Duration ETA helpers shared by browser floater UI and server callers.
 * Pure: no tokens, env, or network. Gateway-backed stats are optional; when
 * missing, local fallbacks keyed by function family + input size are used.
 */

export type GatewayEstimateInputUnit = "chars" | "tokens" | "images" | "seconds" | "segments";

export type GatewayEstimateInputMetrics = {
  /** Prompt / SSML / story character count (tags stripped by caller when needed). */
  chars?: number;
  /** Prompt / completion token hint when known. */
  tokens?: number;
  /** Reference / output image count. */
  images?: number;
  /** Requested video seconds for one clip or page. */
  seconds?: number;
  /** Number of video clips / narrative segments. */
  segments?: number;
};

export type GatewayDurationFormula = {
  baseMs: number;
  perInputUnitMs: number;
  inputUnit: GatewayEstimateInputUnit;
};

/** One row from `POST /v1/system/estimate` (or a local fallback). */
export type GatewayDurationEstimate = {
  functionKey: string;
  provider?: string;
  model?: string;
  profileId?: string;
  sampleCount: number;
  /** Point estimate already conditioned on the request input (when provided). */
  estimatedMs: number;
  minMs?: number;
  maxMs?: number;
  p50Ms?: number;
  p90Ms?: number;
  /** Optional linear model so the client can re-evaluate when input length changes. */
  formula?: GatewayDurationFormula;
  source: "gateway" | "fallback";
};

export type GatewayEstimateRequestItem = {
  /** Caller correlation id (task id). Echoed in the response. */
  id?: string;
  function_key: string;
  provider?: string;
  model?: string;
  profile_id?: string;
  input?: {
    chars?: number;
    tokens?: number;
    images?: number;
    seconds?: number;
    segments?: number;
  };
};

export type GatewayEstimateResponseItem = {
  id?: string;
  function_key: string;
  provider?: string;
  model?: string;
  profile_id?: string;
  sample_count: number;
  estimated_ms: number;
  min_ms?: number;
  max_ms?: number;
  p50_ms?: number;
  p90_ms?: number;
  formula?: {
    base_ms: number;
    per_input_unit_ms: number;
    input_unit: GatewayEstimateInputUnit;
  };
};

export type GatewayEstimateResponse = {
  success: boolean;
  estimates?: GatewayEstimateResponseItem[];
  error?: string;
};

function finiteNonNeg(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

function clampEstimateMs(ms: number, minMs?: number | null, maxMs?: number | null): number {
  let out = Math.max(1_000, Math.round(ms));
  if (typeof minMs === "number" && Number.isFinite(minMs) && minMs > 0) {
    out = Math.max(out, Math.round(minMs));
  }
  if (typeof maxMs === "number" && Number.isFinite(maxMs) && maxMs > 0) {
    out = Math.min(out, Math.round(maxMs));
  }
  return Math.max(1_000, out);
}

function inputUnitValue(
  unit: GatewayEstimateInputUnit,
  metrics?: GatewayEstimateInputMetrics | null,
): number | null {
  if (!metrics) return null;
  if (unit === "chars") return finiteNonNeg(metrics.chars);
  if (unit === "tokens") return finiteNonNeg(metrics.tokens);
  if (unit === "images") return finiteNonNeg(metrics.images);
  if (unit === "seconds") return finiteNonNeg(metrics.seconds);
  if (unit === "segments") return finiteNonNeg(metrics.segments);
  return null;
}

/** Re-apply a gateway formula (or keep the point estimate) for the given input size. */
export function applyGatewayDurationEstimate(
  estimate: Pick<GatewayDurationEstimate, "estimatedMs" | "minMs" | "maxMs" | "formula">,
  metrics?: GatewayEstimateInputMetrics | null,
): number {
  let ms = estimate.estimatedMs;
  if (estimate.formula) {
    const units = inputUnitValue(estimate.formula.inputUnit, metrics);
    if (units != null) {
      ms = estimate.formula.baseMs + estimate.formula.perInputUnitMs * units;
    }
  }
  return clampEstimateMs(ms, estimate.minMs, estimate.maxMs);
}

export function parseGatewayDurationEstimate(
  row: GatewayEstimateResponseItem,
  metrics?: GatewayEstimateInputMetrics | null,
): GatewayDurationEstimate | null {
  const functionKey = typeof row.function_key === "string" ? row.function_key.trim() : "";
  const estimatedMs = finiteNonNeg(row.estimated_ms);
  if (!functionKey || estimatedMs == null) return null;
  const formulaRaw = row.formula;
  const formula = formulaRaw
    && Number.isFinite(formulaRaw.base_ms)
    && Number.isFinite(formulaRaw.per_input_unit_ms)
    && typeof formulaRaw.input_unit === "string"
    ? {
      baseMs: Math.max(0, Math.round(formulaRaw.base_ms)),
      perInputUnitMs: Math.round(formulaRaw.per_input_unit_ms),
      inputUnit: formulaRaw.input_unit as GatewayEstimateInputUnit,
    }
    : undefined;
  const parsed: GatewayDurationEstimate = {
    functionKey,
    sampleCount: Math.max(0, Math.round(finiteNonNeg(row.sample_count) ?? 0)),
    estimatedMs: Math.round(estimatedMs),
    source: "gateway",
    ...(typeof row.provider === "string" && row.provider.trim() ? { provider: row.provider.trim() } : {}),
    ...(typeof row.model === "string" && row.model.trim() ? { model: row.model.trim() } : {}),
    ...(typeof row.profile_id === "string" && row.profile_id.trim() ? { profileId: row.profile_id.trim() } : {}),
    ...(finiteNonNeg(row.min_ms) != null ? { minMs: Math.round(row.min_ms!) } : {}),
    ...(finiteNonNeg(row.max_ms) != null ? { maxMs: Math.round(row.max_ms!) } : {}),
    ...(finiteNonNeg(row.p50_ms) != null ? { p50Ms: Math.round(row.p50_ms!) } : {}),
    ...(finiteNonNeg(row.p90_ms) != null ? { p90Ms: Math.round(row.p90_ms!) } : {}),
    ...(formula ? { formula } : {}),
  };
  return {
    ...parsed,
    estimatedMs: applyGatewayDurationEstimate(parsed, metrics),
  };
}

/** Strip SSML / HTML tags and whitespace for speech length metrics. */
export function spokenCharCount(ssmlOrText?: string | null): number {
  return String(ssmlOrText || "").replace(/<[^>]+>/g, "").replace(/\s+/g, "").length;
}

function functionFamily(functionKey: string): string {
  const key = functionKey.trim().toLowerCase();
  if (key.includes("speech") || key.includes("fish") || key.includes("drama")) return "speech";
  if (key.includes("image-to-video") || key.includes("page-video") || key.includes("video")) return "video";
  if (key.includes("design-sheet") || key.includes("page-image") || key.includes("illustration") || key.includes("image")) {
    return "image";
  }
  if (key.includes("visual-bible")) return "visual-bible";
  if (key.includes("story-text") || key.includes("discussion-1") || key.includes("discussion-2")) return "text";
  return "text";
}

/**
 * Local fallback when the gateway estimate API is unavailable or under-sampled.
 * Tuned to observed storybook / discussion job shapes; not a substitute for DB stats.
 */
export function fallbackDurationEstimateMs(input: {
  functionKey: string;
  metrics?: GatewayEstimateInputMetrics | null;
}): number {
  const family = functionFamily(input.functionKey);
  const metrics = input.metrics || {};
  if (family === "speech") {
    const chars = finiteNonNeg(metrics.chars) ?? 0;
    if (chars <= 0) return 55_000;
    return clampEstimateMs(25_000 + chars * 500, 40_000, 150_000);
  }
  if (family === "video") {
    const segments = Math.max(1, Math.round(finiteNonNeg(metrics.segments) || 1));
    const seconds = finiteNonNeg(metrics.seconds);
    // ~0.75–2.5 min per clip midpoint (same as prior storybook heuristic).
    const perClipMs = Math.round(((0.75 + 2.5) / 2) * 60_000);
    const fromSegments = segments * perClipMs;
    if (seconds != null && seconds > 0) {
      // Rough: provider video often costs ~15–40s wall per output second.
      const fromSeconds = Math.round(seconds * 25_000);
      return clampEstimateMs(Math.max(fromSegments / Math.max(segments, 1), fromSeconds), 30_000, 20 * 60_000);
    }
    return clampEstimateMs(fromSegments, 30_000, 20 * 60_000);
  }
  if (family === "image") {
    const images = Math.max(1, Math.round(finiteNonNeg(metrics.images) || 1));
    return clampEstimateMs(images * 60_000, 20_000, 10 * 60_000);
  }
  if (family === "visual-bible") {
    return clampEstimateMs(2 * 60_000, 60_000, 5 * 60_000);
  }
  const chars = finiteNonNeg(metrics.chars) ?? 0;
  if (chars > 0) {
    return clampEstimateMs(30_000 + chars * 8, 45_000, 8 * 60_000);
  }
  return clampEstimateMs(2 * 60_000, 45_000, 8 * 60_000);
}

/** Prefer gateway stats; otherwise local fallback for the function family. */
export function estimateTaskDurationMs(input: {
  functionKey: string;
  provider?: string | null;
  model?: string | null;
  metrics?: GatewayEstimateInputMetrics | null;
  gatewayEstimate?: GatewayDurationEstimate | null;
}): number {
  if (input.gatewayEstimate && input.gatewayEstimate.sampleCount > 0) {
    return applyGatewayDurationEstimate(input.gatewayEstimate, input.metrics);
  }
  if (input.gatewayEstimate && input.gatewayEstimate.estimatedMs > 0) {
    return applyGatewayDurationEstimate(input.gatewayEstimate, input.metrics);
  }
  return fallbackDurationEstimateMs({
    functionKey: input.functionKey,
    metrics: input.metrics,
  });
}

/** Build the request `input` object from metrics (omit empty keys). */
export function gatewayEstimateInputPayload(
  metrics?: GatewayEstimateInputMetrics | null,
): GatewayEstimateRequestItem["input"] | undefined {
  if (!metrics) return undefined;
  const out: NonNullable<GatewayEstimateRequestItem["input"]> = {};
  const chars = finiteNonNeg(metrics.chars);
  const tokens = finiteNonNeg(metrics.tokens);
  const images = finiteNonNeg(metrics.images);
  const seconds = finiteNonNeg(metrics.seconds);
  const segments = finiteNonNeg(metrics.segments);
  if (chars != null) out.chars = Math.round(chars);
  if (tokens != null) out.tokens = Math.round(tokens);
  if (images != null) out.images = Math.round(images);
  if (seconds != null) out.seconds = Math.round(seconds);
  if (segments != null) out.segments = Math.round(segments);
  return Object.keys(out).length > 0 ? out : undefined;
}
