import { throwIfAborted, isAbortError } from "./abort";
import { StreamLineBuffer } from "./stream-line-buffer";

export type HeartbeatEvent = { type: "heartbeat" };

/** Read the gateway bridge's single-line JSON SSE events, with no request deadline. */
export async function readGatewayStream<T>(
  response: Response,
  description: string,
  onEvent: (event: T) => void,
  onHeartbeat?: () => void,
  signal?: AbortSignal,
  onBytes?: (byteLength: number) => void,
): Promise<void> {
  throwIfAborted(signal);
  if (!response.ok) throw new Error(`${description} failed: HTTP ${response.status}`);
  if (!response.body) throw new Error(`${description} response did not include a stream.`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const lines = new StreamLineBuffer();
  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const data = trimmed.slice(5).trim();
    if (data === "[DONE]") return;
    const event: unknown = JSON.parse(data);
    if (event && typeof event === "object" && "type" in event && event.type === "heartbeat") {
      onHeartbeat?.();
    } else {
      onEvent(event as T);
    }
  };
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort);
  try {
    while (true) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      if (done) break;
      if (value?.byteLength) onBytes?.(value.byteLength);
      lines.push(decoder.decode(value, { stream: true }), handleLine);
    }
    throwIfAborted(signal);
    lines.push(decoder.decode(), handleLine);
    lines.finish(handleLine);
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) {
      throw signal?.reason ?? new DOMException("The operation was aborted", "AbortError");
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
}
