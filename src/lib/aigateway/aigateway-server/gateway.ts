import "server-only";
import { randomUUID } from "node:crypto";
import { AiGenerationError } from "../aigateway-client/errors";
import { StreamLineBuffer } from "../aigateway-client/stream-line-buffer";
import { parseVerboseDebugLevel } from "../aigateway-client/debugLevel";
import {
  parseGatewayDurationEstimate,
  type GatewayDurationEstimate,
  type GatewayEstimateInputMetrics,
  type GatewayEstimateRequestItem,
  type GatewayEstimateResponse,
  type GatewayEstimateResponseItem,
  gatewayEstimateInputPayload,
} from "../aigateway-client/estimate";
import { openGatewayStreamCall, type GatewayStreamCallSink } from "../gateway-stream-channel";
import { reportSchemaValidationError } from "../schema-error-channel";
import {
  extractOrDescribeGateway,
  type ExtractOrDescribeParams,
} from "./extractOrDescribe";
import {
  DEFAULT_AIGATEWAY_CONFIG_URL,
  DEFAULT_AIGATEWAY_GENERATE_URL,
  defaultOriginFromEnv,
  defaultRedactDebugValue,
  gatewayReadConfigFromEnv,
  headersTimeoutMsFromEnv,
  resolveGatewayEnv,
  resumePrimaryCooldownMsFromEnv,
  streamIdleTimeoutMsFromEnv,
  stripGatewayPathSuffix,
} from "./env";

export { DEFAULT_AIGATEWAY_CONFIG_URL, DEFAULT_AIGATEWAY_GENERATE_URL };

// ============================================================
//  AI Gateway client — server-side only
//  Replaces direct OpenRouter fetch calls with a single helper
//  that routes through the AI Gateway with automatic failover.
//
//  Gateway failover is for transport / unreachable endpoints only.
//  Host-unavailable providers (e.g. ollama on /aigateway) and other
//  profile-chain failures stay on the selected gateway — the gateway
//  tries the next profile; clients must not sticky-failover to secondary.
//
//  The gateway token is read from the server-side system config; never log it.
//  Do not pin profile-id or duplicate gateway system prompts here.
// ============================================================

export interface GatewayMessage {
  role: "user" | "assistant";
  content: string | GatewayContentPart[];
}

export interface GatewayContentPart {
  type: "text" | "image_url";
  text?: string;
  image_url?: { url: string };
}

export interface GatewayFile {
  name: string;
  mime_type: string;
  data_url: string;
  /** "first" or "last" when the video model should pin that frame. */
  role?: "first" | "last";
}

export interface GatewayParams {
  functionKey: string;
  messages: GatewayMessage[];
  stream?: boolean;
  files?: GatewayFile[];
  /** Webpage URLs for ETT extraction (`ett-extraction` / ett-* providers). */
  links?: string[];
  /** Video length in seconds. The gateway clamps it to the selected model's limits. */
  duration?: number;
  /** Pin a single provider profile step. When omitted, the gateway walks profiles itself. */
  profileId?: string;
  /** Merge into the function's response JSON schema `required` list for this call (e.g. JUPAS codes). */
  requiredJsonKeys?: string[];
  /** Optional per-request JSON Schema overlay merged onto the function schema. */
  responseJsonSchema?: Record<string, unknown>;
  expectedOutput?: "text" | "image" | "video" | "any";
  onProgress?: (partial: { text: string; images: string[]; receivedBytes: number; contentBytes: number; thinkingChunk: string; reasoningChunk: string }) => void;
  onTransportProgress?: (progress: GatewayTransportProgress) => void;
  /** Mid-chain clip status from aigateway `video_chain_progress` SSE events. */
  onVideoChainProgress?: (progress: GatewayVideoChainProgress) => void;
  /** Fired as soon as the gateway reports a selected provider/model (headers or SSE event). */
  onProfileSelected?: (profile: { provider?: string; model?: string; profileId?: string }) => void;
  onDiagnostic?: (event: GatewayDiagnosticEvent) => void;
  /** Fired as soon as the gateway reports a response JSON schema mismatch, including mid-retry. */
  onSchemaError?: (message: string) => void;
  reportProgress?: boolean;
  signal?: AbortSignal;
  /** Fired when this client retries the same gateway after a headers/TTFB timeout. */
  onRequestRetry?: (detail: { attempt: number; reason: string }) => void;
}

export type GatewayTransportProgress = {
  receivedBytes: number;
  upstreamReceivedBytes: number | null;
  upstreamAttempt: number | null;
};

/** One gateway duration-chain clip status update (see aigateway video_chain.go). */
export type GatewayVideoChainProgress = {
  clipIndex: number;
  clipTotal: number;
  startSec: number;
  endSec: number;
  phase: string;
  firstFrameSource: string;
  hasLastFrame: boolean;
  lastFrameSource?: string;
  firstFrameThumbnail?: string;
  lastFrameThumbnail?: string;
  /** Original-size first frame (data URL or stored/remote URL). Thumbnails stay separate. */
  firstFrameImage?: string;
  /** Original-size last frame (data URL or stored/remote URL). */
  lastFrameImage?: string;
  /** Finished segment video (data URL). The app stores it and keeps only the path. */
  clipVideo?: string;
  /** Active gateway provider for this clip, when reported by the gateway. */
  provider?: string;
  /** Active gateway model for this clip, when reported by the gateway. */
  model?: string;
  /** Active gateway profile id for this clip, when reported by the gateway. */
  profileId?: string;
  message: string;
};

/** Parse one aigateway `video_chain_progress` SSE payload. Exported for tests. */
export function parseVideoChainProgress(event: Record<string, unknown>): GatewayVideoChainProgress | null {
  if (event.type !== "video_chain_progress") return null;
  const clipIndex = typeof event.clip_index === "number" ? event.clip_index : Number(event.clip_index);
  const clipTotal = typeof event.clip_total === "number" ? event.clip_total : Number(event.clip_total);
  const startSec = typeof event.start_sec === "number" ? event.start_sec : Number(event.start_sec);
  const endSec = typeof event.end_sec === "number" ? event.end_sec : Number(event.end_sec);
  const message = typeof event.message === "string" ? event.message.trim() : "";
  if (
    !Number.isSafeInteger(clipIndex) || clipIndex < 1
    || !Number.isSafeInteger(clipTotal) || clipTotal < 1
    || !Number.isFinite(startSec) || startSec < 0
    || !Number.isFinite(endSec) || endSec < startSec
    || !message
  ) {
    return null;
  }
  const firstFrameThumbnail = typeof event.first_frame_thumbnail === "string"
    && /^data:image\//i.test(event.first_frame_thumbnail.trim())
    ? event.first_frame_thumbnail.trim()
    : undefined;
  const lastFrameThumbnail = typeof event.last_frame_thumbnail === "string"
    && /^data:image\//i.test(event.last_frame_thumbnail.trim())
    ? event.last_frame_thumbnail.trim()
    : undefined;
  const lastFrameSource = typeof event.last_frame_source === "string" && event.last_frame_source.trim()
    ? event.last_frame_source.trim()
    : undefined;
  const frameImage = (keys: string[]) => {
    for (const key of keys) {
      const value = typeof event[key] === "string" ? event[key].trim() : "";
      if (!value) continue;
      if (/^data:image\//i.test(value) || /^https?:\/\//i.test(value) || value.startsWith("/generated/") || value.startsWith("/uploads/")) {
        return value;
      }
    }
    return undefined;
  };
  const firstFrameImage = frameImage(["first_frame_image", "first_frame_url", "first_frame"]);
  const lastFrameImage = frameImage(["last_frame_image", "last_frame_url", "last_frame"]);
  const clipVideoRaw = typeof event.clip_video === "string" ? event.clip_video.trim() : "";
  const clipVideo = /^data:video\/(?:mp4|webm);base64,/i.test(clipVideoRaw) ? clipVideoRaw : undefined;
  const eventProfileId = responseProfileId(event) || undefined;
  const eventProviderModel = responseProviderModel(event);
  return {
    clipIndex,
    clipTotal,
    startSec: Math.round(startSec),
    endSec: Math.round(endSec),
    phase: typeof event.phase === "string" ? event.phase : "",
    firstFrameSource: typeof event.first_frame_source === "string" ? event.first_frame_source : "",
    hasLastFrame: event.has_last_frame === true,
    ...(lastFrameSource ? { lastFrameSource } : {}),
    ...(firstFrameThumbnail ? { firstFrameThumbnail } : {}),
    ...(lastFrameThumbnail ? { lastFrameThumbnail } : {}),
    ...(firstFrameImage ? { firstFrameImage } : {}),
    ...(lastFrameImage ? { lastFrameImage } : {}),
    ...(clipVideo ? { clipVideo } : {}),
    ...(eventProviderModel.provider ? { provider: eventProviderModel.provider } : {}),
    ...(eventProviderModel.model ? { model: eventProviderModel.model } : {}),
    ...(eventProfileId ? { profileId: eventProfileId } : {}),
    message,
  };
}

export type GatewayDiagnosticEvent = {
  stage: "request" | "chunk" | "thinking" | "reasoning" | "response";
  text: string;
  /** Stable server request identity so drawer rows survive and can be deleted. */
  requestId?: string;
  /** Gateway function key represented by this diagnostic row. */
  functionKey?: string;
  timestamp?: string;
};

export type GatewayUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  cost?: number;
  [key: string]: unknown;
};

export interface GatewayResult {
  text: string;
  images: string[];
  videos: string[];
  /**
   * Profile step that produced this response.
   * Prefer the stream/payload winning profile over a request-time header when both exist —
   * function-key chains often set `X-Profile-Provider`/`X-Profile-Model` without `X-Profile-ID`.
   */
  profileId: string | null;
  /** Winning step provider when the gateway reports it (header or payload). */
  provider?: string | null;
  /** Winning step model when the gateway reports it (header or payload). */
  model?: string | null;
  /** Gateway generation id (`X-Generation-Id` / `gen_id`), else the local request id. */
  genId: string;
  /** Token / cost usage from the final gateway event when present. */
  usage?: GatewayUsage | null;
}

type GenerationLog = (stage: string, detail: Record<string, unknown>) => void;

class GatewayApplicationError extends Error {
  readonly failure: Record<string, unknown>;

  constructor(message: string, failure: Record<string, unknown>) {
    super(message);
    this.name = "GatewayApplicationError";
    this.failure = failure;
  }
}

const GENERIC_PROFILE_FAILURE = /^(?:all profiles failed|no eligible profiles)\b/i;

let cachedGatewayDispatcher: unknown | null | undefined;

function gatewayHeadersTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  return headersTimeoutMsFromEnv(env);
}

/**
 * Node's default Undici fetch dispatcher enforces a 300s headersTimeout/bodyTimeout.
 * Keep bodyTimeout disabled so video SSE can run for many minutes after headers.
 * Cap TTFB via AIGATEWAY_HEADERS_TIMEOUT_SEC (default 180) so a hung gateway fails
 * instead of sitting on "Sending request to AI Gateway…" until the job abort.
 */
function gatewayFetchDispatcher(): unknown {
  if (cachedGatewayDispatcher !== undefined) return cachedGatewayDispatcher;
  try {
    const globalDispatcher = (globalThis as Record<symbol, unknown>)[
      Symbol.for("undici.globalDispatcher.1")
    ] as { constructor?: new (options: Record<string, unknown>) => unknown } | undefined;
    const AgentCtor = globalDispatcher?.constructor;
    if (typeof AgentCtor === "function" && AgentCtor.name === "Agent") {
      cachedGatewayDispatcher = new AgentCtor({
        headersTimeout: gatewayHeadersTimeoutMs(),
        bodyTimeout: 0,
        connectTimeout: 30_000,
      });
      return cachedGatewayDispatcher;
    }
  } catch {
    // Non-Node or custom global dispatcher: fall back to default fetch behavior.
  }
  cachedGatewayDispatcher = null;
  return null;
}

function gatewayFetch(url: string, init: RequestInit): Promise<Response> {
  const dispatcher = gatewayFetchDispatcher();
  if (!dispatcher) return fetch(url, init);
  return fetch(url, { ...init, dispatcher } as RequestInit);
}

/** Extract a safe machine error code (e.g. UND_ERR_HEADERS_TIMEOUT, ECONNREFUSED) from Error/.cause. */
function transportErrorCode(err: unknown): string | undefined {
  let current: unknown = err;
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 4 && current != null && !seen.has(current); depth += 1) {
    seen.add(current);
    if (current && typeof current === "object") {
      const code = typeof (current as { code?: unknown }).code === "string"
        ? (current as { code: string }).code.trim()
        : "";
      if (/^[A-Z][A-Z0-9_]{2,63}$/.test(code)) return code;
      current = (current as { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return undefined;
}

function isHeadersTimeoutError(err: unknown): boolean {
  if (transportErrorCode(err) === "UND_ERR_HEADERS_TIMEOUT") return true;
  const msg = formatTransportError(err);
  return /headers timeout|UND_ERR_HEADERS_TIMEOUT/i.test(msg);
}

/** Include nested `.cause` details (e.g. Undici HeadersTimeoutError / ECONNREFUSED). */
function formatTransportError(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 4 && current != null && !seen.has(current); depth += 1) {
    seen.add(current);
    if (current instanceof Error) {
      const rawCode = (current as { code?: unknown }).code;
      const code = typeof rawCode === "string" ? rawCode.trim() : "";
      const label = current.name && current.name !== "Error" && current.name !== "TypeError"
        ? current.name
        : "";
      const msg = (current.message || "").trim();
      const piece = [label, code ? `(${code})` : "", msg].filter(Boolean).join(" ").trim();
      if (piece && !parts.includes(piece)) parts.push(piece);
      current = (current as { cause?: unknown }).cause;
    } else {
      const text = String(current).trim();
      if (text && !parts.includes(text)) parts.push(text);
      break;
    }
  }
  return parts.join(": ") || String(err);
}

function textField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** One profile step, formatted like the gateway's "profile N (provider/model): …" line. */
function profileDetailLine(row: Record<string, unknown>): string {
  const message = textField(row.error);
  if (!message) return "";
  if (/^profile \d+ \(/i.test(message)) return message.length > 400 ? `${message.slice(0, 400)}…` : message;
  const index = typeof row.profile_index === "number" && Number.isFinite(row.profile_index)
    ? Math.trunc(row.profile_index) : 0;
  const provider = textField(row.provider);
  const model = textField(row.model);
  const prefixed = index > 0 && provider && model
    ? `profile ${index} (${provider}/${model}): ${message}`
    : message;
  return prefixed.length > 400 ? `${prefixed.slice(0, 400)}…` : prefixed;
}

/**
 * Prefer a concrete step failure over "All profiles failed".
 * The gateway omits last_error for non-admin callers and keeps the reason in error_details.
 */
function specificGatewayFailureText(body: Record<string, unknown>): string {
  const candidates: string[] = [];
  const lastError = textField(body.last_error);
  const error = textField(body.error);
  if (lastError) candidates.push(lastError);
  if (Array.isArray(body.error_details)) {
    for (const item of body.error_details) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const line = profileDetailLine(item as Record<string, unknown>);
        if (line) candidates.push(line);
      }
    }
  }
  if (error) candidates.push(error);
  return candidates.find(line => !GENERIC_PROFILE_FAILURE.test(line)) || lastError || error;
}

/** Compact failure document for the level-1 error log. Drops payloads and response bodies. */
function compactGatewayFailure(body: Record<string, unknown>): Record<string, unknown> {
  const failure: Record<string, unknown> = {};
  for (const key of ["success", "error", "last_error", "profile_name", "profiles_tried", "steps_tried", "gen_id", "request_id"] as const) {
    const value = body[key];
    if (typeof value === "string" && value.trim()) failure[key] = value.trim().slice(0, 500);
    else if (typeof value === "number" && Number.isFinite(value)) failure[key] = value;
    else if (typeof value === "boolean") failure[key] = value;
  }
  if (Array.isArray(body.error_details)) {
    const details = body.error_details.slice(0, 8).flatMap(item => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const row = item as Record<string, unknown>;
      const compact: Record<string, unknown> = {};
      if (typeof row.profile_index === "number" && Number.isFinite(row.profile_index)) {
        compact.profile_index = Math.trunc(row.profile_index);
      }
      for (const key of ["provider", "model", "error"] as const) {
        const value = textField(row[key]);
        if (value) compact[key] = value.slice(0, 500);
      }
      if (typeof row.status === "number" && Number.isFinite(row.status)) compact.status = row.status;
      return Object.keys(compact).length ? [compact] : [];
    });
    if (details.length) failure.error_details = details;
  }
  return failure;
}

function failingProfileModel(reason: string, failure?: Record<string, unknown>): string | null {
  const details = Array.isArray(failure?.error_details) ? failure.error_details : [];
  for (let i = details.length - 1; i >= 0; i -= 1) {
    const row = details[i];
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const provider = textField(record.provider);
    const model = textField(record.model);
    if (provider && model) return `${provider}/${model}`.slice(0, 256);
  }
  const match = reason.match(/profile \d+ \(([^)\n]{1,200})\)/i);
  return match?.[1]?.trim().slice(0, 256) || null;
}

class GatewayStreamTransportError extends Error {
  readonly receivedBytes: number;
  readonly contentBytes: number;
  readonly transportReason: string;

  constructor(error: unknown, receivedBytes: number, contentBytes: number) {
    const message = error instanceof Error ? error.message : String(error);
    super(message || "Gateway response stream ended unexpectedly.");
    this.name = "GatewayStreamTransportError";
    this.receivedBytes = receivedBytes;
    this.contentBytes = contentBytes;
    this.transportReason = message;
  }
}

function streamIdleTimeoutMs(env: NodeJS.ProcessEnv = process.env, videoChain = false): number {
  return streamIdleTimeoutMsFromEnv(env, videoChain);
}

function consoleLogLevel(stage: string, detail: Record<string, unknown>): number {
  if (stage === "error") return 1;
  if (stage === "endpoint_error") return detail.willFallback === true ? 2 : 1;
  if (
    stage === "endpoint_resume_primary" ||
    stage === "endpoint_sticky_fallback" ||
    (stage === "endpoint_selected" && detail.stickyFallback === true)
  ) {
    return 2;
  }
  if (stage === "stream_chunk") return 5;
  return 3;
}

function shouldEmitConsole(stage: string, detail: Record<string, unknown>): boolean {
  const verbose = parseVerboseDebugLevel(process.env.VERBOSE_DEBUG_LEVEL);
  if (verbose < 1) return false;
  return consoleLogLevel(stage, detail) <= verbose;
}

function diagnosticDebugLevel(stage: string): number {
  if (stage === "chunk" || stage === "thinking" || stage === "reasoning") return 5;
  if (stage === "request" || stage === "response") return 4;
  return 3;
}

export type AiDebugLogger = (stage: string, detail: unknown, level: number) => void;
export type GatewayGenerationContext = { genId: string; requestId: string; debug?: AiDebugLogger };
export type GatewayGenerationRecord = {
  genId: string;
  requestId: string;
  functionKey: string;
  profileId: string | null;
  durationMs: number;
  ok: boolean;
  errorMsg?: string;
  model?: string | null;
  usage?: GatewayUsage | null;
};

function parseGatewayUsage(value: unknown): GatewayUsage | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const out: GatewayUsage = {};
  for (const key of [
    "prompt_tokens",
    "completion_tokens",
    "input_tokens",
    "output_tokens",
    "total_tokens",
    "cost",
  ] as const) {
    const n = Number(record[key]);
    if (Number.isFinite(n) && n >= 0) out[key] = n;
  }
  return Object.keys(out).length > 0 ? out : null;
}
export interface GatewayIntegration {
  readConfig: () => unknown;
  redactDebugValue: (value: unknown, secrets: string[]) => unknown;
  origin?: () => string | undefined;
  createDebugLogger?: (functionKey: string, requestId: ReturnType<typeof randomUUID>, secrets: string[]) => Promise<AiDebugLogger | undefined>;
  trackGeneration?: (context: GatewayGenerationContext) => void;
  /** Persist genId / outcome for every gateway call. Must never throw. */
  recordGeneration?: (entry: GatewayGenerationRecord) => void;
}

type EndpointState = {
  preference: "primary" | "fallback";
  /** In-call only: after falling back, when primary may be tried again (epoch ms). */
  nextPrimaryRetryAt: number | null;
};

/** Cooldown before a sticky-fallback client retries primary. 0 disables auto-resume. */
export function resumePrimaryCooldownMs(env: NodeJS.ProcessEnv = process.env): number {
  return resumePrimaryCooldownMsFromEnv(env);
}

export type GatewayProfileMeta = {
  profileId: string;
  provider: string;
  model: string;
  /** Catalog capability copied into migrate flow JSON when present. */
  maxNumInputImages?: number;
  /** Max seconds per provider clip; gateway chains longer requests. */
  maxOutputVideoDuration?: number;
};

function functionProfiles(config: unknown, functionKey: string): Array<Record<string, unknown>> {
  if (!config || typeof config !== "object" || Array.isArray(config)) return [];
  const functions = (config as { functions?: unknown }).functions;
  if (!Array.isArray(functions)) return [];
  for (const entry of functions) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const definition = (entry as Record<string, unknown>)[functionKey];
    if (!definition || typeof definition !== "object" || Array.isArray(definition)) continue;
    const details = definition as { enabled?: unknown; profiles?: unknown };
    if (details.enabled === false) return [];
    return Array.isArray(details.profiles)
      ? details.profiles.filter((profile): profile is Record<string, unknown> => Boolean(profile) && typeof profile === "object" && !Array.isArray(profile))
      : [];
  }
  return [];
}

function profileIsUsable(profile: Record<string, unknown>, now: number): boolean {
  if (profile.enabled === false) return false;
  if (typeof profile["dt-suspend-until"] === "string" && profile["dt-suspend-until"].trim()) {
    const until = Date.parse(profile["dt-suspend-until"]);
    if (Number.isFinite(until) && until > now) return false;
  }
  return true;
}

function profileMeta(profile: Record<string, unknown>): GatewayProfileMeta | null {
  const profileId = typeof profile["profile-id"] === "string" ? profile["profile-id"].trim() : "";
  const provider = typeof profile.provider === "string" ? profile.provider.trim() : "";
  const model = typeof profile.model === "string" ? profile.model.trim() : "";
  if (!profileId || !provider || !model) return null;
  const maxNumInputImages = Number(profile.max_num_input_images);
  const maxOutputVideoDuration = Number(profile.max_output_video_duration);
  return {
    profileId,
    provider,
    model,
    ...(Number.isFinite(maxNumInputImages) && maxNumInputImages >= 1
      ? { maxNumInputImages: Math.floor(maxNumInputImages) }
      : {}),
    ...(Number.isFinite(maxOutputVideoDuration) && maxOutputVideoDuration >= 1
      ? { maxOutputVideoDuration: Math.floor(maxOutputVideoDuration) }
      : {}),
  };
}

/**
 * Max seconds per provider video clip for a function's first usable profile.
 * Falls back to 5 when the migrate JSON has not been refreshed with catalog caps.
 */
export function resolveFunctionMaxOutputVideoDuration(
  config: unknown,
  functionKey: string,
  profileId?: string | null,
  fallback = 5,
): number {
  const meta = resolveFunctionProfile(config, functionKey, profileId);
  if (meta?.maxOutputVideoDuration && meta.maxOutputVideoDuration >= 1) {
    return meta.maxOutputVideoDuration;
  }
  return fallback;
}

/** Enabled, non-suspended profile IDs for a function key from the local system config. */
export function listFunctionProfileIds(config: unknown, functionKey: string, now = Date.now()): string[] {
  return listUsableFunctionProfiles(config, functionKey, now).map(profile => profile.profileId);
}

/** Enabled, non-suspended provider profiles for a function key. */
export function listUsableFunctionProfiles(config: unknown, functionKey: string, now = Date.now()): GatewayProfileMeta[] {
  return functionProfiles(config, functionKey).flatMap(profile => {
    if (!profileIsUsable(profile, now)) return [];
    const meta = profileMeta(profile);
    return meta ? [meta] : [];
  });
}

/**
 * Resolve provider/model for a gateway response profile.
 * When profileId is missing, uses the first currently usable profile for that function
 * (call-time defaults such as max video duration — not response attribution).
 * When a specific profileId is provided but not found, returns null — never invents
 * the first local profile (that would mis-attribute gateway failover winners).
 */
export function resolveFunctionProfile(
  config: unknown,
  functionKey: string,
  profileId?: string | null,
  now = Date.now(),
): GatewayProfileMeta | null {
  const profiles = functionProfiles(config, functionKey);
  const wanted = typeof profileId === "string" ? profileId.trim() : "";
  if (wanted) {
    for (const profile of profiles) {
      const meta = profileMeta(profile);
      if (meta?.profileId === wanted) return meta;
    }
    return null;
  }
  for (const profile of profiles) {
    if (!profileIsUsable(profile, now)) continue;
    const meta = profileMeta(profile);
    if (meta) return meta;
  }
  return null;
}

/**
 * Match a function profile by provider+model (case-insensitive).
 * Used when the gateway reports the winning step without `X-Profile-ID`.
 */
export function resolveFunctionProfileByProviderModel(
  config: unknown,
  functionKey: string,
  provider?: string | null,
  model?: string | null,
): GatewayProfileMeta | null {
  const wantedProvider = typeof provider === "string" ? provider.trim().toLowerCase() : "";
  const wantedModel = typeof model === "string" ? model.trim().toLowerCase() : "";
  if (!wantedProvider || !wantedModel) return null;
  for (const profile of functionProfiles(config, functionKey)) {
    const meta = profileMeta(profile);
    if (!meta) continue;
    if (meta.provider.toLowerCase() === wantedProvider && meta.model.toLowerCase() === wantedModel) {
      return meta;
    }
  }
  return null;
}

/**
 * Reuse one instance per application. Each call gets its own endpoint state and
 * always starts on primary. A shared sticky preference would race under parallel
 * Magic Generate work (sheets / pages / videos) and could pin later calls on
 * secondary after a reload. Transport failures may still fall back to secondary
 * within that same call only.
 */
export type CreateGatewayClientFromEnvOptions = {
  env?: NodeJS.ProcessEnv;
  functions?: unknown[];
  origin?: () => string | undefined;
  redactDebugValue?: GatewayIntegration["redactDebugValue"];
  createDebugLogger?: GatewayIntegration["createDebugLogger"];
  trackGeneration?: GatewayIntegration["trackGeneration"];
  recordGeneration?: GatewayIntegration["recordGeneration"];
};

/**
 * Initialize from env. Only `AIGATEWAY_SYSTEM_TOKEN` is required;
 * other AIGATEWAY_* keys use defaults from `AIGATEWAY_ENV_DEFAULTS`.
 */
export function createGatewayClientFromEnv(options: CreateGatewayClientFromEnvOptions = {}) {
  const env = options.env ?? process.env;
  resolveGatewayEnv(env); // validate defaults path
  gatewayReadConfigFromEnv(env, { functions: options.functions });
  return createGatewayClient({
    readConfig: () => gatewayReadConfigFromEnv(env, { functions: options.functions }),
    origin: options.origin ?? (() => defaultOriginFromEnv(env)),
    redactDebugValue: options.redactDebugValue ?? defaultRedactDebugValue,
    createDebugLogger: options.createDebugLogger,
    trackGeneration: options.trackGeneration,
    recordGeneration: options.recordGeneration,
  });
}

export function createGatewayClient(integration: GatewayIntegration) {
  function freshEndpointState(): EndpointState {
    return { preference: "primary", nextPrimaryRetryAt: null };
  }
  const generate = (params: GatewayParams) => {
    return generateGateway(params, integration, freshEndpointState());
  };
  return {
    generateGateway: generate,
    /**
     * ETT-others style flow: `text-extraction` first, then `text-description`
     * on empty / no-text / thinking_only / invalid JSON. Same messages/files.
     */
    extractOrDescribeGateway: (params: ExtractOrDescribeParams) => {
      return extractOrDescribeGateway(params, generate);
    },
    /** ffmpeg/ffprobe utilities hosted by aigateway (apps must not spawn them locally). */
    editGatewayVideo: (params: GatewayVideoEditParams) => {
      return editGatewayVideo(params, integration, freshEndpointState());
    },
    /** Fish Audio Drama 3 speech. Host selection stays on the gateway. */
    generateFishDramaSpeech: (params: GatewayFishDramaParams) => {
      return generateFishDramaSpeech(params, integration, freshEndpointState());
    },
    listFunctionProfileIds: (functionKey: string) => listFunctionProfileIds(integration.readConfig(), functionKey),
    listUsableFunctionProfiles: (functionKey: string) => listUsableFunctionProfiles(integration.readConfig(), functionKey),
    resolveFunctionProfile: (functionKey: string, profileId?: string | null) => (
      resolveFunctionProfile(integration.readConfig(), functionKey, profileId)
    ),
    resolveFunctionProfileByProviderModel: (
      functionKey: string,
      provider?: string | null,
      model?: string | null,
    ) => (
      resolveFunctionProfileByProviderModel(integration.readConfig(), functionKey, provider, model)
    ),
    resolveFunctionMaxOutputVideoDuration: (functionKey: string, profileId?: string | null) => (
      resolveFunctionMaxOutputVideoDuration(integration.readConfig(), functionKey, profileId)
    ),
    /**
     * Predict wall duration from gateway `generation_logs` (provider/model/input).
     * Soft-fails to [] when the remote `/v1/system/estimate` route is missing.
     */
    estimateGatewayDuration: (params: GatewayEstimateDurationParams) => (
      estimateGatewayDuration(params, integration, freshEndpointState())
    ),
  };
}

export type GatewayEstimateDurationItem = {
  /** Caller correlation id (usually the floater task id). */
  id?: string;
  functionKey: string;
  provider?: string | null;
  model?: string | null;
  profileId?: string | null;
  metrics?: GatewayEstimateInputMetrics | null;
};

export type GatewayEstimateDurationParams = {
  items: GatewayEstimateDurationItem[];
  signal?: AbortSignal;
};

export type GatewayEstimateDurationResultItem = GatewayDurationEstimate & {
  id?: string;
};

function estimateEndpoints(config: GatewayConfig): { primary: string; secondary: string } {
  const generatePath = resolveGatewayEnv().generatePath;
  const rewrite = (generateUrl: string) => {
    const url = new URL(generateUrl);
    const basePath = stripGatewayPathSuffix(url.pathname.replace(/\/+$/, "") || "", generatePath);
    url.pathname = `${basePath}/v1/system/estimate`;
    return url.toString();
  };
  return {
    primary: rewrite(config.primary),
    secondary: rewrite(config.secondary),
  };
}

function toEstimateRequestItem(item: GatewayEstimateDurationItem): GatewayEstimateRequestItem | null {
  const functionKey = String(item.functionKey || "").trim();
  if (!functionKey) return null;
  const provider = typeof item.provider === "string" ? item.provider.trim() : "";
  const model = typeof item.model === "string" ? item.model.trim() : "";
  const profileId = typeof item.profileId === "string" ? item.profileId.trim() : "";
  const input = gatewayEstimateInputPayload(item.metrics);
  return {
    ...(item.id ? { id: item.id } : {}),
    function_key: functionKey,
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(profileId ? { profile_id: profileId } : {}),
    ...(input ? { input } : {}),
  };
}

async function estimateGatewayDuration(
  params: GatewayEstimateDurationParams,
  integration: GatewayIntegration,
  state: EndpointState,
): Promise<GatewayEstimateDurationResultItem[]> {
  const items = (params.items || []).map(toEstimateRequestItem).filter((row): row is GatewayEstimateRequestItem => Boolean(row));
  if (items.length === 0) return [];

  const config = getGatewayConfig(integration);
  const systemToken = getSystemToken(config);
  const endpoints = estimateEndpoints(config);
  const body = JSON.stringify({
    "system-token": systemToken,
    items,
  });

  const candidates: Array<{ url: string; preference: "primary" | "fallback" }> = [
    { url: endpoints.primary, preference: "primary" },
    { url: endpoints.secondary, preference: "fallback" },
  ];
  if (state.preference === "fallback") candidates.reverse();

  const errors: string[] = [];
  for (const candidate of candidates) {
    try {
      const response = await gatewayFetch(candidate.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body,
        signal: params.signal,
      });
      const text = await response.text();
      // Route not deployed yet — soft-fail so local fallbacks remain usable.
      if (response.status === 404 || response.status === 501) {
        return [];
      }
      let parsed: GatewayEstimateResponse | null = null;
      try {
        parsed = JSON.parse(text) as GatewayEstimateResponse;
      } catch {
        parsed = null;
      }
      if (!response.ok) {
        const detail = parsed?.error || text.slice(0, 300) || `HTTP ${response.status}`;
        errors.push(`${candidate.preference}: ${detail}`);
        if (response.status >= 500 || response.status === 429) {
          state.preference = candidate.preference === "primary" ? "fallback" : state.preference;
          continue;
        }
        return [];
      }
      if (!parsed || parsed.success === false || !Array.isArray(parsed.estimates)) {
        errors.push(`${candidate.preference}: ${parsed?.error || "estimate failed"}`);
        state.preference = candidate.preference === "primary" ? "fallback" : state.preference;
        continue;
      }
      state.preference = candidate.preference;
      const byRequestId = new Map(items.map(item => [item.id || "", item]));
      const out: GatewayEstimateDurationResultItem[] = [];
      for (const row of parsed.estimates as GatewayEstimateResponseItem[]) {
        const request = byRequestId.get(row.id || "") || items.find(item => (
          item.function_key === row.function_key
          && (!row.provider || !item.provider || item.provider === row.provider)
          && (!row.model || !item.model || item.model === row.model)
        ));
        const metrics = params.items.find(item => item.id && item.id === row.id)?.metrics
          ?? params.items.find(item => item.functionKey === row.function_key)?.metrics
          ?? null;
        const parsedRow = parseGatewayDurationEstimate(row, metrics);
        if (!parsedRow) continue;
        out.push({
          ...parsedRow,
          ...(row.id ? { id: row.id } : request?.id ? { id: request.id } : {}),
        });
      }
      return out;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${candidate.preference}: ${message}`);
      state.preference = candidate.preference === "primary" ? "fallback" : state.preference;
    }
  }
  if (errors.length > 0) {
    console.warn(`[AI Gateway] duration estimate unreachable. ${errors.join(" | ")}`);
  }
  return [];
}

export type GatewayVideoEditOp = "concat" | "last_frame" | "extract" | "trim" | "probe";

export type GatewayVideoEditParams = {
  op: GatewayVideoEditOp;
  videos: string[];
  startSeconds?: number;
  durationSeconds?: number;
  fps?: number;
  signal?: AbortSignal;
};

export type GatewayVideoEditResult = {
  success: boolean;
  op: string;
  video_url?: string;
  image_url?: string;
  images?: string[];
  duration_seconds?: number | null;
  size_bytes?: number;
  width?: number;
  height?: number;
  error?: string;
};

function videoEditEndpoints(config: GatewayConfig): { primary: string; secondary: string } {
  const rewrite = (generateUrl: string) => {
    const url = new URL(generateUrl);
    url.pathname = `${url.pathname.replace(/\/+$/, "").replace(/\/v1\/system\/generate$/, "")}/v1/system/video/edit`;
    return url.toString();
  };
  return {
    primary: rewrite(config.primary),
    secondary: rewrite(config.secondary),
  };
}

async function editGatewayVideo(
  params: GatewayVideoEditParams,
  integration: GatewayIntegration,
  state: EndpointState,
): Promise<GatewayVideoEditResult> {
  const config = getGatewayConfig(integration);
  const systemToken = getSystemToken(config);
  const endpoints = videoEditEndpoints(config);
  const body = JSON.stringify({
    "system-token": systemToken,
    op: params.op,
    videos: params.videos,
    ...(typeof params.startSeconds === "number" ? { start_seconds: params.startSeconds } : {}),
    ...(typeof params.durationSeconds === "number" ? { duration_seconds: params.durationSeconds } : {}),
    ...(typeof params.fps === "number" ? { fps: params.fps } : {}),
  });

  const candidates: Array<{ url: string; preference: "primary" | "fallback" }> = [
    { url: endpoints.primary, preference: "primary" },
    { url: endpoints.secondary, preference: "fallback" },
  ];
  if (state.preference === "fallback") candidates.reverse();

  const errors: string[] = [];
  for (const candidate of candidates) {
    try {
      const response = await gatewayFetch(candidate.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body,
        signal: params.signal,
      });
      const text = await response.text();
      let parsed: GatewayVideoEditResult | null = null;
      try {
        parsed = JSON.parse(text) as GatewayVideoEditResult;
      } catch {
        parsed = null;
      }
      if (!response.ok) {
        const detail = parsed?.error || text.slice(0, 300) || `HTTP ${response.status}`;
        errors.push(`${candidate.preference}: ${detail}`);
        if (response.status >= 500 || response.status === 429) {
          state.preference = candidate.preference === "primary" ? "fallback" : state.preference;
          continue;
        }
        throw new Error(detail);
      }
      if (!parsed || parsed.success === false) {
        throw new Error(parsed?.error || "Video edit failed.");
      }
      state.preference = candidate.preference;
      return parsed;
    } catch (error) {
      if (error instanceof Error && /Video edit failed|duration_seconds|requires|too short|unsupported op/i.test(error.message)) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${candidate.preference}: ${message}`);
      state.preference = candidate.preference === "primary" ? "fallback" : state.preference;
    }
  }
  throw new Error(`AI Gateway video edit unreachable. ${errors.join(" | ")}`);
}

export type GatewayFishDramaParams = {
  text: string;
  language?: "english" | "mandarin" | "cantonese";
  /** AI Gateway function key (defaults to `inquiry-storybook-6-page-speech`). */
  functionKey?: string;
  /** Pin one usable speech profile so parallel jobs can use different providers. */
  profileId?: string;
  signal?: AbortSignal;
};

export type GatewayFishDramaResult = {
  success: boolean;
  provider?: string;
  model?: string;
  language?: string;
  elapsed_ms?: number;
  audios?: string[];
  usage?: GatewayUsage | null;
  cost_usd?: number;
  error?: string;
};

const FISH_SPEECH_FUNCTION_KEY = "inquiry-storybook-6-page-speech";

/** Pull the first audio data URL out of a /v1/system/generate envelope. */
function findAudioDataUrl(value: unknown, seen = new Set<unknown>()): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    const direct = trimmed.match(/^data:(audio\/[^;,]+)(?:;[^,]*)?;base64,([a-z0-9+/_=-]+)$/i);
    if (direct) return `data:${direct[1].toLowerCase()};base64,${direct[2]}`;
    const embedded = trimmed.match(/data:(audio\/[^;,]+)(?:;[^,]*)?;base64,([a-z0-9+/_=-]+)/i);
    if (embedded) return `data:${embedded[1].toLowerCase()};base64,${embedded[2]}`;
    if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && !seen.has(value)) {
      seen.add(value);
      try {
        return findAudioDataUrl(JSON.parse(trimmed), seen);
      } catch {
        return null;
      }
    }
    return null;
  }
  if (!value || typeof value !== "object" || seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findAudioDataUrl(item, seen);
      if (found) return found;
    }
    return null;
  }
  const record = value as Record<string, unknown>;
  const mime = String(record.mimeType || record.mime_type || record.mime || record.contentType || record.content_type || "");
  const data = record.data || record.b64_json || record.base64 || record.audio_base64;
  if (mime.startsWith("audio/") && typeof data === "string" && data.trim()) {
    if (data.trim().startsWith("data:")) return findAudioDataUrl(data, seen);
    return `data:${mime.toLowerCase()};base64,${data.replace(/\s+/g, "")}`;
  }
  for (const child of Object.values(record)) {
    const found = findAudioDataUrl(child, seen);
    if (found) return found;
  }
  return null;
}

async function generateFishDramaSpeech(
  params: GatewayFishDramaParams,
  integration: GatewayIntegration,
  state: EndpointState,
): Promise<GatewayFishDramaResult> {
  const config = getGatewayConfig(integration);
  const systemToken = getSystemToken(config);
  const functionKey = (params.functionKey || "").trim() || FISH_SPEECH_FUNCTION_KEY;
  const streamSink = openGatewayStreamCall(functionKey, randomUUID());
  streamSink?.note("Waiting for Fish Drama 3…");
  const requestBody: Record<string, unknown> = {
    "system-token": systemToken,
    "function-key": functionKey,
    messages: [{ role: "user", content: params.text }],
    stream: true,
    report_progress: true,
  };
  const profileId = typeof params.profileId === "string" ? params.profileId.trim() : "";
  if (profileId) requestBody["profile-id"] = profileId;
  const body = JSON.stringify(requestBody);
  const candidates: Array<{ url: string; preference: "primary" | "fallback" }> = [
    { url: config.primary, preference: "primary" },
    { url: config.secondary, preference: "fallback" },
  ];
  if (state.preference === "fallback") candidates.reverse();
  const errors: string[] = [];
  for (const candidate of candidates) {
    try {
      const response = await gatewayFetch(candidate.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream, application/json" },
        body,
        signal: params.signal,
      });
      if (!response.ok) {
        const text = await response.text();
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
          parsed = null;
        }
        const detail = (typeof parsed?.error === "string" && parsed.error)
          || text.slice(0, 300)
          || `HTTP ${response.status}`;
        errors.push(`${candidate.preference}: ${detail}`);
        const unrouted = response.status === 404
          || (response.status === 400 && /Missing provider/i.test(detail));
        if (response.status >= 500 || response.status === 429 || unrouted) {
          state.preference = candidate.preference === "primary" ? "fallback" : state.preference;
          continue;
        }
        throw new Error(detail);
      }

      let text = "";
      let parsed: Record<string, unknown> | null = null;
      const contentType = response.headers.get("content-type") ?? "";
      if (/text\/event-stream|application\/(?:x-)?ndjson/i.test(contentType) && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        const handleStreamLine = (rawLine: string) => {
          const trimmed = rawLine.trim();
          if (!trimmed || trimmed.startsWith(":")) return;
          const payloadText = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
          if (!payloadText || payloadText === "[DONE]") return;
          let event: Record<string, unknown> | null = null;
          try {
            event = JSON.parse(payloadText) as Record<string, unknown>;
          } catch {
            return;
          }
          if (!event || typeof event !== "object" || Array.isArray(event)) return;
          if (event.type === "fish_progress") {
            if (typeof event.message === "string" && event.message.trim()) {
              streamSink?.note(event.message.trim());
            }
            return;
          }
          if (event.type === "heartbeat" || event.type === "upstream_progress") {
            return;
          }
          if (event.done === true || event.error || event.success === false || findAudioDataUrl(event)) {
            parsed = event;
            text = payloadText;
          }
        };
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? "";
            for (const line of lines) handleStreamLine(line);
          }
          buffer += decoder.decode();
          if (buffer.trim()) handleStreamLine(buffer);
        } finally {
          reader.releaseLock();
        }
      } else {
        text = await response.text();
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
          parsed = null;
        }
      }
      if (parsed?.error || parsed?.success === false) {
        state.preference = candidate.preference;
        throw new GatewayApplicationError(
          specificGatewayFailureText(parsed) || (typeof parsed.error === "string" ? parsed.error : "Fish Drama 3 returned no audio."),
          compactGatewayFailure(parsed),
        );
      }
      const audio = findAudioDataUrl(parsed) || findAudioDataUrl(text);
      if (!audio) {
        throw new Error("Fish Drama 3 returned no audio.");
      }
      state.preference = candidate.preference;
      const elapsed = typeof parsed?.elapsed_ms === "number" ? parsed.elapsed_ms : undefined;
      const nestedData = parsed?.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)
        ? (parsed.data as Record<string, unknown>)
        : null;
      const usage = parseGatewayUsage(parsed?.usage) ?? parseGatewayUsage(nestedData?.usage);
      const rawCost = Number(parsed?.cost_usd ?? parsed?.cost ?? nestedData?.cost_usd ?? nestedData?.cost ?? usage?.cost);
      const costUsd = Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : undefined;
      return {
        success: true,
        provider: typeof parsed?.provider === "string" ? parsed.provider : "fish",
        model: typeof parsed?.model === "string" ? parsed.model : "fishaudio/drama-3",
        language: params.language,
        ...(elapsed !== undefined ? { elapsed_ms: elapsed } : {}),
        ...(usage ? { usage } : {}),
        ...(costUsd !== undefined ? { cost_usd: costUsd } : {}),
        audios: [audio],
      };
    } catch (error) {
      if (error instanceof GatewayApplicationError) {
        throw error;
      }
      if (error instanceof Error && /Fish Drama 3 returned no audio|text is required|text is too large/i.test(error.message)) {
        throw error;
      }
      const message = formatTransportError(error);
      errors.push(`${candidate.preference}: ${message}`);
      state.preference = candidate.preference === "primary" ? "fallback" : state.preference;
    }
  }
  throw new Error(`AI Gateway Fish Drama speech unreachable. ${errors.join(" | ")}`);
}

class GatewayConfigurationError extends Error {
  constructor(variable: string, issue = "is missing") {
    super(`AI Gateway is not configured: ${variable} ${issue}. Ask an administrator to configure the server settings and restart the application.`);
    this.name = "GatewayConfigurationError";
  }
}

type GatewayConfig = { primary: string; secondary: string; systemToken?: unknown };

function getGatewayConfig(integration: GatewayIntegration): GatewayConfig {
  let config: unknown;
  try {
    config = integration.readConfig();
  } catch {
    throw new GatewayConfigurationError("AIGATEWAY configuration", "could not be read");
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new GatewayConfigurationError("AIGATEWAY configuration", "must contain an object");
  }
  const settings = config as Record<string, unknown>;
  function endpoint(key: "primary-gateway" | "secondary-gateway"): string {
    const value = settings[key];
    if (typeof value !== "string" || !value.trim()) throw new GatewayConfigurationError(key);
    try {
      const trimmed = value.trim();
      const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
      const rawOrigin = integration.origin?.()?.trim();
      const rootOrigin = rawOrigin ? new URL(rawOrigin).origin : undefined;
      const normalized = !hasScheme && trimmed && !trimmed.startsWith("/") && !trimmed.startsWith("//")
        ? `/${trimmed}`
        : trimmed;
      const url = new URL(normalized, rootOrigin);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new Error("Invalid endpoint");
      }
      const generatePath = resolveGatewayEnv().generatePath;
      const basePath = stripGatewayPathSuffix(url.pathname.replace(/\/+$/, "") || "", generatePath);
      url.pathname = `${basePath}${generatePath}`;
      return url.toString();
    } catch {
      throw new GatewayConfigurationError(key, "is not a valid gateway URL (relative paths require CLIENT_URL or NEXTAUTH_URL)");
    }
  }
  return {
    primary: endpoint("primary-gateway"),
    secondary: endpoint("secondary-gateway"),
    systemToken: settings["system-token"],
  };
}

function getSystemToken(config: GatewayConfig): string {
  if (typeof config.systemToken !== "string" || !config.systemToken.trim()) {
    throw new GatewayConfigurationError("system-token");
  }
  return config.systemToken.trim();
}

/** True when the body is an aigateway application/profile failure (not transport). */
function isGatewayApplicationFailureBody(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const body = parsed as Record<string, unknown>;
    const error = typeof body.error === "string" ? body.error : "";
    const lastError = typeof body.last_error === "string" ? body.last_error : "";
    const combined = `${error}\n${lastError}`;
    if (body.success === false) return true;
    if (typeof body.steps_tried === "number") return true;
    if (/all profile steps failed/i.test(combined)) return true;
    if (/not available on this gateway host/i.test(combined)) return true;
    if (/is suspended until/i.test(combined)) return true;
    if (/functional profile key is not defined/i.test(combined)) return true;
    return false;
  } catch {
    return false;
  }
}

async function fetchWithFallback(
  body: string,
  log: GenerationLog,
  endpoints: { primary: string; secondary: string },
  state: EndpointState,
  observe: (detail: unknown) => void,
  signal?: AbortSignal,
  debug?: AiDebugLogger,
  diagnostic?: DiagnosticPublisher,
  onFailedResponseBytes?: (bytes: number) => void,
  skipHeadersTimeoutFailover = false,
): Promise<Response> {
  const { primary, secondary } = endpoints;
  const now = Date.now();
  if (
    state.preference === "fallback" &&
    state.nextPrimaryRetryAt != null &&
    now >= state.nextPrimaryRetryAt
  ) {
    log("endpoint_resume_primary", {
      nextPrimaryRetryAt: state.nextPrimaryRetryAt,
      cooldownMs: resumePrimaryCooldownMs(),
      primary,
      secondary,
    });
    state.preference = "primary";
    state.nextPrimaryRetryAt = null;
  } else if (state.preference === "fallback") {
    log("endpoint_sticky_fallback", {
      preference: state.preference,
      nextPrimaryRetryAt: state.nextPrimaryRetryAt,
      msUntilPrimaryRetry:
        state.nextPrimaryRetryAt != null ? Math.max(0, state.nextPrimaryRetryAt - now) : null,
      primary,
      secondary,
    });
  }

  const candidates: Array<{ url: string; preference: "primary" | "fallback" }> = [
    { url: primary, preference: "primary" },
    { url: secondary, preference: "fallback" },
  ];
  if (state.preference === "fallback") candidates.reverse();

  const errors: string[] = [];
  let primaryTransportFailed = false;
  for (const [index, candidate] of candidates.entries()) {
    const started = Date.now();
    const attempt = { endpoint: candidate.url, preference: candidate.preference, attempt: index + 1 };
    // Attach the exact URL of this attempt so the gateway can see which endpoint was called.
    const attemptPayload = { ...JSON.parse(body), "gateway-url": candidate.url };
    const attemptBody = JSON.stringify(attemptPayload);
    log("endpoint_start", { ...attempt, requestBytes: Buffer.byteLength(attemptBody, "utf8") });
    try {
      // Publish after gateway-url is attached — this is what the debug sidebar renders.
      diagnostic?.("request", attemptPayload);
      debug?.("request", {
        ...attempt,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        payload: attemptPayload,
      }, 4);
      if (debug) {
        // Give the authenticated live drawer stream an event-loop turn to
        // publish the request block before the upstream network call starts.
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      const response = await gatewayFetch(candidate.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: attemptBody,
        signal,
      });
      observe({ headers: Object.fromEntries(response.headers.entries()) });
      log("endpoint_response", {
        ...attempt,
        durationMs: Date.now() - started,
        status: response.status,
        contentType: response.headers.get("content-type")?.split(";")[0] ?? null,
        upstreamRequestId: response.headers.get("x-request-id")?.replace(/[^a-zA-Z0-9._:-]/g, "").slice(0, 128) ?? null,
      });
      debug?.("response headers", {
        ...attempt,
        durationMs: Date.now() - started,
        status: response.status,
        statusText: response.statusText,
        headers: Object.fromEntries(response.headers.entries()),
      }, 3);
      if (!response.ok) {
        let text = "";
        const reader = response.body?.getReader();
        const decoder = new TextDecoder();
        try {
          if (reader) {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              onFailedResponseBytes?.(value.byteLength);
              text += decoder.decode(value, { stream: true });
            }
            text += decoder.decode();
          }
        } finally {
          reader?.releaseLock();
          observe({ body: text });
          debug?.("full response", { endpoint: candidate.url, body: text }, 4);
          diagnostic?.("response", { endpoint: candidate.url, status: response.status, body: text });
        }
        // Profile-chain / host-policy failures mean this gateway is up; do not
        // sticky-failover to secondary (ollama unavailable on /aigateway is expected).
        if (isGatewayApplicationFailureBody(text)) {
          state.preference = candidate.preference;
          if (candidate.preference === "primary") state.nextPrimaryRetryAt = null;
          log("endpoint_selected", { ...attempt, applicationFailure: true, upstreamStatus: response.status });
          return new Response(text, {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        throw new Error(`HTTP ${response.status}: ${text.slice(0, 400)}`);
      }
      state.preference = candidate.preference;
      if (candidate.preference === "primary") {
        state.nextPrimaryRetryAt = null;
      } else if (primaryTransportFailed) {
        const cooldownMs = resumePrimaryCooldownMs();
        state.nextPrimaryRetryAt = cooldownMs > 0 ? Date.now() + cooldownMs : null;
      }
      log("endpoint_selected", {
        ...attempt,
        nextPrimaryRetryAt: state.nextPrimaryRetryAt,
        stickyFallback: candidate.preference === "fallback" && primaryTransportFailed,
        primary,
        secondary,
      });
      return response;
    } catch (err: unknown) {
      if (candidate.preference === "primary") primaryTransportFailed = true;
      const errorDetail = formatTransportError(err);
      const errorCode = transportErrorCode(err);
      const headersTimeoutNoFailover = skipHeadersTimeoutFailover && isHeadersTimeoutError(err);
      log("endpoint_error", {
        ...attempt,
        durationMs: Date.now() - started,
        reason: describeGatewayError(err),
        ...(errorCode ? { errorCode } : {}),
        aborted: signal?.aborted ?? false,
        willFallback: !signal?.aborted && !headersTimeoutNoFailover && index < candidates.length - 1,
        primary,
        secondary,
      });
      debug?.("endpoint error", { endpoint: candidate.url, message: errorDetail, aborted: signal?.aborted ?? false }, 1);
      if (signal?.aborted || headersTimeoutNoFailover) throw err;
      errors.push(`${candidate.url}: ${errorDetail}`);
    }
  }
  throw new Error(`Both AIGateway endpoints failed. ${errors.join("; ")}`);
}

function addMedia(target: Set<string>, value: unknown, label: string) {
  if (!Array.isArray(value)) return;
  for (const item of value) {
    if (typeof item !== "string") throw new Error(`Invalid ${label} in gateway response.`);
    if (item) target.add(item);
  }
}

/** Text of a gateway schema-mismatch notice or terminal schema failure. Null for other events. */
export function schemaValidationErrorText(event: unknown): string | null {
  if (!event || typeof event !== "object" || Array.isArray(event)) return null;
  const record = event as Record<string, unknown>;
  if (record.type === "schema_validation_error") {
    const error = typeof record.error === "string" ? record.error.trim() : "";
    return error || null;
  }
  const error = typeof record.error === "string" ? record.error.trim() : "";
  const lastError = typeof record.last_error === "string" ? record.last_error.trim() : "";
  const message = lastError || error;
  if (/does not match the schema|schema validation failed/i.test(message)) return message;
  return null;
}

/**
 * Mid-stream schema retries are not final. Keep them out of the UI until the
 * gateway finishes the attempt (success or terminal failure).
 */
export function isStreamingSchemaRetryNotice(event: unknown, message: string): boolean {
  if (/\sRetrying\.?$/i.test(message)) return true;
  if (!event || typeof event !== "object" || Array.isArray(event)) return false;
  const record = event as Record<string, unknown>;
  if (record.retrying === true) return true;
  if (record.type === "schema_validation_error" && record.done !== true && record.success !== false) {
    return true;
  }
  return false;
}

function publishSchemaValidationError(message: string, onSchemaError?: (message: string) => void) {
  onSchemaError?.(message);
  reportSchemaValidationError(message);
}

function consumeEvent(
  event: unknown,
  text: { value: string },
  images: Set<string>,
  videos: Set<string>
): void {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    throw new Error("Invalid gateway response.");
  }
  const ev = event as Record<string, unknown>;
  if (ev.error || ev.success === false) {
    const specific = specificGatewayFailureText(ev);
    const message = specific ? JSON.stringify(specific) : JSON.stringify(ev.last_error ?? ev.error ?? ev);
    throw new GatewayApplicationError(message, compactGatewayFailure(ev));
  }
  if (typeof ev.full_response === "string") text.value = ev.full_response;
  else if (typeof ev.chunk === "string") text.value += ev.chunk;
  else if (typeof ev.response === "string") {
    if (ev.done === false) text.value += ev.response;
    else text.value = ev.response;
  } else {
    const bufferedText = providerResponseText(ev);
    if (bufferedText) text.value = bufferedText;
  }

  addMedia(images, ev.images, "image");
  addMedia(videos, ev.videos, "video");
  // Comet/MiniMax buffered JSON also exposes the finished clip as video_url.
  if (typeof ev.video_url === "string" && ev.video_url.trim()) videos.add(ev.video_url.trim());
  // Buffered providers may return image references inside their native envelopes.
  for (const key of ["candidates", "choices", "data", "output", "outputs", "result"]) {
    collectProviderImages(ev[key], images, key === "data");
  }
}

function providerPartsText(value: unknown, kind: "answer" | "thinking" | "reasoning"): string {
  if (!Array.isArray(value)) return "";
  let text = "";
  const parts: unknown[] = value;
  for (const part of parts) {
    if (!part || typeof part !== "object" || !("text" in part) || typeof part.text !== "string") continue;
    const type = "type" in part ? String(part.type) : "";
    const partKind = ["reasoning", "reasoning_text"].includes(type) ? "reasoning"
      : "thought" in part && part.thought === true || type === "thinking" ? "thinking"
      : "answer";
    if (partKind === kind) text += part.text;
  }
  return text;
}

function providerMessageText(value: unknown): string {
  if (!isRecord(value)) return "";
  if (typeof value.content === "string") return value.content;
  return providerPartsText(value.content, "answer");
}

function providerResponseText(event: Record<string, unknown>): string {
  if (Array.isArray(event.choices)) {
    const choices: unknown[] = event.choices;
    for (const choice of choices) {
      if (!choice || typeof choice !== "object" || !("message" in choice)) continue;
      const text = providerMessageText(choice.message);
      if (text) return text;
    }
  }
  if (Array.isArray(event.candidates)) {
    let text = "";
    const candidates: unknown[] = event.candidates;
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== "object" || !("content" in candidate)) continue;
      const content = candidate.content;
      if (content && typeof content === "object" && "parts" in content) text += providerPartsText(content.parts, "answer");
    }
    return text;
  }
  const messageText = providerMessageText(event.message);
  if (messageText) return messageText;
  // OpenAI Responses API (e.g. gpt-*-codex via /v1/responses): text lives in
  // output_text or output[].content[].text. /v1/system/generate returns that
  // raw object for completion-only models — no chunk/full_response wrapper.
  if (typeof event.output_text === "string" && event.output_text) return event.output_text;
  if (Array.isArray(event.output)) {
    let text = "";
    for (const item of event.output) text += providerMessageText(item);
    if (text) return text;
  }
  if (isRecord(event.output)) {
    const outputText = providerMessageText(event.output.message) || providerMessageText(event.output);
    if (outputText) return outputText;
  }
  return "";
}

function diagnosticText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(diagnosticText).join("");
  if (!isRecord(value)) return "";
  for (const key of ["text", "summary", "content"]) {
    const text = diagnosticText(value[key]);
    if (text) return text;
  }
  return "";
}

function firstDiagnosticText(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const text = diagnosticText(record[key]);
    if (text) return text;
  }
  return "";
}

function providerDiagnosticValues(event: unknown): { thinking: string; reasoning: string } {
  if (!event || typeof event !== "object" || Array.isArray(event)) return { thinking: "", reasoning: "" };
  const data = event as Record<string, unknown>;
  let thinking = firstDiagnosticText(data, ["thinking"]);
  let reasoning = firstDiagnosticText(data, ["reasoning", "reasoning_content", "reasoningContent", "reasoning_details"]);
  const addMessage = (message: unknown) => {
    if (!isRecord(message)) return;
    thinking += firstDiagnosticText(message, ["thinking"]) + providerPartsText(message.content, "thinking");
    reasoning += firstDiagnosticText(message, ["reasoning", "reasoning_content", "reasoningContent", "reasoning_details"]) +
      providerPartsText(message.content, "reasoning");
  };
  addMessage(data.message);
  if (isRecord(data.output)) addMessage(data.output.message);
  if (Array.isArray(data.candidates)) {
    const candidates: unknown[] = data.candidates;
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== "object" || !("content" in candidate)) continue;
      const content = candidate.content;
      if (content && typeof content === "object" && "parts" in content) {
        thinking += providerPartsText(content.parts, "thinking");
        reasoning += providerPartsText(content.parts, "reasoning");
      }
    }
  }
  if (Array.isArray(data.choices)) {
    const choices: unknown[] = data.choices;
    for (const choice of choices) {
      if (!choice || typeof choice !== "object" || !("message" in choice)) continue;
      addMessage(choice.message);
    }
  }
  return { thinking, reasoning };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function collectProviderImages(value: unknown, images: Set<string>, imageContext = false): void {
  if (typeof value === "string") {
    if (/^data:image\//i.test(value) || imageContext && /^https?:\/\//i.test(value)) images.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectProviderImages(item, images, imageContext);
    return;
  }
  if (!value || typeof value !== "object") return;
  const entry = value as Record<string, unknown>;
  if (entry.thought === true) return;
  const mime = entry.mimeType ?? entry.mime_type;
  if (typeof mime === "string" && /^image\/[a-z0-9.+-]+$/i.test(mime) &&
    typeof entry.data === "string" && entry.data.trim()) {
    images.add(`data:${mime};base64,${entry.data.replace(/\s+/g, "")}`);
  }
  if (typeof entry.b64_json === "string" && entry.b64_json.trim()) {
    images.add(`data:image/png;base64,${entry.b64_json.replace(/\s+/g, "")}`);
  }
  for (const key of ["image", "image_url", "images", "inlineData", "inline_data"]) {
    collectProviderImages(entry[key], images, true);
  }
  for (const key of ["url", "content", "parts", "message", "delta", "output", "outputs", "result"]) {
    collectProviderImages(entry[key], images, imageContext);
  }
}

function streamChunkValues(event: unknown): { chunk: string; thinkingChunk: string; reasoningChunk: string } {
  if (!event || typeof event !== "object" || Array.isArray(event)) return { chunk: "", thinkingChunk: "", reasoningChunk: "" };
  const ev = event as Record<string, unknown>;
  const reasoningChunk = typeof ev.reasoning_chunk === "string" ? ev.reasoning_chunk : "";
  return {
    chunk: typeof ev.chunk === "string" ? ev.chunk : "",
    thinkingChunk: typeof ev.thinking_chunk === "string" ? ev.thinking_chunk : reasoningChunk,
    reasoningChunk,
  };
}

type DiagnosticPublisher = (stage: GatewayDiagnosticEvent["stage"], value: unknown) => void;

function sanitizeProfileToken(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9._:-]/g, "").slice(0, 128);
}

function responseProfileId(value: unknown): string | null {
  if (!isRecord(value)) return null;
  for (const [key, candidate] of Object.entries(value)) {
    const normalizedKey = key.toLowerCase().replaceAll("_", "-");
    if (
      ["profile-id", "profileid", "x-profile-id"].includes(normalizedKey)
      && typeof candidate === "string"
    ) {
      const profileId = sanitizeProfileToken(candidate);
      if (profileId) return profileId;
    }
    if (normalizedKey === "profile" && isRecord(candidate)) {
      const nested = responseProfileId(candidate);
      if (nested) return nested;
      if (typeof candidate.id === "string") {
        const profileId = sanitizeProfileToken(candidate.id);
        if (profileId) return profileId;
      }
    }
    if (
      ["headers", "metadata", "result", "generation"].includes(normalizedKey)
      && isRecord(candidate)
    ) {
      const nested = responseProfileId(candidate);
      if (nested) return nested;
    }
  }
  return null;
}

/** Winning provider/model from a gateway JSON/SSE payload (top-level or nested). */
function responseProviderModel(value: unknown): { provider: string | null; model: string | null } {
  if (!isRecord(value)) return { provider: null, model: null };
  let provider: string | null = null;
  let model: string | null = null;
  for (const [key, candidate] of Object.entries(value)) {
    const normalizedKey = key.toLowerCase().replaceAll("_", "-");
    if (
      ["provider", "profile-provider", "x-profile-provider"].includes(normalizedKey)
      && typeof candidate === "string"
      && candidate.trim()
    ) {
      provider = candidate.trim().slice(0, 128);
    }
    if (
      ["model", "profile-model", "x-profile-model"].includes(normalizedKey)
      && typeof candidate === "string"
      && candidate.trim()
    ) {
      model = candidate.trim().slice(0, 256);
    }
    if (
      ["headers", "metadata", "result", "generation", "profile"].includes(normalizedKey)
      && isRecord(candidate)
    ) {
      const nested = responseProviderModel(candidate);
      provider = nested.provider ?? provider;
      model = nested.model ?? model;
    }
  }
  return { provider, model };
}

function headerToken(response: Response, name: string, maxLen: number): string | null {
  const raw = response.headers.get(name);
  if (!raw) return null;
  const value = raw.trim().slice(0, maxLen);
  return value || null;
}

/**
 * Prefer the stream/payload winning profile over request-time headers.
 * Function-key chains set provider/model for the successful step but often omit
 * X-Profile-ID; never invent the function's first local profile for attribution.
 * When provider+model are present, prefer them over a possibly-stale early profile-id
 * from a failed chain attempt — including when they are absent from local migrate config.
 */
function resolveWinningProfile(params: {
  config: unknown;
  functionKey: string;
  headerProfileId: string | null;
  payloadProfileId: string | null;
  headerProvider: string | null;
  headerModel: string | null;
  payloadProvider: string | null;
  payloadModel: string | null;
  requestProfileId?: string | null;
}): { profileId: string | null; provider: string | null; model: string | null } {
  const provider = params.payloadProvider || params.headerProvider || null;
  const model = params.payloadModel || params.headerModel || null;
  const byId = params.payloadProfileId
    || params.headerProfileId
    || (typeof params.requestProfileId === "string" && params.requestProfileId.trim()
      ? params.requestProfileId.trim()
      : null);
  const byProviderModel = resolveFunctionProfileByProviderModel(
    params.config,
    params.functionKey,
    provider,
    model,
  );
  if (byProviderModel) {
    return {
      profileId: byProviderModel.profileId,
      provider: byProviderModel.provider,
      model: byProviderModel.model,
    };
  }
  // Keep gateway-reported provider/model even when local config has no matching row
  // (e.g. live aigateway added laozhang after this app's migrate snapshot).
  if (provider && model) {
    return { profileId: byId, provider, model };
  }
  if (byId) {
    const resolved = resolveFunctionProfile(params.config, params.functionKey, byId);
    return {
      profileId: resolved?.profileId || byId,
      provider: provider || resolved?.provider || null,
      model: model || resolved?.model || null,
    };
  }
  if (model && !provider) {
    const wantedModel = model.trim().toLowerCase();
    for (const profile of functionProfiles(params.config, params.functionKey)) {
      const meta = profileMeta(profile);
      if (meta && meta.model.toLowerCase() === wantedModel) {
        return {
          profileId: meta.profileId,
          provider: meta.provider,
          model: meta.model,
        };
      }
    }
  }
  return { profileId: null, provider, model };
}

async function readStream(
  response: Response,
  text: { value: string },
  images: Set<string>,
  videos: Set<string>,
  observe: (detail: unknown) => void,
  log: GenerationLog,
  onProgress?: GatewayParams["onProgress"],
  onTransportProgress?: GatewayParams["onTransportProgress"],
  onVideoChainProgress?: GatewayParams["onVideoChainProgress"],
  onSchemaError?: GatewayParams["onSchemaError"],
  diagnostic?: DiagnosticPublisher,
  debug?: AiDebugLogger,
  streamSink?: GatewayStreamCallSink | null,
  resolveLiveProfile?: (candidate: {
    profileId: string | null;
    provider: string | null;
    model: string | null;
  }) => { profileId: string | null; provider: string | null; model: string | null },
): Promise<{
  profileId: string | null;
  provider: string | null;
  model: string | null;
  usage: GatewayUsage | null;
}> {
  if (!response.body) throw new Error("Streaming response has no body.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const lines = new StreamLineBuffer();
  let receivedBytes = 0;
  let upstreamReceivedBytes: number | null = null;
  let upstreamAttempt: number | null = null;
  let contentBytes = 0;
  const rawChunks: string[] | undefined = debug ? [] : undefined;
  let processingError: unknown;
  let failed = false;
  let complete = false;
  let streamChunkCount = 0;
  let lastLoggedBytes = 0;
  let emittedThinking = "";
  let emittedReasoning = "";
  let lastResponseDiagnostic = 0;
  let finalResponse: Record<string, unknown> | undefined;
  let responseProfile: string | null = null;
  let responseProvider: string | null = null;
  let responseModel: string | null = null;
  let responseUsage: GatewayUsage | null = null;
  // Set once a video-chain event arrives. The next read waits out the clip
  // instead of the short default idle limit.
  let videoChainActive = false;

  function publishResponse() {
    if (!diagnostic) return;
    const snapshot = { ...finalResponse };
    delete snapshot.chunk;
    delete snapshot.thinking_chunk;
    delete snapshot.reasoning_chunk;
    if (text.value) snapshot.full_response = text.value;
    if (emittedThinking) snapshot.thinking = emittedThinking;
    if (emittedReasoning) snapshot.reasoning = emittedReasoning;
    if (images.size) snapshot.images = Array.from(images);
    if (Object.keys(snapshot).length) diagnostic("response", snapshot);
  }

  async function readNextChunk() {
    const timeoutMs = streamIdleTimeoutMs(process.env, videoChainActive);
    if (timeoutMs <= 0) return reader.read();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = reader.read();
    try {
      return await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new GatewayStreamTransportError(
              "AI Gateway stream was idle before the response completed.",
              receivedBytes,
              contentBytes,
            ));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function handleLine(line: string) {
    if (failed) return;
    const trimmed = line.trim();
    if (!trimmed || /^(?::|event:|id:|retry:)/.test(trimmed)) return;
    const data = trimmed.replace(/^data:\s*/, "");
    if (data !== "[DONE]") {
      const loggedLine = line.replace(/"clip_video"\s*:\s*"(?:\\.|[^"\\])*"/, "\"clip_video\":\"[omitted]\"");
      diagnostic?.("chunk", loggedLine);
      try {
        const event: unknown = JSON.parse(data);
        const eventProfile = responseProfileId(event);
        responseProfile = eventProfile ?? responseProfile;
        const eventProviderModel = responseProviderModel(event);
        responseProvider = eventProviderModel.provider ?? responseProvider;
        responseModel = eventProviderModel.model ?? responseModel;
        const resolvedLive = (eventProfile || eventProviderModel.provider || eventProviderModel.model)
          ? resolveLiveProfile?.({
            profileId: responseProfile,
            provider: responseProvider,
            model: responseModel,
          })
          : undefined;
        if (isRecord(event) && "usage" in event) {
          responseUsage = parseGatewayUsage(event.usage) ?? responseUsage;
        }
        const { chunk, thinkingChunk, reasoningChunk } = streamChunkValues(event);
        if (event && typeof event === "object" && !Array.isArray(event)) {
          const progress = event as Record<string, unknown>;
          if (progress.type === "upstream_progress" && typeof progress.received_bytes === "number" &&
            Number.isSafeInteger(progress.received_bytes) && progress.received_bytes >= 0 &&
            typeof progress.attempt === "number" && Number.isSafeInteger(progress.attempt) && progress.attempt > 0) {
            upstreamReceivedBytes = progress.received_bytes;
            upstreamAttempt = progress.attempt;
            onTransportProgress?.({ receivedBytes, upstreamReceivedBytes, upstreamAttempt });
            return;
          }
          if (progress.type === "video_chain_progress") videoChainActive = true;
          const chainProgress = parseVideoChainProgress(progress);
          if (chainProgress) {
            const activeProfile = resolvedLive ?? resolveLiveProfile?.({
              profileId: chainProgress.profileId || responseProfile,
              provider: chainProgress.provider || responseProvider,
              model: chainProgress.model || responseModel,
            });
            const enrichedProgress: GatewayVideoChainProgress = {
              ...chainProgress,
              ...(chainProgress.provider || activeProfile?.provider
                ? { provider: chainProgress.provider || activeProfile?.provider || undefined }
                : {}),
              ...(chainProgress.model || activeProfile?.model
                ? { model: chainProgress.model || activeProfile?.model || undefined }
                : {}),
              ...(chainProgress.profileId || activeProfile?.profileId
                ? { profileId: chainProgress.profileId || activeProfile?.profileId || undefined }
                : {}),
            };
            streamSink?.note(
              `[${enrichedProgress.clipIndex}/${enrichedProgress.clipTotal} · ${enrichedProgress.startSec}-${enrichedProgress.endSec}s] ${enrichedProgress.message}`,
            );
            onVideoChainProgress?.(enrichedProgress);
            return;
          }
          const schemaMessage = schemaValidationErrorText(progress);
          if (schemaMessage && !isStreamingSchemaRetryNotice(progress, schemaMessage)) {
            publishSchemaValidationError(schemaMessage, onSchemaError);
          }
          if (progress.type === "schema_validation_error") return;
        }
        const chunkText = thinkingChunk + chunk;
        contentBytes += Buffer.byteLength(chunkText, "utf8");
        if (chunkText) {
          streamChunkCount += 1;
          if (streamChunkCount === 1 || receivedBytes - lastLoggedBytes >= 8192) {
            lastLoggedBytes = receivedBytes;
            log("stream_chunk", { receivedBytes, contentBytes, streamChunkCount, chunkBytes: Buffer.byteLength(chunkText, "utf8") });
          }
        }
        observe(event);
        debug?.("stream chunk", {
          raw: loggedLine,
          text: chunkText,
          event: event && typeof event === "object" && !Array.isArray(event) && "clip_video" in event
            ? { ...(event as Record<string, unknown>), clip_video: "[omitted]" }
            : event,
        }, 5);
        if (diagnostic && thinkingChunk && thinkingChunk !== reasoningChunk) {
          diagnostic("thinking", thinkingChunk);
          emittedThinking += thinkingChunk;
        }
        if (diagnostic && reasoningChunk) {
          diagnostic("reasoning", reasoningChunk);
          emittedReasoning += reasoningChunk;
        }
        const bufferedDiagnostics = providerDiagnosticValues(event);
        const isFinal = isRecord(event) && event.done === true;
        if (isRecord(event) && (isFinal || typeof event.full_response === "string" ||
          event.error || event.success === false)) {
          finalResponse = event;
        }
        if (diagnostic && bufferedDiagnostics.thinking) {
          const thinking = isFinal && bufferedDiagnostics.thinking.startsWith(emittedThinking)
            ? bufferedDiagnostics.thinking.slice(emittedThinking.length) : bufferedDiagnostics.thinking;
          if (thinking) diagnostic("thinking", thinking);
          emittedThinking += thinking;
        }
        if (diagnostic && bufferedDiagnostics.reasoning) {
          const reasoning = isFinal && bufferedDiagnostics.reasoning.startsWith(emittedReasoning)
            ? bufferedDiagnostics.reasoning.slice(emittedReasoning.length) : bufferedDiagnostics.reasoning;
          if (reasoning) diagnostic("reasoning", reasoning);
          emittedReasoning += reasoning;
        }
        consumeEvent(event, text, images, videos);
        if (streamSink) {
          if (thinkingChunk) streamSink.thinking(thinkingChunk);
          else if (reasoningChunk) streamSink.thinking(reasoningChunk);
          if (text.value) streamSink.text(text.value);
        }
        onProgress?.({ text: text.value, images: Array.from(images), receivedBytes, contentBytes, thinkingChunk, reasoningChunk });
      } catch (error) {
        if (!debug) throw error;
        // Drain verbose responses so an early error frame does not truncate diagnostics.
        failed = true;
        processingError = error;
      }
    }
  }

  try {
    while (true) {
      const { done, value } = await readNextChunk();
      if (done) break;
      receivedBytes += value.byteLength;
      onTransportProgress?.({ receivedBytes, upstreamReceivedBytes, upstreamAttempt });
      const chunk = decoder.decode(value, { stream: true });
      rawChunks?.push(chunk);
      debug?.("diagnostic progress", { receivedBytes }, 3);
      lines.push(chunk, handleLine);
      if (diagnostic && Date.now() - lastResponseDiagnostic >= 100) {
        publishResponse();
        lastResponseDiagnostic = Date.now();
      }
    }
    const tail = decoder.decode();
    rawChunks?.push(tail);
    lines.push(tail, handleLine);
    lines.finish(handleLine);
    complete = true;
    log("stream_complete", { receivedBytes, contentBytes, streamChunkCount, textChars: text.value.length, imageCount: images.size });
    if (failed) throw processingError;
  } catch (error) {
    if (error instanceof GatewayStreamTransportError) throw error;
    if (/terminated|connection (?:closed|reset)|socket hang up/i.test(
      error instanceof Error ? error.message : String(error),
    )) {
      throw new GatewayStreamTransportError(error, receivedBytes, contentBytes);
    }
    throw error;
  } finally {
    if (rawChunks) {
      const body = rawChunks.join("");
      debug?.("full response", { body, complete }, 4);
    }
    publishResponse();
    await reader.cancel();
    reader.releaseLock();
  }
  return {
    profileId: responseProfile,
    provider: responseProvider,
    model: responseModel,
    usage: responseUsage,
  };
}

async function generateGateway(params: GatewayParams, integration: GatewayIntegration, state: EndpointState): Promise<GatewayResult> {
  const requestId = randomUUID();
  const context: GatewayGenerationContext = { genId: requestId, requestId };
  integration.trackGeneration?.(context);
  const started = Date.now();
  let debug: AiDebugLogger | undefined;
  const log: GenerationLog = (stage, detail) => {
    const entry = {
      ...detail,
      requestId,
      functionKey: params.functionKey,
      timestamp: new Date().toISOString(),
      stage,
    };
    const record = detail && typeof detail === "object" ? (detail as Record<string, unknown>) : {};
    // Keep first arg exactly "[AI Gateway]" so log scrapers/tests can key on it.
    // Failover / resume warns are always emitted (ops-visible regardless of VERBOSE_DEBUG_LEVEL).
    if (stage === "endpoint_resume_primary") {
      console.warn("[AI Gateway]", "resume primary gateway after sticky-fallback cooldown", JSON.stringify(entry));
    } else if (stage === "endpoint_error" && record.willFallback === true) {
      console.warn("[AI Gateway]", "gateway transport failure — falling back to secondary", JSON.stringify(entry));
    } else if (stage === "endpoint_selected" && record.stickyFallback === true) {
      console.warn("[AI Gateway]", "sticky fallback to secondary gateway; will resume primary after cooldown", JSON.stringify(entry));
    } else if (shouldEmitConsole(stage, record)) {
      if (stage === "endpoint_sticky_fallback") {
        console.warn("[AI Gateway]", "staying on secondary gateway until primary resume cooldown", JSON.stringify(entry));
      } else if (stage === "endpoint_selected" && record.preference === "primary") {
        console.info("[AI Gateway]", "using primary gateway", JSON.stringify(entry));
      } else if (stage === "error" || stage === "endpoint_error") {
        console.error("[AI Gateway]", JSON.stringify(entry));
      } else {
        console.info("[AI Gateway]", JSON.stringify(entry));
      }
    }
    debug?.(stage, entry, consoleLogLevel(stage, record));
  };
  const startDetail = {
    stream: params.stream ?? false,
    expectedOutput: params.expectedOutput ?? "any",
    messageCount: params.messages.length,
    fileCount: params.files?.length ?? 0,
    systemTokenConfigured: false,
    aborted: params.signal?.aborted ?? false,
  };
  let startLogged = false;
  let debugStartLogged = false;
  try {
    const secrets: string[] = [];
    debug = await integration.createDebugLogger?.(params.functionKey, requestId, secrets);
    const observe = (detail: unknown) => {
      if (detail && typeof detail === "object" && "headers" in detail) context.genId = requestId;
      const id = generationId(detail);
      if (id) context.genId = id;
    };
    context.debug = debug;
    const config = getGatewayConfig(integration);
    if (typeof config.systemToken === "string") secrets.push(config.systemToken.trim());
    startDetail.systemTokenConfigured = typeof config.systemToken === "string" && Boolean(config.systemToken.trim());
    log("start", startDetail);
    startLogged = true;
    const firstAttemptEndpoint = state.preference === "fallback" ? config.secondary : config.primary;
    debug?.("generation start", {
      requestId,
      ...startDetail,
      method: "POST",
      primaryEndpoint: config.primary,
      fallbackEndpoint: config.secondary,
      firstAttemptEndpoint,
      endpointPreference: state.preference,
    }, 3);
    debugStartLogged = true;
    let result: GatewayResult;
    /** Empty-stream idle: drop the hung SSE and retry the same gateway once before failing over. */
    let sameEndpointStreamRetryUsed = false;
    /** After same-endpoint reconnect still idles: one flip to the other gateway. */
    let streamFailoverUsed = false;
    let headersRetryUsed = false;
    let requestAttempt = 1;
    while (true) {
      try {
        result = await generateGatewayImpl(
          params,
          log,
          config,
          state,
          integration.redactDebugValue,
          observe,
          debug,
          requestId,
          integration.readConfig(),
        );
        break;
      } catch (error) {
        const videoLike = params.expectedOutput === "video" || Boolean(params.onVideoChainProgress);
        if (
          isHeadersTimeoutError(error)
          && videoLike
          && !headersRetryUsed
          && !params.signal?.aborted
        ) {
          headersRetryUsed = true;
          requestAttempt += 1;
          const endpoint = state.preference === "fallback" ? config.secondary : config.primary;
          log("endpoint_error", {
            endpoint,
            preference: state.preference,
            durationMs: Date.now() - started,
            reason: "AI Gateway sent no response headers — retrying the same request once",
            aborted: false,
            willFallback: false,
            retrying: true,
            primary: config.primary,
            secondary: config.secondary,
          });
          params.onRequestRetry?.({ attempt: requestAttempt, reason: "headers-timeout" });
          continue;
        }
        const emptyStreamIdle = error instanceof GatewayStreamTransportError
          && params.expectedOutput === "text"
          && error.contentBytes === 0
          && !params.signal?.aborted;
        if (!emptyStreamIdle) throw error;

        const previousPreference = state.preference;
        const endpoint = previousPreference === "fallback" ? config.secondary : config.primary;

        // 1) Disconnect the hung stream and reconnect on the same gateway (fresh generation).
        if (!sameEndpointStreamRetryUsed) {
          sameEndpointStreamRetryUsed = true;
          requestAttempt += 1;
          log("endpoint_error", {
            endpoint,
            preference: previousPreference,
            durationMs: Date.now() - started,
            reason: `${error.transportReason} — disconnecting and retrying the same gateway once`,
            aborted: false,
            willFallback: false,
            retrying: true,
            primary: config.primary,
            secondary: config.secondary,
          });
          params.onRequestRetry?.({ attempt: requestAttempt, reason: "stream-idle-reconnect" });
          continue;
        }

        // 2) Same gateway still idle: one failover to the other endpoint.
        // If secondary returns 401/403, fetchWithFallback may still try primary once in that attempt.
        if (!streamFailoverUsed) {
          streamFailoverUsed = true;
          requestAttempt += 1;
          log("endpoint_error", {
            endpoint,
            preference: previousPreference,
            durationMs: Date.now() - started,
            reason: error.transportReason,
            aborted: false,
            willFallback: true,
            retrying: true,
            primary: config.primary,
            secondary: config.secondary,
          });
          state.preference = previousPreference === "primary" ? "fallback" : "primary";
          state.nextPrimaryRetryAt = state.preference === "fallback"
            ? (resumePrimaryCooldownMs() > 0 ? Date.now() + resumePrimaryCooldownMs() : null)
            : null;
          params.onRequestRetry?.({ attempt: requestAttempt, reason: "stream-idle-failover" });
          continue;
        }

        throw error;
      }
    }
    const durationMs = Date.now() - started;
    log("complete", {
      durationMs,
      textChars: result.text.length,
      imageCount: result.images.length,
      genId: context.genId,
    });
    integration.recordGeneration?.({
      genId: context.genId,
      requestId,
      functionKey: params.functionKey,
      profileId: result.profileId,
      durationMs,
      ok: true,
      model: result.model,
      usage: result.usage,
    });
    return { ...result, genId: context.genId };
  } catch (error) {
    const durationMs = Date.now() - started;
    const errorContext: GatewayErrorContext = {
      expectedOutput: params.expectedOutput,
      functionKey: params.functionKey,
    };
    const reason = describeGatewayError(error, errorContext);
    const failure = error instanceof GatewayApplicationError ? error.failure : undefined;
    const gatewayGenId = typeof failure?.gen_id === "string" ? failure.gen_id.trim() : "";
    if (gatewayGenId && /^[a-zA-Z0-9._:-]{1,128}$/.test(gatewayGenId)) context.genId = gatewayGenId;
    const failedModel = failingProfileModel(reason, failure);
    if (!startLogged) log("start", startDetail);
    if (!debugStartLogged) debug?.("generation start", { requestId, ...startDetail }, 3);
    log("error", {
      durationMs,
      reason,
      aborted: params.signal?.aborted ?? false,
      ...(failure && Object.keys(failure).length ? { failure } : {}),
      ...(failedModel ? { model: failedModel } : {}),
    });
    integration.recordGeneration?.({
      genId: context.genId,
      requestId,
      functionKey: params.functionKey,
      profileId: null,
      durationMs,
      ok: false,
      errorMsg: reason,
      ...(failedModel ? { model: failedModel } : {}),
    });
    throw new AiGenerationError(context.genId, requestId, reason);
  }
}

function generationId(detail: unknown): string | undefined {
  if (!detail || typeof detail !== "object") return undefined;
  const data = detail as Record<string, unknown>;
  for (const key of ["genId", "gen_id", "generationId", "generation_id", "x-generation-id"]) {
    const value = data[key];
    if (typeof value === "string" && /^[a-zA-Z0-9._:-]{1,128}$/.test(value)) return value;
  }
  if (data.generation && typeof data.generation === "object" && "id" in data.generation) {
    const id = data.generation.id;
    if (typeof id === "string" && /^[a-zA-Z0-9._:-]{1,128}$/.test(id)) return id;
  }
  if (data.headers) return generationId(data.headers);
  if (typeof data.body === "string") {
    try {
      return generationId(JSON.parse(data.body));
    } catch {
      // Streaming IDs are collected from individual events instead.
    }
  }
}

async function generateGatewayImpl(
  params: GatewayParams,
  log: GenerationLog,
  config: GatewayConfig,
  state: EndpointState,
  redactDebugValue: GatewayIntegration["redactDebugValue"],
  observe: (detail: unknown) => void,
  debug?: AiDebugLogger,
  requestId?: string,
  systemConfig?: unknown,
): Promise<GatewayResult> {
  const {
    functionKey,
    messages,
    stream = false,
    files,
    links,
    duration,
    profileId,
    requiredJsonKeys,
    responseJsonSchema,
    expectedOutput = "any",
    onProgress,
    onTransportProgress,
    onVideoChainProgress,
    onProfileSelected,
    onSchemaError,
    onDiagnostic,
    reportProgress = false,
    signal,
  } = params;

  const secrets = typeof config.systemToken === "string" ? [config.systemToken.trim()] : [];
  const diagnostic: DiagnosticPublisher | undefined = onDiagnostic || debug
    ? (stage, value) => {
      const safe = redactDebugValue(value, secrets);
      const event: GatewayDiagnosticEvent = {
        stage,
        text: typeof safe === "string" ? safe : JSON.stringify(safe, null, 2) ?? "null",
        ...(requestId ? { requestId } : {}),
        functionKey,
        timestamp: new Date().toISOString(),
      };
      onDiagnostic?.(event);
      debug?.("diagnostic", { ...event, inline: Boolean(onDiagnostic) }, diagnosticDebugLevel(stage));
    }
    : undefined;
  let systemToken: string;
  try {
    systemToken = getSystemToken(config);
  } catch (error) {
    diagnostic?.("request", { "function-key": functionKey, messages, stream, ...(files?.length ? { files } : {}) });
    debug?.("request blocked", {
      endpoint: state.preference === "fallback" ? config.secondary : config.primary,
      method: "POST",
      requestSent: false,
      payload: { "function-key": functionKey, messages, stream, ...(files?.length ? { files } : {}) },
      reason: error instanceof Error ? error.message : String(error),
    }, 4);
    throw error;
  }

  const requestBody: Record<string, unknown> = {
    "system-token": systemToken,
    "function-key": functionKey,
    messages,
    use_max_tokens: true,
    stream,
  };
  if (files && files.length > 0) requestBody.files = files;
  if (Array.isArray(links) && links.length > 0) {
    const normalizedLinks = links.map(link => String(link || "").trim()).filter(link => /^https?:\/\//i.test(link));
    if (normalizedLinks.length > 0) requestBody.links = normalizedLinks;
  }
  if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) requestBody.duration = duration;
  if (reportProgress) requestBody.report_progress = true;
  if (typeof profileId === "string" && profileId.trim()) requestBody["profile-id"] = profileId.trim();
  if (Array.isArray(requiredJsonKeys) && requiredJsonKeys.length > 0) {
    requestBody["required-json-keys"] = requiredJsonKeys.filter(key => typeof key === "string" && key.trim()).map(key => key.trim());
  }
  if (responseJsonSchema && typeof responseJsonSchema === "object" && !Array.isArray(responseJsonSchema)) {
    requestBody["response-json-schema"] = responseJsonSchema;
  }

  const body = JSON.stringify(requestBody);
  let failedEndpointBytes = 0;
  const reportFailedBytes = onTransportProgress ? (bytes: number) => {
    failedEndpointBytes += bytes;
    onTransportProgress({ receivedBytes: failedEndpointBytes, upstreamReceivedBytes: null, upstreamAttempt: null });
  } : undefined;
  // Open before fetch so the drawer can show live status during TTFB, not only after headers.
  const streamSink = openGatewayStreamCall(functionKey, requestId ?? randomUUID());
  streamSink?.note("Waiting for gateway…");
  const skipHeadersTimeoutFailover = expectedOutput === "video" || Boolean(onVideoChainProgress);
  const response = await fetchWithFallback(
    body,
    log,
    config,
    state,
    observe,
    signal,
    debug,
    diagnostic,
    reportFailedBytes,
    skipHeadersTimeoutFailover,
  );
  const reportTransportProgress = onTransportProgress
    ? (progress: GatewayTransportProgress) => onTransportProgress({ ...progress, receivedBytes: failedEndpointBytes + progress.receivedBytes })
    : undefined;
  const headerProfileId = sanitizeProfileToken(headerToken(response, "x-profile-id", 128) || "") || null;
  const headerProvider = headerToken(response, "x-profile-provider", 128);
  const headerModel = headerToken(response, "x-profile-model", 256);
  let lastReportedProfileKey = "";
  const resolveAndNotifyLiveProfile = (candidate: {
    profileId: string | null;
    provider: string | null;
    model: string | null;
  }) => {
    const resolved = resolveWinningProfile({
      config: systemConfig,
      functionKey,
      headerProfileId,
      payloadProfileId: candidate.profileId,
      headerProvider,
      headerModel,
      payloadProvider: candidate.provider,
      payloadModel: candidate.model,
      requestProfileId: profileId,
    });
    if (resolved.provider || resolved.model) {
      const key = `${resolved.provider || ""}::${resolved.model || ""}::${resolved.profileId || ""}`;
      if (key !== lastReportedProfileKey) {
        lastReportedProfileKey = key;
        onProfileSelected?.({
          ...(resolved.provider ? { provider: resolved.provider } : {}),
          ...(resolved.model ? { model: resolved.model } : {}),
          ...(resolved.profileId ? { profileId: resolved.profileId } : {}),
        });
      }
    }
    return resolved;
  };
  if (headerProfileId || headerProvider || headerModel) {
    resolveAndNotifyLiveProfile({ profileId: null, provider: null, model: null });
  }
  let payloadProfileId: string | null = null;
  let payloadProvider: string | null = null;
  let payloadModel: string | null = null;
  let payloadUsage: GatewayUsage | null = null;

  const text = { value: "" };
  const images = new Set<string>();
  const videos = new Set<string>();

  const contentType = response.headers.get("content-type") ?? "";
  if (/text\/event-stream|application\/(?:x-)?ndjson/i.test(contentType)) {
    const streamed = await readStream(
      response,
      text,
      images,
      videos,
      observe,
      log,
      onProgress,
      reportTransportProgress,
      onVideoChainProgress,
      onSchemaError,
      diagnostic,
      debug,
      streamSink,
      resolveAndNotifyLiveProfile,
    );
    payloadProfileId = streamed.profileId;
    payloadProvider = streamed.provider;
    payloadModel = streamed.model;
    payloadUsage = streamed.usage;
  } else {
    let raw = "";
    let receivedBytes = 0;
    let lastResponseDiagnostic = 0;
    if (response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          receivedBytes += value.byteLength;
          reportTransportProgress?.({ receivedBytes, upstreamReceivedBytes: null, upstreamAttempt: null });
          raw += decoder.decode(value, { stream: true });
          if (diagnostic && Date.now() - lastResponseDiagnostic >= 100) {
            diagnostic("response", raw);
            lastResponseDiagnostic = Date.now();
          }
          debug?.("diagnostic progress", { receivedBytes }, 3);
        }
        raw += decoder.decode();
      } finally {
        reader.releaseLock();
        diagnostic?.("response", raw);
      }
    } else {
      diagnostic?.("response", raw);
    }
    observe({ body: raw });
    debug?.("full response", { body: raw }, 4);
    const event: unknown = JSON.parse(raw);
    const schemaMessage = schemaValidationErrorText(event);
    if (schemaMessage) publishSchemaValidationError(schemaMessage, onSchemaError);
    payloadProfileId = responseProfileId(event);
    const eventProviderModel = responseProviderModel(event);
    payloadProvider = eventProviderModel.provider;
    payloadModel = eventProviderModel.model;
    if (isRecord(event) && "usage" in event) {
      payloadUsage = parseGatewayUsage(event.usage);
    }
    consumeEvent(event, text, images, videos);
    const { chunk, thinkingChunk, reasoningChunk } = streamChunkValues(event);
    if (thinkingChunk && thinkingChunk !== reasoningChunk) diagnostic?.("thinking", thinkingChunk);
    if (reasoningChunk) diagnostic?.("reasoning", reasoningChunk);
    const bufferedDiagnostics = providerDiagnosticValues(event);
    if (bufferedDiagnostics.thinking) diagnostic?.("thinking", bufferedDiagnostics.thinking);
    if (bufferedDiagnostics.reasoning) diagnostic?.("reasoning", bufferedDiagnostics.reasoning);
    if (streamSink) {
      const think = thinkingChunk || reasoningChunk || bufferedDiagnostics.thinking || bufferedDiagnostics.reasoning;
      if (think) streamSink.thinking(think);
      if (text.value) streamSink.text(text.value);
    }
    onProgress?.({
      text: text.value, images: Array.from(images), receivedBytes,
      contentBytes: Buffer.byteLength(thinkingChunk + chunk, "utf8"), thinkingChunk, reasoningChunk,
    });
  }

  const winning = resolveWinningProfile({
    config: systemConfig,
    functionKey,
    headerProfileId,
    payloadProfileId,
    headerProvider,
    headerModel,
    payloadProvider,
    payloadModel,
    requestProfileId: profileId,
  });
  debug?.("extracted response", {
    text: text.value,
    images: Array.from(images),
    videos: Array.from(videos),
    profileId: winning.profileId,
    provider: winning.provider,
    model: winning.model,
  }, 4);
  const hasMedia = images.size > 0 || videos.size > 0;
  if (
    expectedOutput === "image" ? images.size === 0
    : expectedOutput === "video" ? videos.size === 0 && images.size === 0
    : expectedOutput === "text" ? !text.value
    : !text.value && !hasMedia
  ) {
    throw new Error(`Gateway response did not contain expected ${expectedOutput} output.`);
  }

  return {
    text: text.value,
    images: Array.from(images),
    videos: Array.from(videos),
    profileId: winning.profileId,
    provider: winning.provider,
    model: winning.model,
    // Filled by generateGateway from the observed gateway gen id / local request id.
    genId: "",
    ...(payloadUsage ? { usage: payloadUsage } : {}),
  };
}

/** Parse JSON from a gateway text response, throwing a readable error on failure. */
export function parseGatewayJson<T = unknown>(text: string, context: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Gateway returned invalid JSON for ${context}.`);
  }
}

export type GatewayErrorContext = {
  expectedOutput?: GatewayParams["expectedOutput"];
  functionKey?: string;
};

/** Infer text/image/video from expectedOutput or function-key naming. */
function gatewayErrorModality(context?: GatewayErrorContext): "text" | "image" | "video" | "any" {
  const expected = context?.expectedOutput;
  if (expected === "text" || expected === "image" || expected === "video") return expected;
  const key = typeof context?.functionKey === "string" ? context.functionKey.toLowerCase() : "";
  if (!key) return "any";
  if (/(^|[-_])video([$/_-]|$)/.test(key) || key.includes("text-to-video") || key.includes("image-to-video")) {
    return "video";
  }
  if (
    /(^|[-_])image([$/_-]|$)/.test(key)
    || key.includes("design-sheet")
    || key.includes("cover")
    || key.includes("-page-image")
  ) {
    return "image";
  }
  return "any";
}

/** Describe a gateway/network error in user-readable form without leaking credentials. */
export function describeGatewayError(err: unknown, context?: GatewayErrorContext): string {
  if (err instanceof AiGenerationError) return err.message;
  if (err instanceof GatewayConfigurationError) return err.message;
  let msg = err instanceof GatewayApplicationError
    ? err.message
    : err instanceof Error
      ? formatTransportError(err)
      : String(err);
  // consumeEvent JSON.stringifies last_error / error; unwrap plain JSON strings.
  try {
    const parsed: unknown = JSON.parse(msg);
    if (typeof parsed === "string" && parsed.trim()) msg = parsed;
    else if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const body = parsed as Record<string, unknown>;
      const specific = specificGatewayFailureText(body);
      const lastError = typeof body.last_error === "string" ? body.last_error.trim() : "";
      const error = typeof body.error === "string" ? body.error.trim() : "";
      if (specific) msg = specific;
      else if (lastError) msg = lastError;
      else if (error) msg = error;
    }
  } catch {
    // Plain text errors stay as-is.
  }
  // Keep a concrete profile step failure (including "does not accept image input")
  // ahead of the generic HTTP / all-profiles rewrites.
  const profileLine = msg.split("\n").map(line => line.trim()).find(line => /^profile \d+ \(/i.test(line) && line.length <= 400);
  if (profileLine) return profileLine;
  if (/aborted|abort/i.test(msg)) return "AI request was cancelled.";
  if (
    /timed? ?out|headers timeout|body timeout|connect timeout|UND_ERR_(?:HEADERS|BODY|CONNECT)_TIMEOUT|ETIMEDOUT/i.test(msg)
    || (err instanceof Error && (err as { name?: string }).name === "TimeoutError")
  ) {
    if (/headers timeout|UND_ERR_HEADERS_TIMEOUT/i.test(msg)) {
      const seconds = Math.max(1, Math.round(gatewayHeadersTimeoutMs() / 1000));
      return `AI Gateway did not respond within ${seconds} seconds. Please try again.`;
    }
    return "AI service timed out. Please try again.";
  }
  if (/stream was idle|stream ended unexpectedly/i.test(msg)) return "AI Gateway stream did not produce a complete response. Please try again.";
  if (/terminated|connection (?:closed|reset)|socket hang up/i.test(msg)) return "AI Gateway connection ended before the response completed. Please try again.";
  if (/401|403/i.test(msg)) return "AI Gateway denied access. Ask an administrator to check the endpoint access rules and system token.";
  if (/402/i.test(msg)) return "AI Gateway account is out of credits.";
  if (/429/i.test(msg)) return "AI Gateway is rate-limiting requests. Please wait a moment and try again.";
  if (/5\d\d/.test(msg)) return "AI Gateway is temporarily unavailable. Please try again.";
  if (/both aigateway/i.test(msg)) return "AI Gateway is currently unreachable. Please try again later.";
  if (/does not match the schema|schema validation failed/i.test(msg)) {
    return msg.length > 1200 ? `${msg.slice(0, 1200)}…` : msg;
  }
  if (/all profiles failed|no eligible profiles/i.test(msg)) {
    const modality = gatewayErrorModality(context);
    const detail = /no eligible profiles/i.test(msg) ? " (No eligible profiles to try)" : "";
    if (modality === "video") {
      return `All AI video profiles failed${detail}. Please try again or ask an administrator to check the video providers.`;
    }
    if (modality === "image") {
      return `All AI image profiles failed${detail}. Please try again or ask an administrator to check the image providers.`;
    }
    if (modality === "text") {
      return `All AI text profiles failed${detail}. Please try again or ask an administrator to check the text providers.`;
    }
    return `All AI profiles failed${detail}. Please try again or ask an administrator to check the providers.`;
  }
  // Keep short concrete upstream profile failures (already redacted by the gateway).
  if (/^profile \d+ \(/i.test(msg) && msg.length <= 400) return msg;
  return "AI request failed. Please try again.";
}
