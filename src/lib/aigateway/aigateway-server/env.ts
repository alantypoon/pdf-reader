import "server-only";

/**
 * Canonical AI Gateway client env keys and defaults.
 * Only `AIGATEWAY_SYSTEM_TOKEN` is required to initialize the client.
 * See /var/www/html/aigateway/docs/AIGateway-env-constants.md
 */

export const AIGATEWAY_ENV_DEFAULTS = {
  PRIMARY_URL: "https://gentle.aied.hku.hk",
  GENERATE_PATH: "/v1/system/generate",
  SECONDARY_PATH: "/aigateway",
  CONFIG_PATH: "/v1/system/config",

  /** Abort a stream when no bytes arrive for this many seconds (resets per chunk). */
  STREAM_IDLE_TIMEOUT_SEC: 120,
  /** After sticky failover to secondary, wait this many seconds before retrying primary in-call. */
  FALLBACK_RESUME_PRIMARY_SEC: 1800,
  /** Max wait for first HTTP response headers (0 = uncapped). */
  HEADERS_TIMEOUT_SEC: 180,
  SYSTEM_GENERATE: "1",
  STRESS_DURATION_MS: 500,
  STRESS_REQUESTS: 12,
  STRESS_CONCURRENCY: 4,
} as const;

/** @deprecated Prefer `AIGATEWAY_ENV_DEFAULTS.GENERATE_PATH` / `AIGATEWAY_GENERATE_PATH`. */
export const DEFAULT_AIGATEWAY_GENERATE_URL = AIGATEWAY_ENV_DEFAULTS.GENERATE_PATH;
/** @deprecated Prefer `AIGATEWAY_ENV_DEFAULTS.CONFIG_PATH` / `AIGATEWAY_CONFIG_PATH`. */
export const DEFAULT_AIGATEWAY_CONFIG_URL = AIGATEWAY_ENV_DEFAULTS.CONFIG_PATH;

export type ResolvedGatewayEnv = {
  systemToken: string;
  systemGenerate: boolean;
  primaryUrl: string;
  generatePath: string;
  secondaryPath: string;
  configPath: string;
  streamIdleTimeoutSec: number;
  fallbackResumePrimarySec: number;
  headersTimeoutSec: number;
};

function trimEnv(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function firstSet(env: NodeJS.ProcessEnv, keys: string[]): string {
  for (const key of keys) {
    const value = trimEnv(env[key]);
    if (value) return value;
  }
  return "";
}

/** Ensure a path starts with `/` and has no trailing slash (except root). */
export function normalizeGatewayPath(path: string, fallback: string): string {
  const raw = String(path || "").trim() || fallback;
  const withSlash = raw.startsWith("/") ? raw : `/${raw}`;
  if (withSlash.length > 1 && withSlash.endsWith("/")) return withSlash.replace(/\/+$/, "");
  return withSlash;
}

/** Strip a trailing route suffix from a pathname (no query/hash). */
export function stripGatewayPathSuffix(pathname: string, suffix: string): string {
  const path = pathname.replace(/\/+$/, "") || "";
  const end = suffix.replace(/\/+$/, "") || "";
  if (!end) return path;
  return path.endsWith(end) ? path.slice(0, -end.length) || "" : path;
}

function parsePositiveNumber(raw: string, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return n;
}

function parseTimeoutSec(
  env: NodeJS.ProcessEnv,
  secKeys: string[],
  msKeys: string[],
  fallbackSec: number,
): number {
  const secRaw = firstSet(env, secKeys);
  if (secRaw) {
    const sec = Number(secRaw);
    if (Number.isFinite(sec)) return sec;
  }
  const msRaw = firstSet(env, msKeys);
  if (msRaw) {
    const ms = Number(msRaw);
    if (Number.isFinite(ms)) return ms / 1000;
  }
  return fallbackSec;
}

export function isSystemGenerateEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = firstSet(env, ["AIGATEWAY_SYSTEM_GENERATE"]).toLowerCase();
  if (!value) return AIGATEWAY_ENV_DEFAULTS.SYSTEM_GENERATE === "1";
  return value === "1" || value === "true" || value === "yes";
}

/**
 * Resolve gateway client env with defaults and legacy aliases
 * (`AIGATEWAY_*_URL` / `*_TIMEOUT_MS` still accepted).
 */
export function resolveGatewayEnv(env: NodeJS.ProcessEnv = process.env): ResolvedGatewayEnv {
  const systemToken = firstSet(env, ["AIGATEWAY_SYSTEM_TOKEN"]);
  const primaryUrl =
    firstSet(env, ["AIGATEWAY_PRIMARY_URL"]) || AIGATEWAY_ENV_DEFAULTS.PRIMARY_URL;
  const generatePath = normalizeGatewayPath(
    firstSet(env, ["AIGATEWAY_GENERATE_PATH", "AIGATEWAY_GENERATE_URL"]),
    AIGATEWAY_ENV_DEFAULTS.GENERATE_PATH,
  );
  const secondaryPath = normalizeGatewayPath(
    firstSet(env, ["AIGATEWAY_SECONDARY_PATH", "AIGATEWAY_SECONDARY_URL"]),
    AIGATEWAY_ENV_DEFAULTS.SECONDARY_PATH,
  );
  const configPath = normalizeGatewayPath(
    firstSet(env, ["AIGATEWAY_CONFIG_PATH", "AIGATEWAY_CONFIG_URL"]),
    AIGATEWAY_ENV_DEFAULTS.CONFIG_PATH,
  );

  const streamIdleTimeoutSec = parseTimeoutSec(
    env,
    ["AIGATEWAY_STREAM_IDLE_TIMEOUT_SEC"],
    ["AIGATEWAY_STREAM_IDLE_TIMEOUT_MS"],
    AIGATEWAY_ENV_DEFAULTS.STREAM_IDLE_TIMEOUT_SEC,
  );
  const headersTimeoutSec = parseTimeoutSec(
    env,
    ["AIGATEWAY_HEADERS_TIMEOUT_SEC"],
    ["AIGATEWAY_HEADERS_TIMEOUT_MS"],
    AIGATEWAY_ENV_DEFAULTS.HEADERS_TIMEOUT_SEC,
  );
  const fallbackRaw = firstSet(env, ["AIGATEWAY_FALLBACK_RESUME_PRIMARY_SEC"]);
  const fallbackResumePrimarySec = parsePositiveNumber(
    fallbackRaw,
    AIGATEWAY_ENV_DEFAULTS.FALLBACK_RESUME_PRIMARY_SEC,
  );

  return {
    systemToken,
    systemGenerate: isSystemGenerateEnabled(env),
    primaryUrl: primaryUrl.replace(/\/+$/, ""),
    generatePath,
    secondaryPath,
    configPath,
    streamIdleTimeoutSec,
    fallbackResumePrimarySec,
    headersTimeoutSec,
  };
}

export type GatewayUrlSet = {
  primaryGenerate: string;
  secondaryGenerate: string;
  primaryConfig: string;
  secondaryConfig: string;
};

function applyRoutePath(base: string, routePath: string, stripPaths: string[]): string {
  const absolute = /^[a-z][a-z0-9+.-]*:/i.test(base);
  if (!absolute) {
    let pathname = base.startsWith("/") ? base : `/${base}`;
    pathname = pathname.replace(/\/+$/, "") || "";
    for (const strip of stripPaths) {
      pathname = stripGatewayPathSuffix(pathname, strip);
    }
    return `${pathname}${normalizeGatewayPath(routePath, "/")}`;
  }
  const url = new URL(base);
  let pathname = url.pathname.replace(/\/+$/, "") || "";
  for (const strip of stripPaths) {
    pathname = stripGatewayPathSuffix(pathname, strip);
  }
  url.pathname = `${pathname}${normalizeGatewayPath(routePath, "/")}`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

/**
 * Compose generate/config URLs from resolved env.
 * `origin` is required when secondary is root-relative (default `/aigateway`).
 */
export function composeGatewayUrls(
  resolved: ResolvedGatewayEnv,
  origin?: string | null,
): GatewayUrlSet {
  const strip = [resolved.generatePath, resolved.configPath];
  const primaryGenerate = applyRoutePath(resolved.primaryUrl, resolved.generatePath, strip);
  const primaryConfig = applyRoutePath(resolved.primaryUrl, resolved.configPath, strip);

  const root = String(origin || "").trim().replace(/\/+$/, "");
  const secondaryIsAbsolute =
    resolved.secondaryPath.startsWith("http://") || resolved.secondaryPath.startsWith("https://");
  const secondaryBase = secondaryIsAbsolute
    ? resolved.secondaryPath.replace(/\/+$/, "")
    : root
      ? `${root}${resolved.secondaryPath}`
      : resolved.secondaryPath;

  return {
    primaryGenerate,
    secondaryGenerate: applyRoutePath(secondaryBase, resolved.generatePath, strip),
    primaryConfig,
    secondaryConfig: applyRoutePath(secondaryBase, resolved.configPath, strip),
  };
}

/** Shape expected by `createGatewayClient({ readConfig })`. */
export function gatewayReadConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options?: { functions?: unknown[] },
): Record<string, unknown> {
  const resolved = resolveGatewayEnv(env);
  if (!resolved.systemToken) {
    throw new Error("AIGATEWAY_SYSTEM_TOKEN is required");
  }
  return {
    "primary-gateway": resolved.primaryUrl,
    "secondary-gateway": resolved.secondaryPath,
    "system-token": resolved.systemToken,
    ...(options?.functions ? { functions: options.functions } : {}),
  };
}

export function streamIdleTimeoutMsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  videoChain = false,
): number {
  const videoFallbackMs = 20 * 60 * 1000;
  const resolved = resolveGatewayEnv(env);
  if (videoChain) {
    const sec = resolved.streamIdleTimeoutSec;
    const ms = !Number.isFinite(sec) || sec <= 0 ? videoFallbackMs : Math.round(sec * 1000);
    return Math.min(ms, videoFallbackMs);
  }
  const sec = resolved.streamIdleTimeoutSec;
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  // Cap matches prior SDK behavior (4 minutes).
  return Math.min(Math.round(sec * 1000), 240_000);
}

export function headersTimeoutMsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const resolved = resolveGatewayEnv(env);
  const sec = resolved.headersTimeoutSec;
  if (!Number.isFinite(sec) || sec < 0) {
    return AIGATEWAY_ENV_DEFAULTS.HEADERS_TIMEOUT_SEC * 1000;
  }
  return Math.round(sec * 1000);
}

export function resumePrimaryCooldownMsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const resolved = resolveGatewayEnv(env);
  const sec = resolved.fallbackResumePrimarySec;
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  return Math.min(sec, 86_400) * 1000;
}

export function defaultOriginFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const key of ["APP_URL", "APP_ORIGIN", "CLIENT_URL", "NEXTAUTH_URL"]) {
    const raw = trimEnv(env[key]);
    if (!raw) continue;
    try {
      return new URL(raw).origin;
    } catch {
      // try next
    }
  }
  return undefined;
}

export function defaultRedactDebugValue(value: unknown, secrets: string[]): unknown {
  if (typeof value !== "string") return value;
  let out = value;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join("[redacted]");
  }
  return out;
}
