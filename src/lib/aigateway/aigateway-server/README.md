# AI Gateway server transport

Reusable Node.js transport and browser-facing SSE response helpers. Import this
directory **only on the server**. It uses `server-only` to protect credentials
from accidental Next.js client imports.

The existing [CSD adapter](../ai-gateway.ts) is still the application entry point.
It reads the configuration file on each generation, attaches authenticated
[debug logging/redaction](../ai-debug.ts), and tracks the
[generation context](../ai-generation.ts). Existing imports continue to work.
Business logic, authorization, file storage, prompts, model validation and image
retry policies deliberately remain in CSD's actions/adapters.

## Files and reuse

| File | Responsibility |
| --- | --- |
| [gateway.ts](./gateway.ts) | Factory, configuration validation, site failover, JSON/SSE/NDJSON decoding, provider text/image extraction, diagnostics |
| [event-stream.ts](./event-stream.ts) | Browser-facing JSON SSE response, heartbeat timer, error/close/cancel lifecycle |
| [index.ts](./index.ts) | Public server exports |
| [../aigateway-client](../aigateway-client/README.md) | Shared line buffering, errors and browser stream reader |

To reuse in another Node/Next.js application:

1. Copy both `aigateway-server` and `aigateway-client` directories together.
   Their implementation imports are relative; they do not depend on CSD aliases,
   authentication, MongoDB, React, or environment-variable names.
2. Provide `server-only` in a Next.js project. Outside Next.js, deliberately
   replace this build-time guard with your framework's server boundary.
3. Use a runtime providing `fetch`, `Response`, Web Streams, `TextDecoder`,
   `AbortSignal`, `Buffer` and `node:crypto` (tested here on Node 20).
4. Create **one client instance per application/configuration**. Supply the
   configuration and redaction hooks below. Do not construct a fresh instance
   for every request if you want to retain the preferred endpoint.
5. Add application authentication/authorization before accepting a request.
   Keep tokens on the server. Validate generated content before storing it.

```ts
import { createGatewayClient, createGatewayEventStream } from "./aigateway-server";

const gateway = createGatewayClient({
  readConfig: () => ({
    "primary-gateway": process.env.PRIMARY_GATEWAY,
    "secondary-gateway": process.env.SECONDARY_GATEWAY,
    "system-token": process.env.GATEWAY_TOKEN,
  }),
  // Safe default for an app that does not expose diagnostic payloads.
  // CSD instead supplies its recursive credential redactor.
  redactDebugValue: () => "[diagnostic payload omitted]",
});

export async function POST(request: Request) {
  // Authenticate and validate the application-specific input first.
  return createGatewayEventStream(async send => {
    const result = await gateway.generateGateway({
      functionKey: "your-registered-function",
      messages: [{ role: "user", content: "Your validated input" }],
      stream: true,
      expectedOutput: "text",
      signal: request.signal,
      onProgress: ({ receivedBytes }) => send({ type: "progress", receivedBytes }),
    });
    send({ type: "complete", result });
  });
}
```

In CSD, continue to use `generateGateway` from `@/lib/ai-gateway` to retain
authenticated diagnostics and request IDs.

## API reference

### `createGatewayClient(integration): { generateGateway, editGatewayVideo, generateFishDramaSpeech, estimateGatewayDuration, … }`

`estimateGatewayDuration({ items })` calls `POST /v1/system/estimate` with
`function_key` + optional `provider` / `model` / `input` metrics and returns
DB-backed duration forecasts. Missing routes (404/501) soft-fail to `[]` so
apps can keep local fallbacks.

`GatewayIntegration`:

| Member | Required | Contract |
| --- | --- | --- |
| `readConfig(): unknown` | Yes | Synchronously return a configuration object; may throw on a read/parse failure |
| `redactDebugValue(value, secrets): unknown` | Yes | Remove credentials from objects, strings, embedded JSON and known secret values before diagnostic publication; never use an identity function |
| `origin(): string \| undefined` | No | Base URL for relative gateway addresses |
| `createDebugLogger(functionKey, requestId, secrets): Promise<AiDebugLogger \| undefined>` | No | Request ID is a UUID. Returned logger receives `(stage, detail)`. It must sanitize **all raw debug details** before storing/publishing them and enforce access control |
| `trackGeneration(context): void` | No | Receives a mutable `{ genId, requestId, debug? }` context; gateway IDs/debug are attached as the request progresses |

Config keys: `primary-gateway`, `secondary-gateway`, `system-token`, each a
non-blank string. Endpoints must be HTTP(S), without userinfo, query or fragment.
`AIGATEWAY_GENERATE_PATH` (default `/v1/system/generate`) is appended unless
already present. A root-relative `/aigateway` resolves at the origin, not under
an application subpath.

Prefer `createGatewayClientFromEnv()` so only `AIGATEWAY_SYSTEM_TOKEN` is
required. Optional overrides: `AIGATEWAY_PRIMARY_URL`,
`AIGATEWAY_GENERATE_PATH`, `AIGATEWAY_SECONDARY_PATH`, `AIGATEWAY_CONFIG_PATH`,
timeouts in seconds. See `../../docs/AIGateway-env-constants.md`.
`APP_URL` / `APP_ORIGIN` / `CLIENT_URL` / `NEXTAUTH_URL` supply origin for
relative secondary paths. The functions catalog is still fetched by the app
from `GET …/v1/system/config` and cached in memory.

### `generateGateway(params): Promise<GatewayResult>`

| Parameter | Default | Description |
| --- | --- | --- |
| `functionKey: string` | Required | Registered gateway function key; the gateway owns prompts/profiles |
| `messages: GatewayMessage[]` | Required | `{ role: "user" \| "assistant", content: string \| GatewayContentPart[] }` |
| `stream: boolean` | `false` | Request streaming; decoding also respects response content type |
| `files: GatewayFile[]` | Omitted | `{ name, mime_type, data_url }` attachments |
| `profileId: string` | Omitted | Pin one provider profile via wire `profile-id`; omit to let the gateway walk profiles |
| `expectedOutput` | `"any"` | `"text"`, `"image"`, or `"any"`; missing expected content rejects |
| `signal: AbortSignal` | Omitted | Caller-owned cancellation/deadline, shared by both site attempts |
| `reportProgress: boolean` | `false` | Send `report_progress: true` to request provider-byte/attempt telemetry |
| `onProgress(partial)` | Omitted | Accumulated `text`, `images`, `receivedBytes`, `contentBytes`, `thinkingChunk`, `reasoningChunk` |
| `onTransportProgress(progress)` | Omitted | `receivedBytes`, nullable `upstreamReceivedBytes` and `upstreamAttempt`; total received bytes includes failed HTTP response bodies |
| `onDiagnostic(event)` | Omitted | Redacted `{ stage, text }`; stage is `request`, `chunk`, `thinking`, `reasoning`, or `response` |

`GatewayContentPart` is `{ type: "text" | "image_url", text?: string,
image_url?: { url: string } }`. Result:
`{ text: string, images: string[], profileId: string | null }`.
`profileId` is the response `X-Profile-ID` when present, else the pinned request
value. Images can be external URLs or data URLs. Provider thought images are
excluded. This layer extracts transport output; it does not validate application
schemas.

The wire request contains `system-token`, `function-key`, `messages`,
`use_max_tokens: true`, `stream`, `gateway-url` (full exact URL of this
POST), optional `files`, `report_progress`, and optional `profile-id`.

JSON, gateway single-line JSON SSE and NDJSON responses are supported.
Comment heartbeats, SSE metadata and `[DONE]` are ignored as content. JSON
heartbeat frames can invoke progress with zero additional content bytes.
Do not treat transport-byte growth as proof of generated content.

### Other exports

* `extractOrDescribeGateway(params)` (on the client): ETT-others helper. Calls
  `text-extraction`, then `text-description` with the same `messages` / `files`
  when extraction is empty, a no-text phrase, thinking_only, invalid JSON, or
  all-profiles-failed. Returns `GatewayResult` plus `mode` and optional
  `extractionFallbackReason`. Also exported as a pure function taking a
  `generate` callback for tests.
* `listFunctionProfileIds(functionKey): string[]` (on the client) and the pure
  `listFunctionProfileIds(config, functionKey, now?)`: enabled, non-suspended
  `profile-id` values from local `functions` config, in order. Used by apps to
  pin the next profile after soft validation failures (HTTP 200 success does not
  trigger gateway profile walk).
* `parseGatewayJson<T = unknown>(text, context): T`: parse JSON or throw a
  context-specific error. The type parameter does not validate a schema.
* `describeGatewayError(error, context?): string`: safe public error description for
  configuration, abort, timeout, access, credit, rate-limit and availability errors.
  Optional `context.expectedOutput` / `context.functionKey` keeps “all profiles failed”
  messages modality-correct (text / image / video).
* `GatewayParams`, `GatewayResult`, `GatewayMessage`, `GatewayContentPart`,
  `GatewayFile`, `GatewayTransportProgress`, `GatewayDiagnosticEvent`,
  `GatewayIntegration`, `GatewayGenerationContext`, `AiDebugLogger`: public types.

Generation errors are wrapped in `AiGenerationError` with gateway generation ID
and local request ID. Structured console logs contain metadata, not request
payloads. Diagnostic payloads still contain user content after credential
redaction; restrict who can see them.

### `createGatewayEventStream(run, options?): Response`

`run(send)` returns a promise; `send(event)` serializes a single JSON SSE event.
`options.heartbeatMs` is an integer from 1 through 2147483647, default
`DEFAULT_HEARTBEAT_MS = 15000`. A separate timer emits
`data: {"type":"heartbeat"}\n\n` even when upstream generation is silent.
It does not invent progress bytes.

The response has:

* `Content-Type: text/event-stream; charset=utf-8`
* `Cache-Control: private, no-store, no-transform`
* `X-Accel-Buffering: no`

The helper does not invent start/complete events; the caller owns those shapes.
Thrown action errors become `{ type: "error", error: message }` and the stream
closes. Pass only safe application errors. Timers stop on completion, error or
consumer cancellation; late sends after cancellation are ignored. Cancelling
the response does **not** automatically cancel `run` or its AI request: pass an
appropriate signal separately. Existing CSD action cancellation policies remain
unchanged.

## Exact fallback and timeout behavior

| Condition | Current behavior |
| --- | --- |
| Primary HTTP non-2xx response | Read error body, then try secondary |
| Fetch/network/TLS handshake failure | Try the other site |
| Caller abort/deadline | Fail immediately; do not start fallback |
| Both sites fail | Reject with safe error and generation/request IDs |
| Last site's HTTP response succeeded | Next call still starts on primary (per-call state; no cross-call sticky) |
| Primary transport fails mid-call | Same call may fall back to secondary; text stream idle may flip preference once within that call. `AIGATEWAY_FALLBACK_RESUME_PRIMARY_SEC` only affects that in-call resume timer |
| HTTP 200 contains JSON/SSE error, invalid output, or body interruption | Surface the failure; **no site replay after accepted response headers** |
| First provider profile fails (transport/gateway error) | Gateway-managed profile walk when `profileId` is omitted |
| Soft schema/field validation fails after HTTP 200 | Prefer aigateway function Response JSON schema + Schema retries; apps may still normalize |

Each site is attempted at most once per generation. An error response body
that never terminates can delay fallback until a caller/runtime timeout.
Redirect handling follows the runtime's `fetch` behavior; use only trusted
configured gateway endpoints.

The transport and browser SSE reader add **no application deadline**.
This is not a guarantee of unlimited duration: Node fetch, proxies, providers,
hosting limits and explicit action signals can still terminate a request.
CSD's existing action timeouts are preserved. Route `maxDuration` declarations
remain 300 seconds for synthesis/grading, 480 for covers and 600 for inquiry;
enforcement depends on hosting. Nginx configs and platform limits must be
reviewed separately. Heartbeats prevent idle gaps only on the hop carrying them;
the browser-facing timer does not keep a silent upstream connection alive.

Profile fallback is **not guaranteed for every possible reason**: disabled
functions, invalid tokens, exhausted/suspended profiles and terminal validation
errors may stop before another profile is available. The local profile test
verifies CSD's handling of gateway attempt telemetry, not the gateway's internal
selection algorithm. See the controlled live fixture procedure below.

## Validation

See [test scripts, live fixture setup and limits](../../../scripts/tests/README.md)
and the [browser API](../aigateway-client/README.md).
