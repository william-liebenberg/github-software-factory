// The queue: which labeled issues and waiting jobs may start, within the concurrency slots.
import { ACTIVE_STAGES } from "./state.mjs";
import { parseCommand } from "./commands.mjs";

export function freeSlots(jobs, config) {
  const busy = jobs.filter((job) => ACTIVE_STAGES.has(job.stage)).length;
  return Math.max(0, config.concurrency - busy);
}

// Open issues with the factory label that have no job yet, oldest first.
export function newIssues(issues, jobs, config) {
  const known = new Set(jobs.map((job) => job.issue));
  return issues
    .filter((issue) => !issue.pull_request && issue.state === "open")
    .filter((issue) => issue.labels.includes(config.label))
    .filter((issue) => !known.has(issue.number))
    .sort((a, b) => a.number - b.number);
}

// True when the issue author answered with a plain comment (not a /factory command).
export function authorReplied(comments, author) {
  return comments.some((comment) => comment.user === author && !parseCommand(comment.body));
}

// Resumed jobs go before new issues; each takes one free slot.
export function takeSlots({ resumes, starts }, free) {
  const ordered = [
    ...resumes.map((issue) => ({ kind: "resume", issue })),
    ...starts.map((issue) => ({ kind: "start", issue })),
  ];
  return ordered.slice(0, free);
}
