import Module from "node:module";
import assert from "node:assert/strict";
import { AiGenerationError } from "./errors";
import {
  isExtractToDescribeError,
  isNoTextExtractionAnswer,
  shouldFallbackExtractToDescription,
} from "./extractOrDescribe";
import type { GatewayParams, GatewayResult } from "../aigateway-server/gateway";

// gateway server modules import "server-only"; stub it for Node tests.
const moduleLoad = (Module as unknown as { _load: (...args: unknown[]) => unknown })._load;
(Module as unknown as { _load: (...args: unknown[]) => unknown })._load = function (
  request: string,
  parent: unknown,
  isMain: boolean,
) {
  if (request === "server-only") return {};
  return moduleLoad(request, parent, isMain);
};

assert.equal(isNoTextExtractionAnswer(""), true);
assert.equal(isNoTextExtractionAnswer("NO_TEXT"), true);
assert.equal(isNoTextExtractionAnswer("The image contains no text to extract"), true);
assert.equal(isNoTextExtractionAnswer("Invoice total due: $12.00"), false);

assert.equal(
  isExtractToDescribeError(
    new Error("profile 1 (openrouter/x): invalid generated JSON: model returned reasoning without an answer"),
  ),
  true,
);
assert.equal(isExtractToDescribeError(new Error("All profiles failed")), true);
assert.equal(isExtractToDescribeError(new Error("AI Gateway denied access 401")), false);
assert.equal(
  isExtractToDescribeError(new AiGenerationError("g1", "r1", "invalid generated JSON: generated text is not valid JSON")),
  true,
);

assert.equal(
  shouldFallbackExtractToDescription({ text: "The image contains no text to extract" }),
  true,
);
assert.equal(shouldFallbackExtractToDescription({ text: "Hello world" }), false);

async function main() {
  const { extractOrDescribeGateway } = await import("../aigateway-server/extractOrDescribe");

  const calls: string[] = [];
  const generate = async (params: GatewayParams): Promise<GatewayResult> => {
    calls.push(params.functionKey);
    if (params.functionKey === "text-extraction") {
      return {
        text: "The image contains no text to extract",
        images: [],
        videos: [],
        profileId: "p-extract",
        genId: "g-extract",
      };
    }
    return {
      text: "A red balloon floats over a grassy hill.",
      images: [],
      videos: [],
      profileId: "p-describe",
      genId: "g-describe",
    };
  };

  const described = await extractOrDescribeGateway(
    { messages: [{ role: "user", content: "scan" }] },
    generate,
  );
  assert.equal(described.mode, "description");
  assert.equal(described.text, "A red balloon floats over a grassy hill.");
  assert.deepEqual(calls, ["text-extraction", "text-description"]);

  calls.length = 0;
  const generateOk = async (params: GatewayParams): Promise<GatewayResult> => {
    calls.push(params.functionKey);
    return {
      text: "Total: $12.00",
      images: [],
      videos: [],
      profileId: "p-extract",
      genId: "g-extract",
    };
  };
  const extracted = await extractOrDescribeGateway(
    { messages: [{ role: "user", content: "scan" }] },
    generateOk,
  );
  assert.equal(extracted.mode, "extraction");
  assert.equal(extracted.text, "Total: $12.00");
  assert.deepEqual(calls, ["text-extraction"]);

  calls.length = 0;
  const generateFail = async (params: GatewayParams): Promise<GatewayResult> => {
    calls.push(params.functionKey);
    if (params.functionKey === "text-extraction") {
      throw new AiGenerationError(
        "g1",
        "r1",
        "profile 1 (openrouter/x): invalid generated JSON: model returned reasoning without an answer",
      );
    }
    return {
      text: "A quiet empty room with blue walls.",
      images: [],
      videos: [],
      profileId: "p-describe",
      genId: "g-describe",
    };
  };
  const fromError = await extractOrDescribeGateway(
    { messages: [{ role: "user", content: "scan" }] },
    generateFail,
  );
  assert.equal(fromError.mode, "description");
  assert.match(fromError.extractionFallbackReason || "", /reasoning without an answer|profile 1/i);
  assert.deepEqual(calls, ["text-extraction", "text-description"]);

  console.log("extractOrDescribe tests ok");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
