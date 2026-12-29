/** Shared deadline for every AI generation, on the browser and on the Next server. */
export const AI_GENERATION_TIMEOUT_MS = 30 * 60 * 1000;

/** 30-minute generation deadline, also aborted when `signal` aborts. */
export function aiGenerationSignal(signal?: AbortSignal | null): AbortSignal {
  return withTimeoutSignal(AI_GENERATION_TIMEOUT_MS, signal);
}

/** True for fetch/stream/user abort (DOMException or Error named AbortError). */
export function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  if (typeof error === "string" && /aborted|abort/i.test(error)) return true;
  return false;
}

export function throwIfAborted(signal?: AbortSignal | null): void {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
  }
}

/** Combine timeout + optional request abort into one signal. */
export function withTimeoutSignal(timeoutMs: number, signal?: AbortSignal | null): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([timeout, signal]);
  // Fallback when AbortSignal.any is unavailable
  const controller = new AbortController();
  const forward = (source: AbortSignal) => {
    if (source.aborted) controller.abort(source.reason);
    else source.addEventListener("abort", () => controller.abort(source.reason), { once: true });
  };
  forward(timeout);
  forward(signal);
  return controller.signal;
}

/**
 * Rejects when `signal` aborts (server actions and other non-fetch work).
 * The underlying promise may still complete server-side.
 */
export async function raceAbort<T>(signal: AbortSignal | null | undefined, promise: Promise<T>): Promise<T> {
  if (!signal) return promise;
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort);
    promise.then(
      value => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) {
          reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
        } else {
          resolve(value);
        }
      },
      error => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
