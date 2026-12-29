# AI Gateway browser/shared utilities

This directory is browser-safe: no tokens, configuration files, authentication,
Node runtime imports or direct browser-to-gateway calls. Browsers call
authenticated CSD routes; only the server calls the gateway.

Copy this directory together with [aigateway-server](../aigateway-server/README.md)
for reuse. The type-only gateway exports are erased from browser bundles.

## Files and API

| Export | Signature / behavior |
| --- | --- |
| `readGatewayStream<T>` | `(response: Response, description: string, onEvent: (event: T) => void, onHeartbeat?: () => void): Promise<void>` |
| `HeartbeatEvent` | `{ type: "heartbeat" }` |
| `StreamLineBuffer` | `push(chunk, onLine): void`, `finish(onLine): void` |
| `AiGenerationError` | `new AiGenerationError(genId, requestId, message)`; preserves both identifiers without duplicating prefixes |
| `AiGenerationFailure` | `{ success: false, error: string, genId: string, requestId: string }` |
| `unwrapAiResult<T>` | `(result: T \| AiGenerationFailure): T`; throws `AiGenerationError` for a serialized failure |
| `GenerationStatus` | Class for generation UI state: phases, step label, bytes, elapsed time, abort signal. No React dependency. |
| Gateway types | `GatewayMessage`, `GatewayContentPart`, `GatewayFile`, `GatewayParams`, `GatewayTransportProgress`, `GatewayDiagnosticEvent`, `GatewayResult` |
| Duration ETA | `estimateTaskDurationMs`, `fallbackDurationEstimateMs`, `applyGatewayDurationEstimate`, `spokenCharCount` — pure helpers for provider/model/input-length forecasts (optional stats from `POST /v1/system/estimate`) |

Implementation files: [stream.ts](./stream.ts),
[stream-line-buffer.ts](./stream-line-buffer.ts), [errors.ts](./errors.ts),
[generationStatus.ts](./generationStatus.ts), [estimate.ts](./estimate.ts).
[index.ts](./index.ts) exposes the complete API (except the React control).

### Generation status UI

Import the React control from
[GenerationStatusControl.tsx](./GenerationStatusControl.tsx) in client
components only (kept out of `index.ts` so server bundles stay React-free):

```tsx
import { GenerationStatusControl } from "@/lib/aigateway-client/GenerationStatusControl";

<GenerationStatusControl
  language={language}
  size="lg"                 // "sm" | "md" | "lg" — sm hides phase fraction & uses compact type
  running={isGenerating}
  step={progressText}
  receivedBytes={streamedBytes}
  phaseIndex={1}
  phaseCount={4}            // <= 1 hides "Phase N of M" and the phase bar
  idleLabel="Generate"
  onClick={handleGenerate}
  onStop={abort}            // optional — when set, the button morphs to Stop
/>
```

Status row is full width: step · phase on the left, bytes · elapsed on the right.
Token-budget percentages are intentionally not shown.

### Compulsory-field validation errors

`CompulsoryFieldValidationError` / `isCompulsoryFieldValidationError` in
[fieldMissingRetry.ts](./fieldMissingRetry.ts) mark local parse failures for
missing or wrong-type required JSON fields. Structural repairs and profile
failover are configured on the AI Gateway function (**Response JSON schema** +
**Schema retries** in admin). Invalid JSON envelopes are left to the app.

### Debug drawer

Show/hide follows `ENABLE_DEBUG_SIDEBAR` (`parseEnableDebugSidebar` in
[debugLevel.ts](./debugLevel.ts)). Server-console verbosity and expandable AI
error-dialog details follow `VERBOSE_DEBUG_LEVEL` (`parseVerboseDebugLevel`).
When the sidebar is enabled (`>= 1`), the drawer always shows full AI Gateway
diagnostics regardless of `VERBOSE_DEBUG_LEVEL`. After **Full response**, the
drawer also shows **Aggregated response** (decoded `full_response` / `response`)
with click-to-zoom images when present. Pass both numbers in from the server;
this folder does not read the environment itself.

| `ENABLE_DEBUG_SIDEBAR` | Drawer |
| --- | --- |
| `0` | Completely off. Ctrl+Shift+/ does nothing. |
| `1` | Ctrl+Shift+/ toggles. Starts closed on each page load. No auto-open. Full diagnostics in the drawer. |
| `2` | Ctrl+Shift+/ toggles. Auto-opens when an AI Gateway request starts after this page load; stays open until the user closes it. Minimizing keeps the header collapsed; new requests do not expand it. Full diagnostics in the drawer. |

| `VERBOSE_DEBUG_LEVEL` | Logging |
| --- | --- |
| `0` | Server console quiet; error dialogs show Gen ID + message only. Sidebar (when enabled) still shows full diagnostics. |
| `1`–`5` | Same 1–5 scheme as aigateway (errors → warnings/decisions → info → truncated bodies → full bodies/stream) for server console and the feed when the sidebar is off. |

The shortcut accepts both `/` and `?` (Shift+/ on many layouts). The pin is not
restored from session storage after a reload. React pieces stay out of `index.ts`:

```tsx
import { parseEnableDebugSidebar, parseVerboseDebugLevel } from "@/lib/aigateway-client/debugLevel";
import { DebugVisibilityProvider } from "@/lib/aigateway-client/debugVisibility";
import { DebugGenerationActivityContext, renderDebugDrawer, useDebugDrawerState } from "@/lib/aigateway-client/DebugDrawer";
```

`DebugVisibilityProvider` owns the key handler (`sidebarMode` + `verboseLevel`).
`useDebugDrawerState(sidebarMode)` decides whether the panel is open.
`renderDebugDrawer` is the shared panel. Call `DebugGenerationActivityContext`
with `true` when a generation starts so mode `2` can auto-open. Ending the
generation does not close the drawer.

### Reading a stream

```ts
import { readGatewayStream } from "./aigateway-client";

type Event =
  | { type: "progress"; receivedBytes: number }
  | { type: "complete"; result: { text: string; images: string[] } }
  | { type: "error"; error: string };

const response = await fetch("/api/your-generation-route", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ topic: "Validated user input" }),
  signal: abortController.signal,
});
let completed = false;
await readGatewayStream<Event>(response, "Generation", event => {
  if (event.type === "error") throw new Error(event.error);
  if (event.type === "complete") {
    completed = true;
    // Validate the application's result shape before using it.
  }
}, () => {
  // Optional liveness indicator, NOT an AI progress/byte increment.
});
if (!completed) throw new Error("Generation ended without a complete event.");
```

The reader:

* Rejects HTTP non-2xx responses and missing bodies.
* Decodes fragmented UTF-8, LF/CRLF lines and an unterminated final line.
* Handles the bridge's **one JSON value per `data:` line** protocol, not general
  multi-line SSE payloads. Ignores comments, metadata and `[DONE]`.
* Routes JSON heartbeat events only to `onHeartbeat`; application events go to
  `onEvent`. Application error/complete handling remains the caller's job.
* Rejects malformed JSON and callback errors; cancels/releases the reader when
  finished or failed.
* Adds no timeout, automatic retries, content-schema validation, or automatic
  success on EOF. `T` is a TypeScript contract, not runtime validation.

`StreamLineBuffer` buffers only the unfinished line using fragments, avoiding
quadratic concatenation of large fragmented image events. Use `TextDecoder`
before feeding it bytes.

## CSD wiring and compatibility

* [inquiry-generation.ts](../inquiry-generation.ts) is the typed feature adapter
  for case/voice generation. It uses the shared reader and requires completion.
* The exam creation client uses the same reader for synthesis, grading and
  cover streams, preserving their different completion/progress shapes.
* [ai-generation-error.ts](../ai-generation-error.ts) and
  [stream-line-buffer.ts](../stream-line-buffer.ts) retain the old public paths as
  re-exports, so existing actions and clients share the same classes.
* Existing server-action wrappers, UI diagnostics components and feature
  adapters remain outside these generic folders.

See [server heartbeat/timeout semantics](../aigateway-server/README.md) and
[test commands](../../../scripts/tests/README.md).
