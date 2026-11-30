import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const executableName = "drafts-mcp-bridge";
const output = path.resolve(process.argv[2] ?? path.join(root, "release", executableName));
const releaseEntries = [
  executableName,
  "scripts",
  "launchd",
  "README.md",
  ".env.example",
  "package.json",
  "NODE-LICENSE.txt",
  "THIRD_PARTY_NOTICES.txt",
];
const nodeVersion = process.versions.node;
const upstreamPackage = require.resolve("@agiletortoise/drafts-mcp-server/package.json");
const upstream = JSON.parse(readFileSync(upstreamPackage, "utf8"));
const bridge = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

// Keep licenses for every dependency whose code is included in the bundles.
function writeNotices(inputs) {
  const packages = new Set();
  for (const input of Object.keys(inputs)) {
    if (!input.startsWith("node_modules/")) continue;
    let directory = path.dirname(path.resolve(root, input));
    while (directory !== root) {
      const manifest = path.join(directory, "package.json");
      if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).name) break;
      directory = path.dirname(directory);
    }
    if (directory === root) throw new Error(`Cannot find dependency package for ${input}`);
    packages.add(directory);
  }
  const notices = [...packages].sort().map((directory) => {
    const metadata = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
    const license = ["LICENSE", "LICENSE.md", "LICENSE.txt", "license", "license.md"].find((name) =>
      existsSync(path.join(directory, name)),
    );
    if (!license) throw new Error(`Missing bundled dependency license: ${metadata.name}`);
    return `${metadata.name}@${metadata.version}\n${readFileSync(path.join(directory, license), "utf8")}`;
  });
  writeFileSync(path.join(output, "THIRD_PARTY_NOTICES.txt"), notices.join("\n\n"));
}

async function buildExecutable(staging) {
  const dist = path.join(staging, "dist");
  const result = await build({
    absWorkingDir: root,
    entryPoints: {
      run: "src/run.ts",
      config: "src/config.ts",
      "check-bridge": "src/check-bridge.ts",
      "generate-token": "src/generate-token.ts",
      upstream: path.resolve(path.dirname(upstreamPackage), upstream.bin["drafts-mcp-server"]),
    },
    outdir: dist,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    splitting: true,
    platform: "node",
    target: "node26",
    format: "esm",
    banner: {
      js: 'import { createRequire as __bundleCreateRequire } from "node:module"; const require = __bundleCreateRequire(import.meta.url);',
    },
    legalComments: "eof",
    metafile: true,
  });

  const main = path.join(root, "scripts", "sea-entry.mjs");
  const assets = {};
  const hash = createHash("sha256").update(bridge.version).update(nodeVersion);
  hash.update(readFileSync(main));
  for (const name of readdirSync(dist).sort()) {
    const asset = `dist/${name}`;
    assets[asset] = path.join(dist, name);
    hash.update(asset).update(readFileSync(assets[asset]));
  }
  for (const directory of ["scripts", "launchd"]) {
    for (const filename of readdirSync(path.join(output, directory)).sort()) {
      const file = path.join(output, directory, filename);
      if (statSync(file).isFile())
        hash.update(`${directory}/${filename}`).update(readFileSync(file));
    }
  }
  const manifest = {
    name: bridge.name,
    version: bridge.version,
    buildId: hash.digest("hex").slice(0, 12),
  };
  assets["package.json"] = path.join(output, "package.json");
  writeFileSync(assets["package.json"], `${JSON.stringify(manifest, null, 2)}\n`);

  const config = path.join(staging, "sea.json");
  const executable = path.join(staging, executableName);
  writeFileSync(
    config,
    JSON.stringify({
      main,
      mainFormat: "module",
      output: executable,
      assets,
      useVfs: true,
      execArgvExtension: "none",
      disableExperimentalSEAWarning: true,
    }),
  );
  execFileSync(process.execPath, ["--build-sea", config], { stdio: "inherit" });
  execFileSync("/usr/bin/codesign", [
    "--force",
    "--sign",
    "-",
    "--identifier",
    "local.drafts-mcp-bridge",
    executable,
  ]);
  cpSync(
    path.resolve(path.dirname(process.execPath), "..", "LICENSE"),
    path.join(output, "NODE-LICENSE.txt"),
  );
  writeNotices(result.metafile.inputs);
  renameSync(executable, path.join(output, executableName));
}

if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw new Error(
    "Build the standalone release with native arm64 Node.js on an Apple Silicon Mac.",
  );
}
mkdirSync(output, { recursive: true });
rmSync(path.join(output, "dist"), { recursive: true, force: true });
for (const name of ["launchd", "README.md", ".env.example"]) {
  rmSync(path.join(output, name), { recursive: true, force: true });
  cpSync(path.join(root, name), path.join(output, name), { recursive: true });
}
const scripts = path.join(root, "scripts");
const releaseScripts = path.join(output, "scripts");
rmSync(releaseScripts, { recursive: true, force: true });
mkdirSync(releaseScripts);
for (const name of [
  "check-bridge.sh",
  "drafts-mcp-bridge.sh",
  "generate-token.sh",
  "install-launch-agent.sh",
  "restart-launch-agent.sh",
  "run-server.sh",
  "run-tailscale.sh",
  "tail-launch-agent-logs.sh",
  "uninstall-launch-agent.sh",
]) {
  cpSync(path.join(scripts, name), path.join(releaseScripts, name));
}
const staging = mkdtempSync(path.join(output, ".sea-"));
try {
  await buildExecutable(staging);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
const archive = `${output}.tar.gz`;
execFileSync("tar", [
  "-czf",
  archive,
  "-C",
  path.dirname(output),
  ...releaseEntries.map((name) => `${path.basename(output)}/${name}`),
]);
console.log(`Built ${archive} (Apple Silicon, Node.js ${nodeVersion} SEA)`);
