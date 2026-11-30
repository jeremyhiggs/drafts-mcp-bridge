import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, afterEach, beforeAll, describe, expect, onTestFinished, test } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const fakeUpstreamPath = path.join(__dirname, "fixtures", "fake-upstream.mjs");
const execute = promisify(execFile);

let bridgeProcess: ChildProcessWithoutNullStreams | undefined;

afterEach(async () => {
  if (bridgeProcess) {
    await stopProcess(bridgeProcess);
    bridgeProcess = undefined;
  }
});

describe("standalone release", () => {
  let buildDir: string;
  let builtRelease: string;

  beforeAll(async () => {
    buildDir = await mkdtemp(path.join(tmpdir(), "drafts-build-"));
    builtRelease = path.join(buildDir, "drafts-mcp-bridge");
    await execute(process.execPath, ["scripts/build-release.mjs", builtRelease], { cwd: repoRoot });
  }, 30_000);

  afterAll(async () => {
    await rm(buildDir, { recursive: true, force: true });
  });

  test("rebuild preserves local config without packing it into the archive", async () => {
    const scratch = await mkdtemp(path.join(tmpdir(), "drafts release build "));
    onTestFinished(() => rm(scratch, { recursive: true, force: true }));
    const releaseRoot = path.join(scratch, "drafts-mcp-bridge");
    await mkdir(path.join(releaseRoot, "scripts"), { recursive: true });
    await writeFile(path.join(releaseRoot, "scripts", "stale.sh"), "");
    await writeFile(path.join(releaseRoot, ".env"), "DRAFTS_MCP_READ_ONLY=false\n", {
      mode: 0o600,
    });
    await writeFile(path.join(releaseRoot, "private.txt"), "not for the archive\n");

    await execute(process.execPath, ["scripts/build-release.mjs", releaseRoot], { cwd: repoRoot });

    expect(await readFile(path.join(releaseRoot, ".env"), "utf8")).toBe(
      "DRAFTS_MCP_READ_ONLY=false\n",
    );
    expect((await stat(path.join(releaseRoot, ".env"))).mode & 0o777).toBe(0o600);
    const archive = await execute("tar", ["-tzf", `${releaseRoot}.tar.gz`]);
    expect(archive.stdout.split("\n")).not.toContain("drafts-mcp-bridge/.env");
    expect(archive.stdout.split("\n")).not.toContain("drafts-mcp-bridge/private.txt");
    expect(archive.stdout).not.toMatch(/scripts\/(?:stale|publish-release)\.sh/);
  }, 30_000);

  test.each(["run-server.sh", "run-tailscale.sh"])(
    "%s runs with bundled upstream and no external Node.js or pnpm",
    async (scriptName) => {
      const tempDir = await mkdtemp(path.join(tmpdir(), "drafts release "));
      onTestFinished(() => rm(tempDir, { recursive: true, force: true }));
      await execute("tar", ["-xzf", `${builtRelease}.tar.gz`, "-C", tempDir]);
      const releaseRoot = path.join(tempDir, "drafts-mcp-bridge");
      await expect(access(path.join(releaseRoot, "node_modules"))).rejects.toThrow();
      await expect(access(path.join(releaseRoot, "dist"))).rejects.toThrow();
      await execute("/usr/bin/codesign", ["--verify", path.join(releaseRoot, "drafts-mcp-bridge")]);
      const releaseManifest = JSON.parse(
        await readFile(path.join(releaseRoot, "package.json"), "utf8"),
      ) as { version: string; buildId: string };
      const releaseVersion = `${releaseManifest.version}+${releaseManifest.buildId}`;
      expect(releaseManifest.buildId).toMatch(/^[a-f0-9]{12}$/);

      const binDir = path.join(tempDir, "bin");
      await mkdir(binDir);
      await writeFile(
        path.join(binDir, "osascript"),
        `#!/bin/sh\ngrep -q 'repeat with w in workspaces' || exit 1\nprintf "Release workspace\\n"\n`,
        { mode: 0o755 },
      );
      const tailscaleLog = path.join(tempDir, "tailscale.log");
      await writeFile(
        path.join(binDir, "tailscale"),
        '#!/bin/sh\nprintf "%s\\n" "$*" >> "$TAILSCALE_TEST_LOG"\nif [ "$*" = "serve status --json" ]; then printf "{}\\n"; fi\n',
        { mode: 0o755 },
      );
      const env = {
        ...withoutDraftsEnv(process.env),
        HOME: path.join(tempDir, "home"),
        PATH: `${binDir}:/usr/bin:/bin`,
        TAILSCALE_TEST_LOG: tailscaleLog,
        XDG_CONFIG_HOME: path.join(tempDir, "config & # <bridge>"),
      };
      const versionResult = await execute(
        path.join(releaseRoot, "scripts", scriptName),
        ["--version"],
        { cwd: tempDir, env },
      );
      expect(versionResult.stdout.trim()).toBe(releaseVersion);
      await execute(path.join(releaseRoot, "scripts", "generate-token.sh"), [], {
        cwd: tempDir,
        env,
      });
      const tokenPath = path.join(env.XDG_CONFIG_HOME, "drafts-mcp-bridge", "token");
      const token = (await readFile(tokenPath, "utf8")).trim();
      expect((await stat(tokenPath)).mode & 0o777).toBe(0o600);
      expect((await stat(path.dirname(tokenPath))).mode & 0o777).toBe(0o700);
      await writeFile(
        path.join(releaseRoot, ".env"),
        `XDG_CONFIG_HOME=${JSON.stringify(env.XDG_CONFIG_HOME)}\nDRAFTS_MCP_PORT=0\nDRAFTS_MCP_VERBOSE=true\nDRAFTS_MCP_TAILSCALE_SERVE=true\n`,
      );

      bridgeProcess = spawn(path.join(releaseRoot, "scripts", scriptName), [], {
        cwd: tempDir,
        env,
      });
      const bridgeUrl = await waitForBridgeUrl(bridgeProcess);
      expect((await fetch(bridgeUrl)).status).toBe(401);
      const client = new Client({ name: "standalone-test-client", version: "0.0.0" });
      try {
        await client.connect(
          new StreamableHTTPClientTransport(bridgeUrl, {
            requestInit: { headers: { authorization: `Bearer ${token}` } },
          }),
        );
        expect(client.getServerVersion()).toEqual({
          name: "drafts-mcp-bridge",
          version: releaseVersion,
        });
        const tools = await client.listTools();
        expect(tools.tools.map((tool) => tool.name)).toContain("drafts_get_current");
        expect(tools.tools.map((tool) => tool.name)).not.toContain("drafts_create_draft");
        const result = await client.callTool({ name: "drafts_list_workspaces", arguments: {} });
        expect(result.isError).not.toBe(true);
        expect(result.content).toEqual([
          { type: "text", text: JSON.stringify([{ name: "Release workspace" }], null, 2) },
        ]);
      } finally {
        await client.close();
      }
      const check = await execute(
        path.join(releaseRoot, "scripts/check-bridge.sh"),
        [bridgeUrl.href],
        { env, cwd: tempDir },
      );
      expect(check.stdout).toContain(releaseVersion);
      expect(check.stdout).toContain("PASS: drafts_list_workspaces");
      expect(check.stdout).not.toContain("Release workspace");
      await stopProcess(bridgeProcess);
      expect(bridgeProcess.exitCode).toBe(0);
      bridgeProcess = undefined;
      if (scriptName === "run-server.sh") {
        await expect(access(tailscaleLog)).rejects.toThrow();
      }
      if (scriptName === "run-tailscale.sh") {
        expect(await readFile(tailscaleLog, "utf8")).toContain(
          `serve --bg --set-path /drafts-mcp ${bridgeUrl.href}`,
        );
      }
    },
    30_000,
  );

  test("an authenticated Drafts read gates installation and cleanup", async () => {
    const temp = await mkdtemp(path.join(tmpdir(), "drafts-install-"));
    const bin = path.join(temp, "bin");
    const state = path.join(temp, "launch-state");
    const denied = path.join(temp, "deny-automation");
    const reads = path.join(temp, "automation.log");
    const tailscaleLog = path.join(temp, "tailscale.log");
    const env = {
      ...withoutDraftsEnv(process.env),
      HOME: path.join(temp, "home & # <bridge>"),
      XDG_CONFIG_HOME: path.join(temp, "config & # <bridge>"),
      PATH: `${bin}:/usr/bin:/bin`,
      LAUNCHCTL_TEST_STATE: state,
    };
    onTestFinished(async () => {
      const pid = await readFile(`${state}.pid`, "utf8").catch(() => "");
      try {
        if (pid) process.kill(Number(pid));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    });
    await mkdir(bin);
    await writeFile(
      path.join(bin, "launchctl"),
      `#!/bin/sh
set -eu
state="$LAUNCHCTL_TEST_STATE"
plist="$HOME/Library/LaunchAgents/local.drafts-mcp-bridge.plist"
printf '%s\\n' "$1" >> "$state.log"
case "$1" in
  print)
    [ -f "$state" ] || exit 113
    if [ "$(cat "$state")" = stopping ]; then
      [ "\${LAUNCHCTL_TEST_PRINT_ERROR:-}" != 1 ] || exit 77
      cp "$plist" "$state.previous-plist"
      rm "$state"
    fi
    ;;
  bootout)
    [ -f "$state" ] || exit 3
    if [ -f "$state.pid" ]; then
      kill "$(cat "$state.pid")"
      rm "$state.pid"
    fi
    printf 'stopping\\n' > "$state"
    ;;
  bootstrap)
    [ ! -f "$state" ] || exit 1
    printf 'running\\n' > "$state"
    ;;
  kickstart)
    cd "$(plutil -extract WorkingDirectory raw "$plist")"
    for key in PATH XDG_CONFIG_HOME DRAFTS_MCP_BRIDGE_READY_FILE; do
      export "$key=$(plutil -extract EnvironmentVariables."$key" raw "$plist")"
    done
    count=$(plutil -extract ProgramArguments raw -expect array "$plist")
    set --
    while [ "$#" -lt "$count" ]; do
      argument=$(plutil -extract ProgramArguments."$#" raw -expect string "$plist")
      set -- "$@" "$argument"
    done
    "$@" > "$state.out" 2> "$state.err" &
    echo "$!" > "$state.pid"
    ;;
esac
`,
      { mode: 0o755 },
    );
    await writeFile(
      path.join(bin, "osascript"),
      `#!/bin/sh
grep -q 'repeat with w in workspaces' || exit 1
printf 'read\\n' >> '${reads}'
[ ! -f '${denied}' ] || { echo 'Not authorized to send Apple events to Drafts (-1743)' >&2; exit 1; }
printf 'Private workspace\\n'
`,
      { mode: 0o755 },
    );
    const configDir = path.join(env.XDG_CONFIG_HOME, "drafts-mcp-bridge");
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    const tokenPath = path.join(configDir, "existing-token");
    await writeFile(tokenPath, "test-install-token\n", { mode: 0o600 });
    const configFile = path.join(configDir, "config.env");
    const config = "DRAFTS_MCP_TOKEN_FILE=existing-token\nDRAFTS_MCP_PORT=0\n";
    await writeFile(configFile, `${config}DRAFTS_MCP_HOST=0.0.0.0\n`, { mode: 0o600 });
    await writeFile(path.join(builtRelease, ".env"), "DRAFTS_MCP_TAILSCALE_SERVE=true\n");

    const releasesDir = path.join(
      env.HOME,
      "Library",
      "Application Support",
      "drafts-mcp-bridge",
      "releases",
    );
    const plistPath = path.join(env.HOME, "Library/LaunchAgents/local.drafts-mcp-bridge.plist");
    const legacy = path.join(releasesDir, "old-release");
    await mkdir(path.join(legacy, "dist"), { recursive: true });
    await writeFile(path.join(legacy, "dist/index.mjs"), "");
    await writeFile(path.join(legacy, "package.json"), "{}");
    const legacyLauncher = path.join(path.dirname(releasesDir), "drafts-mcp-bridge.sh");
    await writeFile(legacyLauncher, "# Legacy launcher\n");

    const installScript = path.join(builtRelease, "scripts/install-launch-agent.sh");
    const first = await execute(
      path.join(repoRoot, "scripts/install-launch-agent.sh"),
      [builtRelease],
      { env },
    );
    expect(first.stdout).toMatch(
      /Checking Drafts access.*if macOS prompts\.[\s\S]*PASS: drafts_list_workspaces[\s\S]*Installed and verified/,
    );
    expect(first.stdout + first.stderr).not.toMatch(/Private workspace|test-install-token/);
    expect(await readFile(reads, "utf8")).toBe("read\n");
    const [firstRelease] = await readdir(releasesDir);
    const installedRoot = path.join(releasesDir, firstRelease);
    await expect(access(legacy)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(path.join(installedRoot, ".env"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const firstPlist = await readFile(plistPath, "utf8");
    const argument = await execute("plutil", ["-extract", "ProgramArguments.0", "raw", plistPath]);
    expect(argument.stdout.trim()).toBe(path.join(installedRoot, "drafts-mcp-bridge"));
    const endpoint = new URL(await readFile(path.join(installedRoot, "launch-agent-url"), "utf8"));
    expect(endpoint.hostname).toBe("0.0.0.0");
    expect(Number(endpoint.port)).toBeGreaterThan(0);
    expect(firstPlist).not.toContain("test-install-token");

    await expect(
      execute(installScript, [], { env: { ...env, LAUNCHCTL_TEST_PRINT_ERROR: "1" } }),
    ).rejects.toMatchObject({ stderr: expect.stringContaining("launchctl print exited 77") });
    expect(await readFile(plistPath, "utf8")).toBe(firstPlist);
    expect(await readdir(releasesDir)).toEqual([firstRelease]);
    expect(await readFile(legacyLauncher, "utf8")).toBe("# Legacy launcher\n");

    await writeFile(denied, "");
    await writeFile(`${state}.log`, "");
    const failure = await execute(installScript, [], { env }).catch(
      (error: { code: number; stdout: string; stderr: string }) => error,
    );
    expect(failure).toHaveProperty("code", 1);
    expect(failure.stdout).toContain("PASS: MCP initialized");
    expect(failure.stderr).toContain("read from Drafts");
    expect(failure.stderr).toContain("Previous releases were kept");
    expect(failure.stdout + failure.stderr).not.toMatch(/Private workspace|test-install-token/);
    expect(await readFile(reads, "utf8")).toBe("read\nread\n");
    expect(await readFile(`${state}.previous-plist`, "utf8")).toBe(firstPlist);
    expect(await readFile(`${state}.log`, "utf8")).toBe(
      "bootout\nprint\nprint\nbootstrap\nenable\nkickstart\n",
    );
    const failedUpgrade = await readdir(releasesDir);
    expect(failedUpgrade).toHaveLength(2);
    expect(failedUpgrade).toContain(firstRelease);

    await chmod(tokenPath, 0o644);
    await expect(execute(installScript, [], { env })).rejects.toMatchObject({
      stderr: expect.stringContaining("must not be group/world readable"),
    });
    await chmod(tokenPath, 0o600);
    const lockDir = path.join(path.dirname(releasesDir), ".install.lock");
    await mkdir(lockDir);
    await expect(execute(installScript, [], { env })).rejects.toMatchObject({
      stderr: expect.stringContaining("Another install is running"),
    });
    await rm(lockDir, { recursive: true });

    await writeFile(configFile, `${config}DRAFTS_MCP_TAILSCALE_SERVE=true\n`);
    await expect(execute(installScript, [], { env })).rejects.toMatchObject({
      stderr: expect.stringContaining("Missing required command: tailscale"),
    });
    expect(await readdir(releasesDir)).toEqual(failedUpgrade);
    await writeFile(
      path.join(bin, "tailscale"),
      `#!/bin/sh
printf '%s\\n' "$*" >> '${tailscaleLog}'
if [ "$*" = 'serve status --json' ]; then echo '{}'; fi
`,
      { mode: 0o755 },
    );
    await rm(denied);
    await execute(installScript, [], { env });
    const finalReleases = await readdir(releasesDir);
    expect(finalReleases).toHaveLength(1);
    expect(failedUpgrade).not.toContain(finalReleases[0]);
    const finalEndpoint = await readFile(
      path.join(releasesDir, finalReleases[0], "launch-agent-url"),
      "utf8",
    );
    expect(await readFile(tailscaleLog, "utf8")).toContain(
      `serve --bg --set-path /drafts-mcp ${finalEndpoint}`,
    );
    expect(await readFile(configFile, "utf8")).toBe(`${config}DRAFTS_MCP_TAILSCALE_SERVE=true\n`);
    expect((await stat(configFile)).mode & 0o777).toBe(0o600);
  }, 45_000);
});

describe("packaged bridge integration", () => {
  test("reports the source version without requiring a token", async () => {
    const manifest = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8")) as {
      version: string;
    };
    const { stdout } = await execute(path.join(repoRoot, "scripts/run-server.sh"), ["--version"], {
      cwd: repoRoot,
      env: { ...withoutDraftsEnv(process.env), DRAFTS_MCP_TOKEN: "" },
    });
    expect(stdout.trim()).toBe(manifest.version);
  }, 30_000);

  test("starts via run-server.sh and serves MCP over authenticated HTTP", async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), "drafts-bridge-integration-"));
    const tokenPath = path.join(tempDir, ".secrets", "token");
    const envPath = path.join(tempDir, ".env");
    await mkdir(path.dirname(tokenPath));
    await writeFile(tokenPath, "integration-token\n", { mode: 0o600 });
    await writeFile(
      envPath,
      [
        `DRAFTS_MCP_TOKEN_FILE=${tokenPath}`,
        "DRAFTS_MCP_HOST=127.0.0.1",
        "DRAFTS_MCP_PORT=0",
        "DRAFTS_MCP_READ_ONLY=true",
        `DRAFTS_MCP_UPSTREAM_COMMAND=${process.execPath}`,
        `DRAFTS_MCP_UPSTREAM_ARGS=${JSON.stringify([fakeUpstreamPath])}`,
      ].join("\n"),
    );

    bridgeProcess = spawn(path.join(repoRoot, "scripts/run-server.sh"), [], {
      cwd: repoRoot,
      env: {
        ...withoutDraftsEnv(process.env),
        DRAFTS_MCP_ENV_FILE: envPath,
      },
    });

    const bridgeUrl = await waitForBridgeUrl(bridgeProcess);
    const client = new Client({
      name: "integration-test-client",
      version: "0.0.0",
    });
    const transport = new StreamableHTTPClientTransport(bridgeUrl, {
      requestInit: {
        headers: {
          authorization: "Bearer integration-token",
        },
      },
    });

    await client.connect(transport);
    const tools = await client.listTools();
    await client.close();

    expect(tools.tools.map((tool) => tool.name)).toEqual(["drafts_get_current"]);
  }, 30_000);
});

function withoutDraftsEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("DRAFTS_MCP_")));
}

async function waitForBridgeUrl(child: ChildProcessWithoutNullStreams): Promise<URL> {
  let output = "";

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for bridge startup. Output:\n${output}`));
    }, 20_000);

    const onData = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const match = output.match(/drafts-mcp-bridge listening on (http:\/\/\S+)/);
      if (match) {
        cleanup();
        resolve(new URL(match[1]));
      }
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      reject(
        new Error(
          `Bridge exited before startup. code=${String(code)} signal=${String(signal)}\n${output}`,
        ),
      );
    };

    const cleanup = () => {
      clearTimeout(timeout);
      child.stdout.off("data", onData);
      child.stderr.off("data", onData);
      child.off("exit", onExit);
    };

    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", onExit);
  });
}

async function stopProcess(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 5_000);

    child.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
    child.kill("SIGTERM");
  });
}
