import { AiGenerationError } from "./errors";
import { isAbortError } from "./abort";

/**
 * True when extraction returned no usable transcription (empty or a soft
 * no-text sentence). Long answers are treated as real text.
 */
export function isNoTextExtractionAnswer(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (/^NO_TEXT$/i.test(trimmed)) return true;
  if (trimmed.length > 240) return false;
  const lower = trimmed.toLowerCase().replace(/["'`]/g, "");
  return (
    /no text to extract/.test(lower)
    || /no readable text/.test(lower)
    || /contains no text/.test(lower)
    || /there is no text/.test(lower)
    || /no text (?:found|present|detected|available|visible)/.test(lower)
    || /(?:image|picture|photo|screenshot) (?:has|contains) no text/.test(lower)
    || /nothing to extract/.test(lower)
    || /unable to extract (?:any )?text/.test(lower)
    || /i (?:can'?t|cannot) (?:find|see|extract) (?:any )?text/.test(lower)
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof AiGenerationError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error ?? "");
}

/** Transport / auth failures should not trigger a second paid generation. */
function isNonFallbackTransportError(message: string): boolean {
  if (/aborted|abort(?:ed|ing)?(?:\s|$)/i.test(message) && !/invalid/i.test(message)) {
    return true;
  }
  return (
    /(?:^|[^0-9])(?:401|403|402|429)(?:[^0-9]|$)/.test(message)
    || /timed? ?out|headers timeout|body timeout|connect timeout|UND_ERR_(?:HEADERS|BODY|CONNECT)_TIMEOUT|ETIMEDOUT/i.test(message)
    || /unreachable|ECONNREFUSED|ENOTFOUND|socket hang up|connection (?:closed|reset)|both aigateway/i.test(message)
  );
}

/**
 * True when an extraction error should fall back to `text-description`:
 * thinking_only, invalid JSON, empty expected text, or all profiles failed
 * (clients often only see that wrapper for the validation cases above).
 */
export function isExtractToDescribeError(error: unknown): boolean {
  if (isAbortError(error)) return false;
  const message = errorMessage(error);
  if (!message.trim()) return false;
  if (isNonFallbackTransportError(message)) return false;
  if (isNoTextExtractionAnswer(message)) return true;
  if (/thinking_only|reasoning without an answer/i.test(message)) return true;
  if (/invalid generated JSON|generated text is not valid JSON|not valid JSON/i.test(message)) {
    return true;
  }
  if (/did not contain expected text output/i.test(message)) return true;
  if (/all profiles failed|no eligible profiles/i.test(message)) return true;
  return false;
}

export function shouldFallbackExtractToDescription(input: {
  text?: string;
  error?: unknown;
}): boolean {
  if (input.error !== undefined && input.error !== null) {
    return isExtractToDescribeError(input.error);
  }
  return isNoTextExtractionAnswer(input.text ?? "");
}

export function extractionFallbackReason(error: unknown): string {
  const message = errorMessage(error).trim();
  if (!message) return "empty extraction";
  if (isNoTextExtractionAnswer(message) && message.length <= 240) {
    return message === "" || /^NO_TEXT$/i.test(message) ? "empty extraction" : message;
  }
  const profile = message.split("\n").map((line) => line.trim()).find((line) => /^profile \d+ \(/i.test(line));
  if (profile) return profile;
  if (/reasoning without an answer/i.test(message)) {
    return "model returned reasoning without an answer";
  }
  if (/invalid generated JSON|not valid JSON/i.test(message)) {
    return "invalid generated JSON";
  }
  if (/all profiles failed|no eligible profiles/i.test(message)) {
    return "all extraction profiles failed";
  }
  if (/did not contain expected text/i.test(message)) {
    return "empty extraction";
  }
  return message.length > 240 ? `${message.slice(0, 240)}…` : message;
}
