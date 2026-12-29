export type AiGenerationFailure = {
  success: false;
  error: string;
  genId: string;
  requestId: string;
};

/**
 * Lead with a concrete profile failure ("profile 1 (provider/model): …") so a short
 * preview still shows why generation failed. Other lines (file path, genId) follow.
 */
export function presentAiGenerationError(message: string): string {
  const lines = message.split("\n").map(line => line.trim()).filter(Boolean);
  const profile = lines.find(line => /^profile \d+ \(/i.test(line));
  if (!profile) return message.trim();
  return [profile, ...lines.filter(line => line !== profile)].join("\n");
}

export class AiGenerationError extends Error {
  constructor(readonly genId: string, readonly requestId: string, message: string) {
    const generationPrefix = `genId: ${genId}\n`;
    const requestPrefix = requestId !== genId ? `Request ID: ${requestId}\n` : "";
    const detail = message.startsWith(generationPrefix) ? message.slice(generationPrefix.length) : message;
    super(`${generationPrefix}${requestPrefix && !detail.startsWith(requestPrefix) ? requestPrefix : ""}${detail}`);
    this.name = "AiGenerationError";
  }
}

export function unwrapAiResult<T>(result: T | AiGenerationFailure): T {
  if (result && typeof result === "object" && "success" in result && result.success === false
    && "genId" in result && typeof result.genId === "string"
    && "requestId" in result && typeof result.requestId === "string"
    && "error" in result && typeof result.error === "string") {
    throw new AiGenerationError(result.genId, result.requestId, result.error);
  }
  return result as T;
}
