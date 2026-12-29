import "server-only";
import { isAbortError } from "@/lib/aigateway-client/abort";

export const DEFAULT_HEARTBEAT_MS = 15_000;

export function createGatewayEventStream(
  run: (send: (event: unknown) => void, signal: AbortSignal) => Promise<void>,
  {
    heartbeatMs = DEFAULT_HEARTBEAT_MS,
    signal: requestSignal,
  }: { heartbeatMs?: number; signal?: AbortSignal } = {},
): Response {
  if (!Number.isSafeInteger(heartbeatMs) || heartbeatMs <= 0 || heartbeatMs > 2_147_483_647) {
    throw new RangeError("heartbeatMs must be a positive integer no greater than 2147483647.");
  }
  const encoder = new TextEncoder();
  const abortController = new AbortController();
  let closed = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const stop = () => {
    closed = true;
    clearInterval(heartbeat);
  };

  const abortJob = (reason?: unknown) => {
    if (!abortController.signal.aborted) {
      abortController.abort(reason ?? new DOMException("The operation was aborted", "AbortError"));
    }
    stop();
  };

  if (requestSignal) {
    if (requestSignal.aborted) abortJob(requestSignal.reason);
    else requestSignal.addEventListener("abort", () => abortJob(requestSignal.reason), { once: true });
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: unknown) => {
        if (!closed) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      heartbeat = setInterval(() => send({ type: "heartbeat" }), heartbeatMs);
      try {
        await run(send, abortController.signal);
      } catch (error) {
        if (!isAbortError(error) && !abortController.signal.aborted) {
          send({ type: "error", error: error instanceof Error ? error.message : String(error) });
        }
      } finally {
        if (!closed) controller.close();
        stop();
      }
    },
    cancel(reason) {
      // Client disconnected / fetch aborted — stop upstream AI work too
      abortJob(reason);
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "private, no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
