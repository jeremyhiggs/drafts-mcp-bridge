import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

function versionParts(version) {
  assert.match(
    version,
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/,
    "Expected a stable version in package.json",
  );
  return version.split(".").map(BigInt);
}

export function releasePlan(before, after, changelog) {
  const previous = versionParts(before);
  const next = versionParts(after);
  const firstChange = next.findIndex((part, index) => part !== previous[index]);
  if (firstChange === -1 || next[firstChange] < previous[firstChange]) return;

  for (const section of changelog.split(/^## /m).slice(1)) {
    const [heading, ...body] = section.split(/\r?\n/);
    if (heading.trim() !== after) continue;
    const notes = body.join("\n").trim();
    assert.ok(notes, `Empty changelog entry for ${after}`);
    return { tag: `v${after}`, notes };
  }
  throw new Error(`Missing changelog entry for ${after}`);
}

function writeReleasePlan() {
  const { BEFORE_SHA, GITHUB_OUTPUT, RUNNER_TEMP } = process.env;
  assert.match(BEFORE_SHA ?? "", /^[a-f0-9]{40}$/, "Expected the GitHub push's before SHA");
  if (BEFORE_SHA === "0".repeat(40)) return;

  const previous = JSON.parse(
    execFileSync("git", ["show", `${BEFORE_SHA}:package.json`], { encoding: "utf8" }),
  );
  const current = JSON.parse(readFileSync("package.json", "utf8"));
  const plan = releasePlan(previous.version, current.version, readFileSync("CHANGELOG.md", "utf8"));
  if (!plan) return;

  assert.ok(GITHUB_OUTPUT && RUNNER_TEMP, "GITHUB_OUTPUT and RUNNER_TEMP are required");
  writeFileSync(path.join(RUNNER_TEMP, "drafts-release-notes.md"), `${plan.notes}\n`);
  appendFileSync(GITHUB_OUTPUT, `tag=${plan.tag}\n`);
}

if (import.meta.main) writeReleasePlan();
