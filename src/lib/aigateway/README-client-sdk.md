# AI Gateway client reuse

Instructions for a coding agent adding this TypeScript client to another application.
The source of truth is Inquiry Studio:

- `src/lib/aigateway-client/` — browser-safe helpers
- `src/lib/aigateway-server/` — Node transport that calls AI Gateway

Copy those two directories and keep them siblings. Write a thin app adapter in the
destination app. Do not copy Inquiry Studio's routes, prompts, auth, or logging.

The folder READMEs (`aigateway-client/README.md`, `aigateway-server/README.md`) are
the API reference. This file is the integration order. Where they disagree with
the code about imports, follow this file.

## What this kit does

The server client sends `system-token` to AI Gateway, fails over between two
configured endpoints, and decodes JSON, single-line JSON SSE, and NDJSON. The
browser never sees the token. Browsers call your authenticated routes. Your route
uses `createGatewayEventStream` to forward progress. The browser uses
`readGatewayStream` to read that SSE response.

Prompts, provider profiles, and response JSON schema live on AI Gateway under a
`function_key`. This client sends `function-key` and messages. It does not store
prompts.

## Copy set

Copy both directories in full, except the dated snapshot.

| Copy | Role |
| --- | --- |
| `aigateway-client/` | Stream reader, abort helpers, errors, duration estimates, generation status, optional React debug UI |
| `aigateway-server/gateway.ts` | `createGatewayClient` and the transport |
| `aigateway-server/event-stream.ts` | Browser-facing SSE response |
| `aigateway-server/index.ts` | Server entry (`import "server-only"`) |
| `aigateway-server/README.md` | API reference |

Do not copy:

- `aigateway-server/gateway-20261123.ts` — frozen snapshot
- `src/lib/ai-gateway.ts`, `ai-gateway-config.ts`, `ai-debug.ts`, `ai-generation.ts` — Inquiry Studio wiring (env names, catalog cache, Mongo log, debug auth)
- `src/lib/gateway-stream-channel.ts`, `gateway-stream-text.ts`, `schema-error-channel.ts` — Inquiry Studio live-drawer channels. Replace them with the stubs below
- `src/lib/ai-generation-error.ts`, `stream-line-buffer.ts` — re-export shims for old import paths
- Feature adapters (`inquiry-generation.ts`, `storybook-*.ts`, exam actions) and `aigateway-system-config/` — this app's prompts and product logic
- `docs/aigateway-functions.md` — Inquiry Studio's function catalog, not the client

Place the two folders as siblings. `aigateway-client/index.ts` type-imports
`../aigateway-server/gateway`. A normal Next.js layout is:

```text
src/lib/aigateway-client/
src/lib/aigateway-server/
```

If `@/*` maps to `src/*`, existing `@/lib/aigateway-client/...` imports inside
these folders keep working. Any other layout must use the relative imports in
the next section.

## Make the copy compile

Two imports reach outside the copy set. Fix them before writing app code.

### 1. Relative abort import

`aigateway-server/event-stream.ts` currently imports:

```ts
import { isAbortError } from "@/lib/aigateway-client/abort";
```

That resolves only when the folders live at `src/lib/` and `@/*` maps to `src/*`.
Replace it with:

```ts
import { isAbortError } from "../aigateway-client/abort";
```

### 2. Stub the Inquiry Studio side channels

`aigateway-server/gateway.ts` imports:

```ts
import { openGatewayStreamCall, type GatewayStreamCallSink } from "../gateway-stream-channel";
import { reportSchemaValidationError } from "../schema-error-channel";
```

Those modules are not part of the kit. Generation still works without them:
`openGatewayStreamCall` is only used as `streamSink?.note(...)`, and schema
errors already go to `GatewayParams.onSchemaError`. Add these two files next to
the folders (same parent directory).

`gateway-stream-channel.ts`:

```ts
export type GatewayStreamCallSink = {
  text: (value: string) => void;
  thinking: (chunk: string) => void;
  note: (line: string) => void;
};

export function openGatewayStreamCall(
  _functionKey: string,
  _callId: string,
): GatewayStreamCallSink | null {
  return null;
}
```

`schema-error-channel.ts`:

```ts
export function reportSchemaValidationError(_message: string): void {}
```

Do not copy Inquiry Studio's real channel files to get past the compiler. They
use `globalThis` keys named `__inquiryStudioGatewayStreamSessions` and
`__inquiryStudioSchemaErrorListeners`, and they format text for Inquiry Studio's
debug drawer. If this app needs the same live combined stream later, port that
behavior behind your own listener and rename the global keys.

Leave `import "server-only"` in place on Next.js. If the package is missing,
add the `server-only` dependency. Outside Next.js, delete those imports only
after you have another way to keep `aigateway-server` out of the browser bundle.
`gateway.ts` imports `node:crypto` and reads the system token.

## Runtime

- Node 20 or newer: `fetch`, `Response`, Web Streams, `TextDecoder`, `AbortSignal`, `AbortSignal.timeout`, `Buffer`, `node:crypto`.
- One `createGatewayClient(...)` instance per process. Do not construct a new client on every request. Each call still starts on the primary endpoint; fallback stays inside that call.
- `readConfig()` is synchronous. It may throw.
- `redactDebugValue` is required. It must strip credentials from objects, strings, and embedded JSON. Do not pass an identity function.
- Browser code may import `aigateway-client`. It must not import `aigateway-server` as a value. The type re-exports in `aigateway-client/index.ts` are type-only; keep them that way.
- React files stay out of `aigateway-client/index.ts` on purpose: `GenerationStatusControl.tsx`, `DebugDrawer.tsx`, `debugVisibility.tsx`. Import those only from client components. They need `react` and `lucide-react`.

## App adapter you write

Do not copy `ai-gateway.ts`. Write your own module that holds env access and
the singleton. Example shape:

Minimal setup — only `AIGATEWAY_SYSTEM_TOKEN` is required in `.env`:

```ts
import "server-only";
import { createGatewayClientFromEnv } from "@/lib/aigateway-server/gateway";

export const {
  generateGateway,
  editGatewayVideo,
  generateFishDramaSpeech,
  estimateGatewayDuration,
  listFunctionProfileIds,
  listUsableFunctionProfiles,
  resolveFunctionProfile,
  resolveFunctionProfileByProviderModel,
  resolveFunctionMaxOutputVideoDuration,
} = createGatewayClientFromEnv();
```

Defaults (overridable): `AIGATEWAY_PRIMARY_URL=https://gentle.aied.hku.hk`,
`AIGATEWAY_GENERATE_PATH=/v1/system/generate`,
`AIGATEWAY_SECONDARY_PATH=/aigateway`,
`AIGATEWAY_CONFIG_PATH=/v1/system/config`,
`AIGATEWAY_STREAM_IDLE_TIMEOUT_SEC=120`,
`AIGATEWAY_FALLBACK_RESUME_PRIMARY_SEC=1800`,
`AIGATEWAY_HEADERS_TIMEOUT_SEC=180`.
Full table: [`docs/AIGateway-env-constants.md`](../docs/AIGateway-env-constants.md)
(same file under `/var/www/html/aigateway/docs/` on the gateway host).

Manual `createGatewayClient` is still supported when you need a custom
`readConfig` / redactor:

```ts
import { createGatewayClient, gatewayReadConfigFromEnv } from "@/lib/aigateway-server/gateway";

export const gateway = createGatewayClient({
  readConfig: () => gatewayReadConfigFromEnv(process.env, { functions: [] }),
  origin: () => {
    const raw = (process.env.APP_ORIGIN || "").trim();
    if (!raw) return undefined;
    try {
      return new URL(raw).origin;
    } catch {
      return undefined;
    }
  },
  redactDebugValue: (value, secrets) => {
    // strip system token and other secrets before diagnostics
    return value;
  },
});
```

Config keys the transport reads:

| Key | Required | Meaning |
| --- | --- | --- |
| `primary-gateway` | Yes | Primary base URL (SDK appends `AIGATEWAY_GENERATE_PATH`) |
| `secondary-gateway` | Yes | Secondary base URL/path. Used when the primary transport fails |
| `system-token` | Yes | AI Gateway system token. Server only |
| `functions` | No | Catalog array from `GET /v1/system/config`. Profile helpers read it. Generation does not |

Endpoints must be `http:` or `https:`, with no userinfo, query, or fragment.
`AIGATEWAY_GENERATE_PATH` (default `/v1/system/generate`) is appended unless the
path already ends with it. A root-relative value such as `/aigateway` resolves
with `origin()`, against the site origin, not against an app subpath. Prefer
`APP_URL` / `APP_ORIGIN` / `CLIENT_URL` / `NEXTAUTH_URL` for that origin.

Optional `GatewayIntegration` hooks:

| Hook | When |
| --- | --- |
| `createDebugLogger(functionKey, requestId, secrets)` | Return `(stage, detail, level) => void`. You sanitize and authorize before storing |
| `trackGeneration({ genId, requestId, debug? })` | Mutable context; the transport fills gateway ids as the call proceeds |
| `recordGeneration(entry)` | Called with genId, requestId, functionKey, duration, ok, usage. Must not throw |

### Function catalog

The transport does not fetch the catalog. If you need profile ids, model caps,
or duration context, fetch it yourself and put the `functions` array on the
object `readConfig()` returns.

```http
GET {gateway-base}/v1/system/config
Authorization: Bearer {system-token}
Accept: application/json
```

The payload has a `functions` array. Cache it in memory. Profile helpers expect
entries shaped like `{ "<function-key>": { enabled, profiles: [...] } }`.
Each profile uses `profile-id`, `provider`, `model`, optional `enabled: false`,
optional `dt-suspend-until`, and optional `max_num_input_images` /
`max_output_video_duration`.

`listFunctionProfileIds` and `listUsableFunctionProfiles` return nothing when
`functions` is missing. `generateGateway` still works: omit `profileId` and the
gateway walks profiles.

## Server route

Authenticate and validate input before calling the gateway. Pass the stream's
abort signal into `generateGateway`. Cancelling the HTTP response aborts that
signal; the transport does not watch the raw request unless you pass it.

```ts
import { createGatewayEventStream } from "@/lib/aigateway-server/event-stream";
import { generateGateway } from "@/lib/your-app/ai-gateway";

export async function POST(request: Request) {
  // Authenticate the user and validate the body first.
  const body = await request.json();
  return createGatewayEventStream(async (send, signal) => {
    const result = await generateGateway({
      functionKey: "your-registered-function",
      messages: [{ role: "user", content: String(body.input || "") }],
      stream: true,
      expectedOutput: "text",
      reportProgress: true,
      signal,
      onProgress: ({ receivedBytes, text }) => {
        send({ type: "progress", receivedBytes, textLength: text.length });
      },
    });
    send({ type: "complete", result: { text: result.text, genId: result.genId } });
  }, { signal: request.signal });
}
```

`createGatewayEventStream` emits `data: {"type":"heartbeat"}\n\n` every 15
seconds (`DEFAULT_HEARTBEAT_MS`). It does not invent progress, start, or
complete events. A thrown error becomes `{ type: "error", error: message }`
unless the error is an abort. Send only messages that are safe to show the user.
`describeGatewayError(error, { expectedOutput, functionKey })` is the safe
formatter for gateway failures.

Response headers: `Content-Type: text/event-stream; charset=utf-8`,
`Cache-Control: private, no-store, no-transform`, `X-Accel-Buffering: no`.

Set the route's `maxDuration` to match the longest call you allow. This client
does not add its own fetch deadline. `aiGenerationSignal()` is a 30-minute
`AbortSignal` you can pass yourself (`AI_GENERATION_TIMEOUT_MS`).

## Browser reader

```ts
import { readGatewayStream } from "@/lib/aigateway-client/stream";
import { aiGenerationSignal, isAbortError } from "@/lib/aigateway-client/abort";

type Event =
  | { type: "progress"; receivedBytes: number; textLength: number }
  | { type: "complete"; result: { text: string; genId: string } }
  | { type: "error"; error: string };

const signal = aiGenerationSignal(userAbortController.signal);
const response = await fetch("/api/your-generation-route", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ input: "validated user input" }),
  signal,
});

let completed = false;
await readGatewayStream<Event>(response, "Generation", (event) => {
  if (event.type === "error") throw new Error(event.error);
  if (event.type === "complete") completed = true;
}, undefined, signal);
if (!completed) throw new Error("Generation ended without a complete event.");
```

`readGatewayStream` rejects non-2xx responses and a missing body. It decodes
fragmented UTF-8 and LF/CRLF, and it accepts one JSON value per `data:` line.
It ignores SSE comments, other SSE fields, and `[DONE]`. Heartbeat objects go to
`onHeartbeat` only. Malformed JSON and callback throws reject the promise.
EOF is not success. `T` is a TypeScript contract, not runtime validation.
Validate the application payload before storing it.

Abort helpers in `aigateway-client/abort.ts`:

| Export | Use |
| --- | --- |
| `AI_GENERATION_TIMEOUT_MS` | 30 minutes |
| `aiGenerationSignal(signal?)` | Timeout combined with an optional user abort |
| `withTimeoutSignal(ms, signal?)` | Same combination for a custom timeout |
| `isAbortError(error)` | `DOMException` / `Error` named `AbortError`, or an abort-like string |
| `throwIfAborted(signal)` | Throw the abort reason when already aborted |
| `raceAbort(signal, promise)` | Reject when `signal` aborts. The underlying work may still finish |

Server actions that return `{ success: false, error, genId, requestId }` should
be passed through `unwrapAiResult` (`aigateway-client/errors.ts`). That throws
`AiGenerationError`, which keeps both ids on the error and in the message.
`presentAiGenerationError` moves a `profile N (provider/model): ...` line to the
front for short UI previews.

## `generateGateway`

```ts
generateGateway({
  functionKey: string,          // required, registered on AI Gateway
  messages: GatewayMessage[],   // { role: "user" | "assistant", content: string | parts }
  stream?: boolean,             // default false; decoding also follows the response content type
  files?: GatewayFile[],        // { name, mime_type, data_url, role?: "first" | "last" }
  links?: string[],             // http(s) URLs for ETT-style extraction functions
  duration?: number,            // video seconds; the gateway clamps to the model
  profileId?: string,           // pin one profile; omit to let the gateway walk profiles
  requiredJsonKeys?: string[],
  responseJsonSchema?: Record<string, unknown>,
  expectedOutput?: "text" | "image" | "video" | "any", // default "any"
  reportProgress?: boolean,
  signal?: AbortSignal,
  onProgress?,                  // accumulated text, images, bytes, thinking/reasoning chunks
  onTransportProgress?,         // received bytes, including failed HTTP bodies
  onVideoChainProgress?,        // multi-clip video status
  onProfileSelected?,
  onDiagnostic?,                // redacted; stages: request, chunk, thinking, reasoning, response
  onSchemaError?,               // schema mismatch text, including mid-retry notices
  onRequestRetry?,              // same-gateway retry after a headers/TTFB timeout
}): Promise<GatewayResult>
```

`GatewayResult` is `{ text, images, videos, profileId, provider?, model?, genId, usage? }`.
Images and videos may be `data:` URLs or remote URLs. This layer does not check
your JSON schema. A missing expected modality rejects with
`Gateway response did not contain expected <mode> output.` For `expectedOutput:
"video"`, either a video or an image satisfies the check.

### `extractOrDescribeGateway` (ETT-others)

For systems that register both `text-extraction` and `text-description`
(e.g. ETT-others):

```ts
const result = await gateway.extractOrDescribeGateway({
  messages,           // same shape as generateGateway
  files,              // image attachments
  // extractFunctionKey / describeFunctionKey default to text-extraction / text-description
});
// result.mode === "extraction" | "description"
// result.extractionFallbackReason when mode is "description"
```

Flow: call extraction first; if the answer is empty / a no-text phrase, or the
call fails with thinking_only / invalid JSON / all-profiles-failed, retry the
**same** messages/files with `text-description`. Auth, abort, and transport
errors are not retried. Gateway owns each function's system prompt.

Wire body fields the transport sets: `system-token`, `function-key`, `messages`,
`use_max_tokens: true`, `stream`, optional `files`, `links`, `duration`,
`report_progress`, `profile-id`, `required-json-keys`, `response-json-schema`.

Content parts are `{ type: "text" | "image_url", text?, image_url?: { url } }`.

### Other client methods

| Method | Gateway route | Notes |
| --- | --- | --- |
| `extractOrDescribeGateway({ messages, files, … })` | `POST /v1/system/generate` ×1–2 | `text-extraction` then optional `text-description`; see section above |
| `estimateGatewayDuration({ items, signal? })` | `POST /v1/system/estimate` | Items: `{ id?, functionKey, provider?, model?, profileId?, metrics? }`. Metrics are `chars`, `tokens`, `images`, `seconds`, `segments`. HTTP 404 or 501 returns `[]` so the app can use `fallbackDurationEstimateMs` / `estimateTaskDurationMs` from `aigateway-client/estimate.ts` |
| `editGatewayVideo({ op, videos, startSeconds?, durationSeconds?, fps?, signal? })` | `POST /v1/system/video/edit` | `op` is `concat`, `last_frame`, `extract`, `trim`, or `probe`. Do not spawn ffmpeg in the app |
| `generateFishDramaSpeech({ text, language?, functionKey?, profileId?, signal? })` | `POST /v1/system/generate` | Pass your own `functionKey`. The default `inquiry-storybook-6-page-speech` belongs to Inquiry Studio |
| `listUsableFunctionProfiles(functionKey)` | local config | Needs `functions` on `readConfig()` |
| `resolveFunctionProfile` / `resolveFunctionProfileByProviderModel` | local config | Same |
| `resolveFunctionMaxOutputVideoDuration(functionKey, profileId?)` | local config | Falls back to 5 seconds when the catalog has no cap |

`spokenCharCount` in `estimate.ts` strips SSML tags before a character count.
`applyGatewayDurationEstimate` merges a gateway estimate over a local fallback.
These functions do not call the network.

## Behavior to preserve

- Failover is for transport failure: network errors, TLS failures, and HTTP non-2xx before a usable body. An HTTP 200 that then contains an application error, invalid output, or a broken body does not replay on the other site.
- Caller abort fails immediately and does not start the other site.
- Each site is tried at most once per call. Every call starts on primary. Do not add a process-wide sticky endpoint; parallel calls would pin each other to secondary.
- Video calls, and any call that passes `onVideoChainProgress`, do not fail over on a headers/TTFB timeout. The body can be silent for a long time while a clip renders.
- Profile walking is the gateway's job when `profileId` is omitted. Disabled functions, bad tokens, exhausted profiles, and terminal validation errors may stop before another profile runs. HTTP 200 plus a schema problem is not a transport failure. Prefer the function's response JSON schema and schema retries on the gateway. `CompulsoryFieldValidationError` in `fieldMissingRetry.ts` is only a local marker for your own parser.
- `AIGATEWAY_FALLBACK_RESUME_PRIMARY_SEC` (default 1800, `0` disables) is read by `resumePrimaryCooldownMs`. With per-call state it only affects resume inside that call.
- `AIGATEWAY_STREAM_IDLE_TIMEOUT_SEC` (default 120) and `AIGATEWAY_HEADERS_TIMEOUT_SEC` (default 180) replace the older `*_TIMEOUT_MS` names; the SDK still accepts the MS aliases.
- Heartbeats mean the stream is alive. They are not token progress. `onProgress` byte counts include transport bytes and are not proof that new content arrived.
- Diagnostic callbacks can still contain user content after redaction. Restrict who can see them.

## Optional React UI

Skip this section if the app does not want Inquiry Studio's controls.

- `GenerationStatusControl` — button plus status row. Props include `language` (`"en"` | `"zh"`), `size` (`"sm"` | `"md"` | `"lg"`), `running`, `step`, `receivedBytes`, `phaseIndex`, `phaseCount`, `idleLabel`, `onClick`, `onStop`. The class `GenerationStatus` has no React dependency and is exported from `aigateway-client/index.ts`.
- Debug drawer — the folder does not read the environment. Pass numbers in from the server. `parseEnableDebugSidebar`: `0` off, `1` toggle with Ctrl+Shift+/ (or `?`), `2` also auto-opens when a generation starts. `parseVerboseDebugLevel`: `0`–`5`. When the sidebar is on, the drawer shows full diagnostics regardless of the verbose level. Wire `DebugVisibilityProvider`, `useDebugDrawerState`, and `renderDebugDrawer` from `DebugDrawer.tsx`. Call the generation-activity context with `true` when a request starts. Closing is manual.

`logGatewayDebugEvent` mirrors a debug feed to the browser console. It is not required for generation.

## Security checklist

- Keep `system-token` on the server. Do not log it, return it, or put it in client state.
- Authorize every generation route before `generateGateway`.
- Validate model output before saving it. `parseGatewayJson` only checks that the text is JSON.
- `redactDebugValue` must run on every diagnostic payload.
- `recordGeneration` and debug loggers must not throw.
- Do not point `primary-gateway` or `secondary-gateway` at an untrusted host. Redirects follow `fetch`.
