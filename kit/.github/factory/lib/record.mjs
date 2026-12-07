// Stage reports: their formats, their validation, and how they are stored.
//
// A report is Markdown. Its first line is the verdict. Optional "Key: value" lines follow,
// then a "## Summary" section that the router may post on the issue or the PR.
// When a report is stored, a trailer records the job's `seq` at that time; the router
// only reads reports whose seq matches the job's current seq.
import { readJob, TERMINAL_STAGES, writeStateFile } from "./state.mjs";

export const MAX_REPORT_CHARS = 100_000;
export const MAX_LOG_CHARS = 60_000;
const TRAILER = "<!-- factory-record";

export const KINDS = {
  intake: { stage: "intake", verdicts: ["ACCEPT", "NEEDS-INFO", "REJECT"], path: () => "intake.md" },
  spec: { stage: "spec", verdicts: ["READY", "ESCALATE"], path: () => "spec.md" },
  build: { stage: "build", verdicts: ["BUILT", "BLOCKED"], perRound: true, path: ({ round }) => `round-${round}/build.md` },
  checks: { stage: "gate", verdicts: ["PASS", "FAIL"], perRound: true, path: ({ round }) => `round-${round}/checks.md` },
  review: {
    stage: "review", verdicts: ["PASS", "CHANGES"], perRound: true,
    path: ({ round, lens }) => `round-${round}/review-${lens}.md`,
  },
  decision: { stage: "approve", verdicts: ["APPROVE", "ESCALATE"], path: () => "decision.md" },
  merge: { stage: "merging", verdicts: ["MERGED", "FAILED"], path: () => "merge.md" },
};

export const RISKS = ["low", "medium", "high"];
const NAME = /^[a-z][a-z0-9-]*$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export class RecordError extends Error {
  constructor(message) {
    super(message);
    this.name = "RecordError";
  }
}

export function reportPath(kind, { round, lens } = {}) {
  const spec = KINDS[kind];
  if (!spec) throw new RecordError(`unknown report kind ${kind}`);
  return spec.path({ round, lens });
}

export function parseReport(text) {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const verdict = (lines[0] ?? "").trim();
  const fields = {};
  let i = 1;
  for (; i < lines.length; i++) {
    const match = /^([A-Za-z][A-Za-z-]*):\s*(.*)$/.exec(lines[i]);
    if (!match) break;
    fields[match[1].toLowerCase()] = match[2].trim();
  }
  const body = lines.slice(i).join("\n");
  const summaryMatch = /^## Summary[ \t]*\n([\s\S]*?)(?=^## |^<!-- factory-record|(?![\s\S]))/m.exec(body);
  const trailerMatch = /<!-- factory-record ([^>]*?) -->/.exec(body);
  const trailer = {};
  if (trailerMatch) {
    for (const pair of trailerMatch[1].split(/\s+/)) {
      const [key, value] = pair.split("=");
      if (key && value !== undefined) trailer[key] = value;
    }
  }
  return {
    verdict,
    fields,
    summary: summaryMatch ? summaryMatch[1].trim() : "",
    seq: trailer.seq ? Number(trailer.seq) : null,
    run: trailer.run ?? null,
    text: String(text ?? ""),
  };
}

export function listField(value) {
  if (!value || /^none$/i.test(value)) return [];
  return value.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
}

// Checks the content of a report for its kind. Returns the parsed report.
export function validateReport(kind, content) {
  const spec = KINDS[kind];
  if (!spec) throw new RecordError(`unknown report kind ${kind}`);
  if (typeof content !== "string" || !content.trim()) throw new RecordError("report is empty");
  if (content.length > MAX_REPORT_CHARS) throw new RecordError(`report is longer than ${MAX_REPORT_CHARS} characters`);
  if (content.includes(TRAILER)) throw new RecordError("report must not contain a factory-record trailer");
  const report = parseReport(content);
  if (!spec.verdicts.includes(report.verdict)) {
    throw new RecordError(`first line of a ${kind} report must be one of ${spec.verdicts.join(", ")}; got "${report.verdict.slice(0, 40)}"`);
  }
  if (!report.summary) throw new RecordError(`a ${kind} report needs a non-empty "## Summary" section`);
  if (kind === "intake" && report.verdict === "ACCEPT") {
    if (!RISKS.includes(report.fields.risk)) throw new RecordError(`ACCEPT needs "Risk: ${RISKS.join("|")}"`);
    if (!SLUG.test(report.fields.slug ?? "") || report.fields.slug.length > 40) {
      throw new RecordError('ACCEPT needs "Slug: <lowercase-words-with-dashes>" of at most 40 characters');
    }
    const surfaces = listField(report.fields.surfaces);
    if (surfaces.some((surface) => !NAME.test(surface))) throw new RecordError('"Surfaces:" must be a comma-separated list of names, or none');
  }
  return report;
}

// Refuses a report when the job is not in the stage, round or reviewer set it is for.
export function checkTarget(job, { kind, issue, round, lens }) {
  const spec = KINDS[kind];
  if (!spec) throw new RecordError(`unknown report kind ${kind}`);
  if (!job) throw new RecordError(`job #${issue} does not exist`);
  if (job.stage !== spec.stage) throw new RecordError(`job #${job.issue} is in stage ${job.stage}, not ${spec.stage}`);
  if (spec.perRound && Number(round) !== job.round) {
    throw new RecordError(`job #${job.issue} is in round ${job.round}, not ${round}`);
  }
  if (kind === "review" && !job.reviewers.includes(lens)) {
    throw new RecordError(`job #${job.issue} has no ${lens} reviewer`);
  }
}

// The content of the single factory_report item in a gh-aw agent output file.
export function contentFromAgentOutput(json) {
  const data = typeof json === "string" ? JSON.parse(json) : json;
  const items = (data?.items ?? []).filter((item) => item.type === "factory_report");
  if (items.length === 0) throw new RecordError("the agent output has no factory_report item");
  const content = items[items.length - 1].content;
  if (typeof content !== "string") throw new RecordError("factory_report item has no content");
  return { content, count: items.length };
}

// Validates and stores a report in the state checkout. Does not commit.
// A job a person finished while the run worked returns { skipped } instead.
export function recordReport({ stateDir, kind, issue, round, lens, content, log, runId, workflow, now }) {
  const job = readJob(stateDir, issue);
  if (job && TERMINAL_STAGES.has(job.stage)) return { skipped: `job #${issue} is already ${job.stage}` };
  checkTarget(job, { kind, issue, round, lens });
  const report = validateReport(kind, content);
  const rel = reportPath(kind, { round: job.round, lens });
  const trailer = `${TRAILER} seq=${job.seq} run=${runId ?? "local"} workflow=${workflow ?? "local"} at=${now} -->`;
  writeStateFile(stateDir, `jobs/${issue}/${rel}`, `${content.replace(/\s+$/, "")}\n\n${trailer}\n`);
  if (log !== undefined && kind === "checks") {
    const tail = log.length > MAX_LOG_CHARS ? log.slice(-MAX_LOG_CHARS) : log;
    writeStateFile(stateDir, `jobs/${issue}/round-${job.round}/checks.log`, tail);
  }
  return { path: `jobs/${issue}/${rel}`, verdict: report.verdict, job };
}

// The report of a kind for the job's current visit of its stage, or null.
export function currentReport(files, job, kind, lens) {
  const text = files[reportPath(kind, { round: job.round, lens })];
  if (!text) return null;
  const report = parseReport(text);
  return report.seq === job.seq ? report : null;
}
