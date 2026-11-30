const [command, ...args] = process.argv.slice(2);

try {
  switch (command) {
    case "--version":
      await (await import("./dist/run.mjs")).runBridge(["--version"]);
      break;
    case "serve":
      await (await import("./dist/run.mjs")).runBridge(args);
      break;
    case "upstream":
      await import("./dist/upstream.mjs");
      break;
    case "check":
      await (await import("./dist/check-bridge.mjs")).run(args);
      break;
    case "token":
      (await import("./dist/generate-token.mjs")).run(args);
      break;
    case "launch-agent-mode":
      console.log((await import("./dist/config.mjs")).loadConfig().tailscaleServe);
      break;
    default:
      console.error("Usage: drafts-mcp-bridge serve | check | token | --version");
      process.exitCode = command === "--help" ? 0 : 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
