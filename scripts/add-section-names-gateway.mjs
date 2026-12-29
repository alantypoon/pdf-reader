import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const gatewayEntry = path.join(
  projectRoot,
  "src/lib/aigateway/aigateway-server/gateway.ts",
);

async function loadGatewayModule() {
  const result = await build({
    entryPoints: [gatewayEntry],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    write: false,
    plugins: [{
      name: "standalone-aigateway-adapter",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^server-only$/ }, () => ({
          path: "server-only",
          namespace: "empty",
        }));
        pluginBuild.onResolve({ filter: /gateway-stream-channel$/ }, () => ({
          path: "gateway-stream-channel",
          namespace: "empty",
        }));
        pluginBuild.onResolve({ filter: /schema-error-channel$/ }, () => ({
          path: "schema-error-channel",
          namespace: "empty",
        }));
        pluginBuild.onLoad({ filter: /.*/, namespace: "empty" }, ({ path: modulePath }) => ({
          contents: modulePath === "gateway-stream-channel"
            ? `export function openGatewayStreamCall() { return null; }`
            : modulePath === "schema-error-channel"
              ? `export function reportSchemaValidationError() {}`
              : "",
          loader: "js",
        }));
      },
    }],
  });
  const bundled = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(bundled).toString("base64")}`);
}

export async function extractText(request) {
  if (!request.systemToken) {
    throw new Error("AIGATEWAY_TEXT_EXTRACTION_SYSTEM_TOKEN is not configured");
  }

  const env = {
    ...process.env,
    AIGATEWAY_SYSTEM_TOKEN: request.systemToken,
  };
  if (request.gatewayUrl) {
    const gatewayUrl = new URL(request.gatewayUrl);
    env.AIGATEWAY_PRIMARY_URL = gatewayUrl.origin;
    env.AIGATEWAY_GENERATE_PATH = gatewayUrl.pathname;
    env.CLIENT_URL ||= gatewayUrl.origin;
  }

  const { createGatewayClientFromEnv } = await loadGatewayModule();
  const gateway = createGatewayClientFromEnv({ env });
  const result = await gateway.generateGateway({
    functionKey: "text-extraction",
    messages: [{ role: "user", content: "" }],
    files: request.files,
    stream: true,
    reportProgress: true,
    expectedOutput: "text",
  });
  return result.text;
}

async function main() {
  const input = JSON.parse(await new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => { data += chunk; });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  }));
  const text = await extractText(input);
  process.stdout.write(JSON.stringify({ text }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
