import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

describe("runner scripts", () => {
  test("launch agent log script tails stdout and stderr logs", async () => {
    const script = await readFile(
      path.join(repoRoot, "scripts", "tail-launch-agent-logs.sh"),
      "utf8",
    );

    expect(script).toContain("$HOME/Library/Logs/drafts-mcp-bridge");
    expect(script).toContain("out.log");
    expect(script).toContain("err.log");
    expect(script).toContain("tail -n 200 -f");
  });

  test("launch agent template uses the local service shape", async () => {
    const template = await readFile(
      path.join(repoRoot, "launchd", "local.drafts-mcp-bridge.plist.template"),
      "utf8",
    );

    expect(template).toContain("<string>__LABEL__</string>");
    expect(template).toContain("<string>__WORKING_DIRECTORY__</string>");
    expect(template).toContain("<key>RunAtLoad</key>");
    expect(template).toContain("<key>KeepAlive</key>");
  });

  test("package metadata enforces Node.js 24 or newer", async () => {
    const packageJson = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8")) as {
      engines?: { node?: string };
    };
    const workspace = await readFile(path.join(repoRoot, "pnpm-workspace.yaml"), "utf8");

    expect(packageJson.engines?.node).toBe(">=24.0.0");
    expect(workspace).toMatch(/^engineStrict: true$/m);
  });
});
