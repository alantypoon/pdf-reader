import "server-only";

import {
  extractionFallbackReason,
  shouldFallbackExtractToDescription,
} from "../aigateway-client/extractOrDescribe";
import type { GatewayParams, GatewayResult } from "./gateway";

export type ExtractOrDescribeMode = "extraction" | "description";

export type ExtractOrDescribeResult = GatewayResult & {
  mode: ExtractOrDescribeMode;
  /** Why description ran; omitted when extraction succeeded with real text. */
  extractionFallbackReason?: string;
};

export type ExtractOrDescribeParams = Omit<GatewayParams, "functionKey" | "expectedOutput"> & {
  /** Default `text-extraction` (OCR / transcription on ETT-others). */
  extractFunctionKey?: string;
  /** Default `text-description` (visual description when extraction has nothing). */
  describeFunctionKey?: string;
  expectedOutput?: "text" | "any";
};

export {
  extractionFallbackReason,
  isExtractToDescribeError,
  isNoTextExtractionAnswer,
  shouldFallbackExtractToDescription,
} from "../aigateway-client/extractOrDescribe";

const DEFAULT_EXTRACT_KEY = "text-extraction";
const DEFAULT_DESCRIBE_KEY = "text-description";

type GenerateGateway = (params: GatewayParams) => Promise<GatewayResult>;

/**
 * 1. `text-extraction` → OCR / transcription
 * 2. if empty | no-text phrase | thinking_only | invalid JSON → same request with `text-description`
 * 3. else return extracted text
 *
 * Gateway owns each function's system prompt; this only switches `function-key`.
 */
export async function extractOrDescribeGateway(
  params: ExtractOrDescribeParams,
  generate: GenerateGateway,
): Promise<ExtractOrDescribeResult> {
  const extractFunctionKey = params.extractFunctionKey?.trim() || DEFAULT_EXTRACT_KEY;
  const describeFunctionKey = params.describeFunctionKey?.trim() || DEFAULT_DESCRIBE_KEY;
  const {
    extractFunctionKey: _extractKey,
    describeFunctionKey: _describeKey,
    expectedOutput,
    ...rest
  } = params;
  const shared: Omit<GatewayParams, "functionKey"> = {
    ...rest,
    expectedOutput: expectedOutput ?? "text",
  };

  let fallbackReason: string | undefined;
  try {
    const extracted = await generate({ ...shared, functionKey: extractFunctionKey });
    if (!shouldFallbackExtractToDescription({ text: extracted.text })) {
      return { ...extracted, mode: "extraction" };
    }
    fallbackReason = extractionFallbackReason(extracted.text.trim() || "empty extraction");
  } catch (error) {
    if (!shouldFallbackExtractToDescription({ error })) throw error;
    fallbackReason = extractionFallbackReason(error);
  }

  const described = await generate({ ...shared, functionKey: describeFunctionKey });
  return {
    ...described,
    mode: "description",
    extractionFallbackReason: fallbackReason,
  };
}
