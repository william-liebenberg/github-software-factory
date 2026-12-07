// The reconcile loop. `reconcile(snapshot)` is pure: from the state of every job and what
// GitHub says now, it plans the next state of each job and the effects to carry out
// (dispatches, labels, comments, PR changes). lib/router.mjs gathers the snapshot and
// carries out the plan.
import { ACTIVE_STAGES, TERMINAL_STAGES, advance, hasRoundLeft, lastRound, newJob } from "./state.mjs";
import { afterApprove, branchFor, reviewersFor, workflowFor } from "./route.mjs";
import { currentReport, listField, parseReport } from "./record.mjs";
import { hasWriteAccess, parseCommand } from "./commands.mjs";
import { authorReplied, freeSlots, newIssues, takeSlots } from "./queue.mjs";
import { renderFeedbackFile, renderIssueFile } from "./board.mjs";

// A stage run is tried twice; then the job waits for a person.
export const MAX_ATTEMPTS = 2;
// A completed run is judged only after this delay, so a report it committed just before
// it ended is always in the state we read.
const SETTLE_MS = 60_000;

export function labelsFor(config) {
  return {
    factory: config.label,
    needsInfo: `${config.label}:needs-info`,
    needsHuman: `${config.label}:needs-human`,
  };
}

// Mentions in agent-written text would notify people; break them.
export function defuse(text) {
  return String(text ?? "").replace(/@(?=[A-Za-z0-9])/g, "@\u200b");
}

const ms = (iso) => new Date(iso).getTime();

class JobPlan {
  constructor(job, data, snapshot) {
    this.job = job;
    this.data = data ?? { files: {}, comments: [], runs: {} };
    this.snapshot = snapshot;
    this.config = snapshot.config;
    this.now = snapshot.now;
    this.labels = labelsFor(snapshot.config);
    this.effects = [];
    this.writes = [];
    this.statusRequested = false;
  }

  get files() {
    return this.data.files ?? {};
  }

  effect(effect) {
    this.effects.push({ issue: this.job.issue, ...effect });
  }

  comment(number, body) {
    this.effect({ type: "comment", number, body });
  }

  // Moves the job and carries out what entering and leaving a stage implies.
  move(to, { reason = null, patch = {} } = {}) {
    const from = this.job.stage;
    this.job = advance(this.job, to, { now: this.now, reason, patch });
    const add = [];
    const remove = [];
    if (from === "needs-info") remove.push(this.labels.needsInfo);
    if (from === "needs-human") remove.push(this.labels.needsHuman);
    if (to === "needs-info") add.push(this.labels.needsInfo);
    if (to === "needs-human") {
      add.push(this.labels.needsHuman);
      if (this.job.pr && this.data.pr?.state === "open" && this.data.pr.draft) this.effect({ type: "pr_ready", number: this.job.pr });
    }
    if (to === "rejected") {
      remove.push(this.labels.factory, this.labels.needsInfo, this.labels.needsHuman);
      if (this.job.pr && this.data.pr?.state === "open") this.effect({ type: "pr_close", number: this.job.pr });
    }
    if (to === "merged") {
      remove.push(this.labels.needsInfo, this.labels.needsHuman);
      if (this.data.issue?.state === "open") this.effect({ type: "issue_close", number: this.job.issue });
    }
    if (from === "rejected") add.push(this.labels.factory);
    if (add.length || remove.length) {
      this.effect({ type: "labels", number: this.job.issue, add, remove: [...new Set(remove)].filter((l) => !add.includes(l)) });
    }
    if (ACTIVE_STAGES.has(to)) this.startRuns();
  }

  toHuman(reason, blockedStage = this.job.stage) {
    this.move("needs-human", { reason, patch: { blocked: { stage: blockedStage } } });
  }

  ref() {
    return this.job.pr && this.job.branch ? this.job.branch : this.config.base_branch;
  }

  dispatch(lens, attempt) {
    const workflow = workflowFor(this.job.stage, lens);
    const run = { workflow, run_id: null, dispatched_at: this.now, attempt };
    if (lens) run.lens = lens;
    this.effect({
      type: "dispatch",
      workflow,
      lens: lens ?? null,
      inputs: { issue: String(this.job.issue), round: String(this.job.round), ref: this.ref() },
    });
    return run;
  }

  startRuns() {
    const lenses = this.job.stage === "review" ? this.job.reviewers : [null];
    this.job = { ...this.job, active_runs: lenses.map((lens) => this.dispatch(lens, 1)) };
  }

  // ---- Events that end or redirect a job, whatever its stage ----------------

  externalEvents() {
    const { pr, issue } = this.data;
    if (pr && this.job.pr === null) this.job = { ...this.job, pr: pr.number };
    if (pr?.merged) {
      if (this.job.stage !== "merged") this.move("merged", { reason: "pull request merged" });
      return true;
    }
    if (pr && pr.state === "closed") {
      this.move("rejected", { reason: "pull request closed without merging" });
      return true;
    }
    if (issue?.state === "closed") {
      this.move("rejected", { reason: "issue closed" });
      return true;
    }
    if (issue && !issue.labels.includes(this.labels.factory)) {
      this.move("rejected", { reason: `the ${this.labels.factory} label was removed` });
      return true;
    }
    return false;
  }

  // ---- Comments: /factory commands and replies -------------------------------

  comments() {
    const fresh = (this.data.comments ?? []).filter((c) => c.id > this.job.comment_cursor && !c.is_bot);
    if (!fresh.length) return;
    this.job = { ...this.job, comment_cursor: Math.max(...fresh.map((c) => c.id)) };
    for (const comment of fresh) {
      const command = parseCommand(comment.body);
      if (!command) continue;
      if (!hasWriteAccess(comment.permission)) {
        this.comment(comment.number, `@${comment.user} only people with write access can give \`/factory\` commands.`);
        continue;
      }
      if (this.command(command, comment) === "stop") return;
    }
  }

  // A needs-info job resumes once its author has answered after the question. This is read
  // from all comments, not only new ones, so a reply that waits for a free slot is not lost.
  authorAnswered() {
    if (this.job.stage !== "needs-info") return false;
    const since = ms(this.job.history.at(-1).at);
    const after = (this.data.comments ?? []).filter((c) => !c.is_bot && ms(c.created_at) > since);
    return authorReplied(after, this.data.issue?.user);
  }

  command(command, comment) {
    const stage = this.job.stage;
    switch (command.name) {
      case "status":
        this.statusRequested = true;
        return;
      case "reject":
        if (TERMINAL_STAGES.has(stage)) return;
        this.move("rejected", { reason: defuse(command.arg) || `rejected by @${comment.user}` });
        this.comment(this.job.issue, `Rejected by @${comment.user}${command.arg ? `: ${defuse(command.arg)}` : "."}`);
        return "stop";
      case "retry":
        return this.retry(comment);
      case "feedback":
        return this.feedback(command.arg, comment);
      default:
        this.comment(comment.number, [
          `@${comment.user} I did not understand that. Commands:`,
          "- `/factory feedback <text>`: start a new round with your feedback",
          "- `/factory reject <reason>`: reject the job",
          "- `/factory retry`: run the current or blocked stage again",
          "- `/factory status`: refresh the status comment",
        ].join("\n"));
    }
  }

  retry(comment) {
    const stage = this.job.stage;
    if (stage === "merged") return;
    if (stage === "rejected" || stage === "needs-info") {
      this.move("intake", { reason: `retry by @${comment.user}` });
    } else if (stage === "needs-human") {
      const target = this.job.blocked?.stage ?? (this.files["spec.md"] ? "build" : "intake");
      this.move(target, { reason: `retry by @${comment.user}`, patch: { blocked: null } });
    } else {
      // Restart the runs of the current stage without changing seq: reports already written still count.
      this.job = { ...this.job, active_runs: [] };
      this.startRuns();
    }
  }

  feedback(text, comment) {
    const k = this.job.feedback_count + 1;
    this.writes.push({
      path: `jobs/${this.job.issue}/feedback-${k}.md`,
      content: renderFeedbackFile({ k, user: comment.user, at: comment.created_at, text }),
    });
    this.job = { ...this.job, feedback_count: k };
    if (this.job.stage !== "needs-human") {
      if (!TERMINAL_STAGES.has(this.job.stage)) {
        this.comment(comment.number, `Feedback ${k} is recorded; the next round of the builder reads it.`);
      }
      return;
    }
    const intake = this.files["intake.md"] ? parseReport(this.files["intake.md"]) : null;
    if (this.files["spec.md"]) {
      const round = this.job.round + 1;
      this.move("build", { reason: `feedback ${k} from @${comment.user}`, patch: { round, budget_start: round, blocked: null } });
    } else if (intake?.verdict === "ACCEPT") {
      this.move("spec", { reason: `feedback ${k} from @${comment.user}`, patch: { blocked: null } });
    } else {
      this.move("intake", { reason: `feedback ${k} from @${comment.user}`, patch: { blocked: null } });
    }
  }

  // ---- Stage progress ---------------------------------------------------------

  progress() {
    const stage = this.job.stage;
    if (!ACTIVE_STAGES.has(stage)) return;
    if (stage === "review") return this.review();
    const kind = { intake: "intake", spec: "spec", build: "build", gate: "checks", approve: "decision", merging: "merge" }[stage];
    const report = currentReport(this.files, this.job, kind);
    if (report) return this.onReport(kind, report);
    this.watchRuns(this.job.active_runs);
  }

  onReport(kind, report) {
    const summary = defuse(report.summary);
    const { issue } = this.job;
    switch (`${kind}:${report.verdict}`) {
      case "intake:ACCEPT": {
        const risk = report.fields.risk;
        const surfaces = listField(report.fields.surfaces);
        const slug = report.fields.slug;
        const patch = { risk, surfaces, slug, reviewers: reviewersFor({ risk, surfaces }, this.config) };
        if (!this.job.branch) patch.branch = branchFor(issue, slug);
        this.comment(issue, `**Factory intake: accepted** (risk: ${risk}${surfaces.length ? `, surfaces: ${surfaces.join(", ")}` : ""})\n\n${summary}`);
        return this.move("spec", { patch });
      }
      case "intake:NEEDS-INFO":
        this.comment(issue, `**Factory intake: more information needed**\n\n${summary}\n\nReply to this issue and the factory reads the request again.`);
        return this.move("needs-info", { reason: "waiting for the author" });
      case "intake:REJECT":
        this.comment(issue, `**Factory intake: not taken**\n\n${summary}`);
        return this.move("rejected", { reason: "rejected at intake" });
      case "spec:READY": {
        const round = this.job.round + 1;
        return this.move("build", { patch: { round, budget_start: round } });
      }
      case "spec:ESCALATE":
        this.comment(issue, `**Factory spec: needs a decision**\n\n${summary}`);
        return this.toHuman("the spec writer needs a decision");
      case "build:BUILT":
        if (!this.data.pr || this.data.pr.state !== "open") {
          return this.toHuman(`the builder reported BUILT but there is no open pull request on ${this.job.branch}`);
        }
        return this.move("gate", { patch: { pr: this.data.pr.number } });
      case "build:BLOCKED":
        this.comment(issue, `**Factory build: blocked**\n\n${summary}`);
        return this.toHuman("the builder is blocked");
      case "checks:PASS":
        return this.move("review");
      case "checks:FAIL":
        this.comment(this.job.pr ?? issue, `**Factory gate: round ${this.job.round} failed**\n\n${summary}`);
        return this.nextRoundOrHuman("the gate failed");
      case "decision:APPROVE":
        if (afterApprove(this.job.risk, this.config) === "merge") return this.move("merging");
        this.comment(this.job.pr ?? issue, `**Factory approval: approved**\n\n${summary}\n\nAuto-merge is off for ${this.job.risk} risk: merge this pull request to finish the job.`);
        return this.toHuman(`approved; auto_merge is off for ${this.job.risk} risk, so a person merges the pull request`);
      case "decision:ESCALATE":
        this.comment(this.job.pr ?? issue, `**Factory approval: escalated to a person**\n\n${summary}`);
        return this.toHuman("the approver escalated");
      case "merge:MERGED":
        return this.move("merged", { reason: "merged by the factory" });
      case "merge:FAILED":
        this.comment(issue, `**Factory merge failed**\n\n${summary}`);
        return this.toHuman("the merge failed");
      default:
        return this.toHuman(`unexpected ${kind} verdict ${report.verdict}`);
    }
  }

  review() {
    const reports = Object.fromEntries(this.job.reviewers.map((lens) => [lens, currentReport(this.files, this.job, "review", lens)]));
    const unstarted = this.job.reviewers.filter((lens) => !reports[lens] && !this.job.active_runs.some((run) => run.lens === lens));
    if (unstarted.length) {
      this.job = { ...this.job, active_runs: [...this.job.active_runs, ...unstarted.map((lens) => this.dispatch(lens, 1))] };
    }
    const pending = this.job.active_runs.filter((run) => !reports[run.lens]);
    if (pending.length) return this.watchRuns(pending);
    const changes = Object.entries(reports).filter(([, report]) => report.verdict === "CHANGES");
    if (!changes.length) return this.move("approve");
    const body = changes.map(([lens, report]) => `#### ${lens}\n\n${defuse(report.summary)}`).join("\n\n");
    this.comment(this.job.pr ?? this.job.issue, `**Factory review: round ${this.job.round} needs changes**\n\n${body}`);
    return this.nextRoundOrHuman(`changes requested by ${changes.map(([lens]) => lens).join(", ")}`);
  }

  nextRoundOrHuman(reason) {
    if (hasRoundLeft(this.job)) return this.move("build", { reason, patch: { round: this.job.round + 1 } });
    return this.toHuman(`${reason}; no rounds left (round ${this.job.round} of ${lastRound(this.job)})`, "build");
  }

  // Retries a failed, cancelled or lost run once; after that the job goes to a person.
  watchRuns(runs) {
    const timeout = this.config.stage_timeout_minutes * 60_000;
    const now = ms(this.now);
    let updated = this.job.active_runs;
    for (const run of runs) {
      const status = run.run_id ? this.data.runs?.[run.run_id] : null;
      const settled = status?.status === "completed" && now - ms(status.updated_at ?? this.now) >= SETTLE_MS;
      const lost = !status && now - ms(run.dispatched_at) >= timeout;
      if (!run.error && !settled && !lost) continue;
      const why = run.error
        ? `could not start ${run.workflow}: ${run.error}`
        : settled
          ? `${run.workflow} ended (${status.conclusion}) without a report`
          : `${run.workflow} did not report within ${this.config.stage_timeout_minutes} minutes`;
      if (run.attempt >= MAX_ATTEMPTS) return this.toHuman(`${why}, after ${run.attempt} attempts${status?.html_url ? `; last run: ${status.html_url}` : ""}`);
      const retry = this.dispatch(run.lens ?? null, run.attempt + 1);
      updated = updated.map((r) => (r === run ? retry : r));
    }
    if (updated !== this.job.active_runs) this.job = { ...this.job, active_runs: updated, updated_at: this.now };
  }

  issueFile() {
    const { issue } = this.data;
    if (!issue) return;
    const comments = (this.data.comments ?? [])
      .filter((c) => !c.is_bot && !parseCommand(c.body) && c.number === issue.number)
      .filter((c) => c.user === issue.user || hasWriteAccess(c.permission))
      .map((c) => ({ ...c, role: c.user === issue.user ? "author" : "maintainer" }));
    const content = renderIssueFile(issue, comments);
    if (this.files["issue.md"] !== content) this.writes.push({ path: `jobs/${this.job.issue}/issue.md`, content });
    if (issue.title !== this.job.title) this.job = { ...this.job, title: issue.title };
  }
}

function planExisting(job, data, snapshot) {
  const plan = new JobPlan(job, data, snapshot);
  if (job.stage === "merged") return plan;
  if (job.stage === "rejected") {
    plan.comments();
    return plan;
  }
  if (!plan.externalEvents()) {
    plan.issueFile();
    plan.comments();
    plan.progress();
  }
  return plan;
}

// A job whose plan fails keeps its state, so one bad job does not stop the others.
function planSafely(job, data, snapshot, errors) {
  try {
    return planExisting(job, data, snapshot);
  } catch (error) {
    errors.push(`#${job.issue}: ${error.message}`);
    return new JobPlan(job, data, snapshot);
  }
}

function startJob(issue, data, snapshot) {
  const job = newJob({ issue: issue.number, title: issue.title, now: snapshot.now, config: snapshot.config });
  const comments = data?.comments ?? [];
  job.comment_cursor = comments.reduce((max, c) => Math.max(max, c.id), 0);
  const plan = new JobPlan(job, { ...data, issue: data?.issue ?? issue }, snapshot);
  plan.issueFile();
  plan.startRuns();
  plan.statusRequested = true;
  return plan;
}

// snapshot: { now, config, jobs, issues, data: { [issue]: { issue, pr, files, comments, runs } } }
// returns:  { jobs, effects, writes, errors }
export function reconcile(snapshot) {
  const { config } = snapshot;
  const errors = [];
  const plans = snapshot.jobs.map((job) => planSafely(job, snapshot.data[job.issue], snapshot, errors));

  const jobsNow = plans.map((plan) => plan.job);
  const resumes = plans.filter((plan) => plan.authorAnswered()).map((plan) => plan.job.issue);
  const starts = newIssues(snapshot.issues, jobsNow, config);
  const startsByNumber = new Map(starts.map((issue) => [issue.number, issue]));
  for (const slot of takeSlots({ resumes, starts: starts.map((issue) => issue.number) }, freeSlots(jobsNow, config))) {
    if (slot.kind === "resume") {
      const plan = plans.find((p) => p.job.issue === slot.issue);
      plan.move("intake", { reason: "the author replied" });
    } else {
      plans.push(startJob(startsByNumber.get(slot.issue), snapshot.data[slot.issue], snapshot));
    }
  }

  // The comment cursor moves with every comment; it alone does not change the status.
  const material = ({ comment_cursor, ...rest }) => JSON.stringify(rest);
  const before = new Map(snapshot.jobs.map((job) => [job.issue, material(job)]));
  const effects = [];
  const writes = [];
  for (const plan of plans) {
    const issue = plan.job.issue;
    const moved = before.get(issue) !== material(plan.job);
    if (moved || plan.statusRequested) plan.effect({ type: "status", number: issue });
    effects.push(...plan.effects);
    writes.push(...plan.writes);
  }
  return { jobs: plans.map((plan) => plan.job).sort((a, b) => a.issue - b.issue), effects, writes, errors };
}
