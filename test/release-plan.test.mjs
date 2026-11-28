import { expect, test } from "vitest";
import { releasePlan } from "../scripts/release-plan.mjs";

test("an unchanged or decreased version does not publish", () => {
  expect(releasePlan("0.2.0", "0.2.0", "")).toBeUndefined();
  expect(releasePlan("0.10.0", "0.9.9", "")).toBeUndefined();
});

test("a version increase selects only its changelog notes", () => {
  const changelog = `# Changelog

## 0.2.100

Later.

## 0.2.10

- New binary.

### Upgrade

Run the installer.

## 0.2.9

Earlier.`.replaceAll("\n", "\r\n");
  expect(releasePlan("0.2.9", "0.2.10", changelog)).toEqual({
    tag: "v0.2.10",
    notes: "- New binary.\n\n### Upgrade\n\nRun the installer.",
  });
});

test("publishing requires a stable version and nonempty matching notes", () => {
  expect(() => releasePlan("0.1.6", "0.2.0-rc.1", "")).toThrow(/stable version/);
  expect(() => releasePlan("0.1.6", "0.2.0", "## 0.2.1\n\nOther notes.")).toThrow(
    /Missing changelog entry/,
  );
  expect(() => releasePlan("0.1.6", "0.2.0", "## 0.2.0\n\n## 0.1.6\n\nOld notes.")).toThrow(
    /Empty changelog entry/,
  );
});
