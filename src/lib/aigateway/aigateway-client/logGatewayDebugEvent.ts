/**
 * Mirror AI Gateway debug feed events into the browser console.
 * Failover / resume / terminal failure stages use console.warn so Next.js
 * DevTools does not treat handled provider failures as uncaught Console Errors.
 */
export function logGatewayDebugEvent(
  event: { requestId: string; timestamp: string; functionKey: string; stage: string },
  detail: Record<string, unknown>,
): void {
  const prefix = `[AI Gateway ${event.requestId}] ${event.timestamp} ${event.functionKey} ${event.stage}`;
  if (event.stage === "endpoint_resume_primary") {
    console.warn("[AI Gateway]", "resume primary gateway after sticky-fallback cooldown", detail);
    return;
  }
  if (event.stage === "endpoint_error" && detail.willFallback === true) {
    console.warn("[AI Gateway]", "gateway transport failure — falling back to secondary", detail);
    return;
  }
  if (event.stage === "endpoint_selected" && detail.stickyFallback === true) {
    console.warn("[AI Gateway]", "sticky fallback to secondary gateway; will resume primary after cooldown", detail);
    return;
  }
  if (event.stage === "endpoint_sticky_fallback") {
    console.warn("[AI Gateway]", "staying on secondary gateway until primary resume cooldown", detail);
    return;
  }
  if (event.stage === "error" || event.stage === "endpoint_error") {
    const reason = typeof detail.reason === "string"
      ? detail.reason
      : (typeof detail.message === "string" ? detail.message : JSON.stringify(detail));
    // warn (not error): failures are already surfaced in the AI debug drawer / UI toasts.
    console.warn(`${prefix}: ${reason || "AI Gateway request failed."}`);
    return;
  }
  console.log(prefix, detail);
}
