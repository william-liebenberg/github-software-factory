import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { doctor, unpinnedActions } from "../kit/.github/factory/lib/doctor.mjs";
import { labelsFor } from "../kit/.github/factory/lib/reconcile.mjs";
import { config, fakeGitHub, tempDir } from "./helpers.mjs";

const KIT = fileURLToPath(new URL("../kit", import.meta.url));
const SHA = "53d0749e19424a918acd82b4d140264ce48f2f14";

// The kit installed in a scratch repository, with a lock file next to each agentic workflow.
function installed(setupRef = `${SHA} # v1.2.2`) {
  const root = tempDir();
  fs.cpSync(KIT, root, { recursive: true });
  const workflows = path.join(root, ".github", "workflows");
  for (const file of fs.readdirSync(workflows).filter((name) => /^factory-.*\.md$/.test(name))) {
    const lock = `jobs:\n  agent:\n    steps:\n      - uses: github/gh-aw-actions/setup@${setupRef}\n      - uses: ./actions/local\n`;
    fs.writeFileSync(path.join(workflows, file.replace(/\.md$/, ".lock.yml")), lock);
  }
  return { repoRoot: root, configFile: path.join(root, ".github", "factory", "config.json") };
}

const messages = (results, level) => results.filter((result) => result.level === level).map((result) => result.message);

test("unpinnedActions lists the remote actions not pinned to a commit SHA", () => {
  const workflow = [
    `      - uses: actions/checkout@${SHA} # v6`,
    "      - uses: github/gh-aw-actions/setup@v1.2.2",
    '        uses: "actions/cache@v4"',
    "      - uses: ./.github/actions/build",
    "      - uses: docker://alpine:3",
    "#   - github/gh-aw-actions/setup@v1.2.2",
  ].join("\n");
  assert.deepEqual(unpinnedActions(workflow), ["github/gh-aw-actions/setup@v1.2.2", "actions/cache@v4"]);
});

test("doctor fails a lock file that uses a gh-aw action by tag", async () => {
  const pinned = installed();
  assert.deepEqual(messages(await doctor(pinned), "FAIL").filter((m) => m.includes("by tag")), []);

  const tagged = installed("v1.2.2");
  const failures = messages(await doctor(tagged), "FAIL").filter((m) => m.includes("by tag"));
  assert.equal(failures.length, 9);
  assert.match(failures[0], /uses github\/gh-aw-actions\/setup@v1\.2\.2 by tag.*actions-lock\.json/);
});

test("doctor --remote checks the base branch and the merge method against the repository", async () => {
  const target = installed();
  const remote = (repository) => fakeGitHub({
    labels: Object.values(labelsFor(config())),
    branches: ["main", "factory-state"],
    repository: { default_branch: "main", ...repository },
  });

  const fine = await doctor({ ...target, gh: remote({ merge_methods: { merge: true, squash: true, rebase: false } }) });
  assert.ok(messages(fine, "ok").includes("merge method squash"));
  assert.ok(messages(fine, "ok").includes("base branch main"));

  const noSquash = await doctor({ ...target, gh: remote({ merge_methods: { merge: true, squash: false, rebase: true } }) });
  assert.ok(messages(noSquash, "FAIL").some((m) => /merge_method squash is not allowed.*set it to merge or rebase/.test(m)));

  const unreadable = await doctor({ ...target, gh: remote({ merge_methods: {} }) });
  assert.ok(messages(unreadable, "warn").some((m) => m.startsWith("could not read the merge methods")));
  assert.ok(!messages(unreadable, "FAIL").some((m) => m.includes("merge")));

  const master = await doctor({ ...target, gh: fakeGitHub({ branches: ["master"], repository: { default_branch: "master", merge_methods: {} } }) });
  assert.ok(messages(master, "FAIL").includes("base_branch main does not exist: set it to the default branch, master"));
});
