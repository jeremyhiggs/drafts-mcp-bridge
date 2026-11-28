#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isSea } from "node:sea";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadConfig } from "./config.js";
import { BRIDGE_VERSION } from "./version.js";

let stage = "load configuration (check the private config and token files)";

async function waitForInstalledEndpoint(): Promise<URL> {
  // Each install starts the agent in a fresh, private release directory.
  const signal = AbortSignal.timeout(20_000);
  while (true) {
    try {
      return new URL(await readFile("launch-agent-url", { encoding: "utf8", signal }));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await delay(200, undefined, { signal });
  }
}

async function check(args: string[]): Promise<void> {
  if (args[0] === "--help") {
    const command = isSea() ? "drafts-mcp-bridge check" : "mise run bridge:test";
    console.log(`Usage: ${command} [http://localhost:3060/mcp | https://host/drafts-mcp]`);
    return;
  }
  stage = "parse endpoint (supply at most one HTTP or HTTPS URL)";
  if (args.length > 1) throw new Error("Too many arguments");
  const installing = args[0] === "--launch-agent";
  stage = "load configuration (check the private config and token files)";
  const config = loadConfig();
  const address = config.host.includes(":") ? `[${config.host}]` : config.host;
  if (installing) {
    stage = "wait for the installed MCP endpoint (check LaunchAgent logs)";
    console.log("Waiting for the installed MCP endpoint.");
  }
  const endpoint = installing ? await waitForInstalledEndpoint() : undefined;
  stage = "validate endpoint (use loopback HTTP or HTTPS without credentials, query, or fragment)";
  const url = endpoint ?? new URL(args[0] ?? `http://${address}:${config.port}/mcp`);
  if (installing || !args[0]) {
    if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
    if (url.hostname === "[::]") url.hostname = "[::1]";
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        (installing || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
      ))
  )
    throw new Error("Unsafe endpoint");

  let signal = AbortSignal.timeout(20_000);
  stage = "reach the endpoint without credentials";
  const response = await fetch(url, { signal, redirect: "error" });
  await response.body?.cancel();
  stage = `reject unauthenticated requests (expected HTTP 401, received ${response.status})`;
  if (response.status !== 401) throw new Error("Unauthenticated request was not rejected");
  console.log("PASS: unauthenticated requests return HTTP 401.");

  const client = new Client({ name: "drafts-bridge-check", version: BRIDGE_VERSION });
  try {
    stage = "initialize MCP (check the endpoint and bearer token)";
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { authorization: `Bearer ${config.token}` } },
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
            redirect: "error",
          }),
      }),
    );
    const runningVersion = client.getServerVersion()?.version;
    if (installing && runningVersion !== BRIDGE_VERSION) {
      stage = `verify the installed MCP release (expected ${BRIDGE_VERSION})`;
      throw new Error("Unexpected MCP release");
    }
    console.log(`PASS: MCP initialized; running version ${runningVersion ?? "unknown"}.`);
    stage = "discover the read-only tool drafts_list_workspaces";
    const { tools } = await client.listTools();
    if (!tools.some((tool) => tool.name === "drafts_list_workspaces"))
      throw new Error("Read tool is missing");
    stage = "read from Drafts (check macOS Automation permissions and bridge logs)";
    const timeout = installing ? 60_000 : 20_000;
    if (installing) {
      console.log("Checking Drafts access. Allow Automation access if macOS prompts.");
      signal = AbortSignal.timeout(timeout);
    }
    const result = await client.callTool(
      { name: "drafts_list_workspaces", arguments: {} },
      undefined,
      { timeout },
    );
    if (result.isError) throw new Error("App read failed");
    console.log("PASS: drafts_list_workspaces read from Drafts; app content withheld.");
  } finally {
    await client.close();
  }
}

export function run(args: string[] = process.argv.slice(2)): Promise<void> {
  return check(args).catch(() => {
    console.error(`FAIL: ${stage}.`);
    process.exitCode = 1;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  void run();
}
