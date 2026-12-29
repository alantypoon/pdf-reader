/**
 * Count the real request and response bodies of the fetches in one generation.
 * Sent is the body handed to fetch. Received is the body bytes the app reads back.
 */

export type FetchTrafficListener = {
  /** Row that owns a request starting at this moment. */
  taskId?: () => string | null;
  onSent: (bytes: number, taskId: string | null) => void;
  onReceived: (bytes: number, taskId: string | null) => void;
};

let listener: FetchTrafficListener | null = null;
let depth = 0;
let restoreFetch: (() => void) | null = null;

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (typeof init?.method === "string" && init.method.trim()) return init.method.toUpperCase();
  if (typeof Request !== "undefined" && input instanceof Request) return input.method.toUpperCase();
  return "GET";
}

async function bodyInitSize(body: BodyInit | null | undefined): Promise<number> {
  if (body == null) return 0;
  if (typeof body === "string") return new TextEncoder().encode(body).byteLength;
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
    return new TextEncoder().encode(body.toString()).byteLength;
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) return body.size;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    // Snapshot the multipart body the browser will send, including boundaries.
    const probe = new Request("https://inquiry-studio.invalid/body-size", { method: "POST", body });
    return (await probe.arrayBuffer()).byteLength;
  }
  return 0;
}

/** Exact outgoing body size. FormData is measured as the multipart payload. */
export async function outgoingBodySize(input: RequestInfo | URL, init?: RequestInit): Promise<number> {
  if (init && "body" in init) return bodyInitSize(init.body);
  if (typeof Request !== "undefined" && input instanceof Request) {
    const method = input.method.toUpperCase();
    if (method === "GET" || method === "HEAD") return 0;
    try {
      return (await input.clone().arrayBuffer()).byteLength;
    } catch {
      return 0;
    }
  }
  return 0;
}

function tapResponse(response: Response, onBytes: (bytes: number) => void): Response {
  if (!response.body) return response;
  if (response.status === 204 || response.status === 205 || response.status === 304) return response;
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = response.body.getReader();
  } catch {
    return response;
  }
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        if (value.byteLength) onBytes(value.byteLength);
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  // Drop encoding and length. fetch() already decoded the body; those headers
  // describe the compressed payload, not the bytes we pass on.
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.delete("transfer-encoding");
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Measure every POST (and other non-GET) fetch until the returned function runs.
 * Overlapping generations share one wrapper; each keeps the listener it started with.
 */
export function observeFetchTraffic(next: FetchTrafficListener): () => void {
  if (typeof window === "undefined") return () => {};
  listener = next;
  depth += 1;
  if (!restoreFetch) {
    const original = window.fetch.bind(window);
    const wrapped: typeof window.fetch = async (input, init) => {
      const method = requestMethod(input, init);
      if (method === "GET" || method === "HEAD") return original(input, init);
      const active = listener;
      const taskId = active?.taskId?.() ?? null;
      let sent = 0;
      try {
        sent = await outgoingBodySize(input, init);
      } catch {
        sent = 0;
      }
      if (sent > 0) active?.onSent(sent, taskId);
      const response = await original(input, init);
      return tapResponse(response, bytes => active?.onReceived(bytes, taskId));
    };
    window.fetch = wrapped;
    restoreFetch = () => {
      if (window.fetch === wrapped) window.fetch = original;
      restoreFetch = null;
    };
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    depth = Math.max(0, depth - 1);
    if (listener === next) listener = null;
    if (depth === 0) restoreFetch?.();
  };
}
