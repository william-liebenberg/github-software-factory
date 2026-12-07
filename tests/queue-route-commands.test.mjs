import { test } from "node:test";
import assert from "node:assert/strict";
import { freeSlots, newIssues, authorReplied, takeSlots } from "../kit/.github/factory/lib/queue.mjs";
import { reviewersFor, workflowFor, afterApprove, branchFor } from "../kit/.github/factory/lib/route.mjs";
import { parseCommand, hasWriteAccess } from "../kit/.github/factory/lib/commands.mjs";
import { globToRegExp, protectedFiles } from "../kit/.github/factory/lib/glob.mjs";
import { normalizeConfig } from "../kit/.github/factory/lib/config.mjs";
import { config, job } from "./helpers.mjs";

const issue = (number, fields = {}) => ({ number, title: `#${number}`, body: "", user: "ann", state: "open", labels: ["factory"], ...fields });

test("slots: only active stages hold a slot", () => {
  const c = config({ concurrency: 3 });
  const jobs = ["intake", "build", "needs-info", "needs-human", "merged", "rejected"].map((stage, i) => job({ issue: i + 1, stage }));
  assert.equal(freeSlots(jobs, c), 1);
  assert.equal(freeSlots([...jobs, job({ issue: 9, stage: "review" }), job({ issue: 10, stage: "gate" })], c), 0);
});

test("queue: new labeled issues without a job, oldest first, never pull requests", () => {
  const issues = [issue(9), issue(4), issue(5, { pull_request: true }), issue(6, { labels: ["bug"] }), issue(7, { state: "closed" }), issue(2)];
  const jobs = [job({ issue: 2 })];
  assert.deepEqual(newIssues(issues, jobs, config()).map((i) => i.number), [4, 9]);
});

test("queue: resumed jobs take slots before new issues, within the free slots", () => {
  assert.deepEqual(takeSlots({ resumes: [8], starts: [3, 4] }, 2), [{ kind: "resume", issue: 8 }, { kind: "start", issue: 3 }]);
  assert.deepEqual(takeSlots({ resumes: [8], starts: [3] }, 0), []);
});

test("queue: only a plain comment of the author is a reply", () => {
  assert.equal(authorReplied([{ user: "ann", body: "It is for the web app." }], "ann"), true);
  assert.equal(authorReplied([{ user: "bob", body: "+1" }], "ann"), false);
  assert.equal(authorReplied([{ user: "ann", body: "/factory status" }], "ann"), false);
});

test("routing: reviewers by risk plus surfaces, without duplicates", () => {
  const c = config();
  assert.deepEqual(reviewersFor({ risk: "low", surfaces: [] }, c), ["code-quick"]);
  assert.deepEqual(reviewersFor({ risk: "medium", surfaces: ["ui"] }, c), ["code", "ux", "ui"]);
  assert.deepEqual(reviewersFor({ risk: "high", surfaces: ["security", "ui", "api"] }, c), ["code", "security", "ux", "ui"]);
  const custom = config({ reviewers: { low: ["code"], medium: ["code"], high: ["code", "security"], "surface:security": ["security"] } });
  assert.deepEqual(reviewersFor({ risk: "high", surfaces: ["security"] }, custom), ["code", "security"]);
});

test("routing: each stage has its workflow", () => {
  assert.equal(workflowFor("intake"), "factory-intake.lock.yml");
  assert.equal(workflowFor("gate"), "factory-gate.yml");
  assert.equal(workflowFor("merging"), "factory-merge.yml");
  assert.equal(workflowFor("review", "code-quick"), "factory-review-code-quick.lock.yml");
  assert.throws(() => workflowFor("review"));
  assert.throws(() => workflowFor("needs-human"));
  assert.equal(branchFor(12, "add-dark-mode"), "factory/12-add-dark-mode");
});

test("auto_merge decides what APPROVE does, for every risk level", () => {
  const defaults = config();
  assert.equal(afterApprove("low", defaults), "merge");
  assert.equal(afterApprove("medium", defaults), "escalate");
  assert.equal(afterApprove("high", defaults), "escalate");
  const all = config({ auto_merge: { low: true, medium: true, high: true } });
  for (const risk of ["low", "medium", "high"]) assert.equal(afterApprove(risk, all), "merge");
  const none = config({ auto_merge: { low: false, medium: false, high: false } });
  for (const risk of ["low", "medium", "high"]) assert.equal(afterApprove(risk, none), "escalate");
});

test("config: defaults fill in and bad values are refused", () => {
  assert.equal(normalizeConfig({ concurrency: 4 }).max_rounds, 3);
  assert.equal(normalizeConfig({ auto_merge: { medium: true } }).auto_merge.low, true);
  assert.throws(() => normalizeConfig({ merge_method: "fast-forward" }), /merge_method/);
  assert.throws(() => normalizeConfig({ concurrency: 0 }), /concurrency/);
  assert.throws(() => normalizeConfig({ auto_merge: { low: "yes" } }), /auto_merge.low/);
  assert.throws(() => normalizeConfig({ reviewers: { low: [], medium: ["code"], high: ["code"] } }), /reviewers.low/);
});

test("commands: parsing", () => {
  assert.equal(parseCommand("thanks!"), null);
  assert.equal(parseCommand("see /factory status"), null);
  assert.deepEqual(parseCommand("/factory status"), { name: "status", arg: "" });
  assert.deepEqual(parseCommand("/factory retry\r\n"), { name: "retry", arg: "" });
  assert.deepEqual(parseCommand("/factory reject out of scope"), { name: "reject", arg: "out of scope" });
  assert.deepEqual(parseCommand("/factory feedback use CSS variables\nand keep the old theme"), {
    name: "feedback", arg: "use CSS variables\nand keep the old theme",
  });
  assert.deepEqual(parseCommand("/factory feedback"), { name: "invalid", arg: "/factory feedback needs text" });
  assert.deepEqual(parseCommand("/factory deploy"), { name: "unknown", arg: "deploy" });
  assert.deepEqual(parseCommand("/factory"), { name: "unknown", arg: "" });
});

test("commands: only write access counts", () => {
  for (const permission of ["admin", "maintain", "write"]) assert.equal(hasWriteAccess(permission), true);
  for (const permission of ["triage", "read", "none", undefined]) assert.equal(hasWriteAccess(permission), false);
});

test("protected paths", () => {
  assert.ok(globToRegExp(".github/**").test(".github/workflows/ci.yml"));
  assert.ok(!globToRegExp(".github/**").test("src/.github"));
  assert.ok(globToRegExp("**/*.lock").test("a/b/c.lock"));
  assert.ok(globToRegExp("**/*.lock").test("c.lock"));
  assert.ok(!globToRegExp("src/*.js").test("src/a/b.js"));
  assert.deepEqual(protectedFiles(["src/a.js", ".github/agents/x.agent.md", "AGENTS.md"], [".github/**", "AGENTS.md"]), [
    ".github/agents/x.agent.md", "AGENTS.md",
  ]);
});
