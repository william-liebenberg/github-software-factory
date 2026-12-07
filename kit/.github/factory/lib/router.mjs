// One router tick: gather a snapshot from the state checkout and GitHub, reconcile it,
// carry out the effects, and commit the new state.
import { TERMINAL_STAGES, listJobs, readJobFiles, writeJob, writeStateFile, commitAndPush } from "./state.mjs";
import { reconcile } from "./reconcile.mjs";
import { newIssues } from "./queue.mjs";
import { linksFor, renderBoard, renderStatus } from "./board.mjs";

export async function gather({ gh, stateDir, config, now, eventIssue = null }) {
  const jobs = listJobs(stateDir);
  const issues = await gh.listOpenIssues(config.label);
  const permissions = new Map();
  const permissionOf = async (user) => {
    if (!permissions.has(user)) permissions.set(user, await gh.permission(user));
    return permissions.get(user);
  };
  const withPermissions = async (comments) => {
    for (const comment of comments) comment.permission = comment.is_bot ? "none" : await permissionOf(comment.user);
    return comments;
  };

  const data = {};
  for (const job of jobs) {
    if (job.stage === "merged") continue;
    // A rejected job only wakes up on a comment (`/factory retry`), so it is read only then.
    if (job.stage === "rejected" && job.issue !== eventIssue) continue;
    const issue = await gh.getIssue(job.issue);
    const pr = job.pr ? await gh.getPullRequest(job.pr) : job.branch ? await gh.findPullRequest(job.branch) : null;
    const comments = await gh.listComments(job.issue);
    if (pr) comments.push(...(await gh.listComments(pr.number)));
    comments.sort((a, b) => a.id - b.id);
    const runs = {};
    for (const run of job.active_runs) {
      if (run.run_id) runs[run.run_id] = await gh.getRun(run.run_id);
    }
    data[job.issue] = { issue, pr, comments: await withPermissions(comments), runs, files: readJobFiles(stateDir, job.issue) };
  }
  // At most `concurrency` new jobs can start in one tick.
  for (const issue of newIssues(issues, jobs, config).slice(0, config.concurrency)) {
    data[issue.number] = { issue, pr: null, comments: await withPermissions(await gh.listComments(issue.number)), runs: {}, files: {} };
  }
  return { now, config, jobs, issues, data };
}

// Carries out the effects in order. A failed effect is reported and does not stop the others;
// a failed dispatch is stored on its run so the next tick retries it.
export async function apply({ gh, plan, config, links, repoUrl, log = console.log }) {
  const jobs = new Map(plan.jobs.map((job) => [job.issue, job]));
  const errors = [];
  for (const effect of plan.effects) {
    const job = jobs.get(effect.issue);
    try {
      switch (effect.type) {
        case "dispatch": {
          const run = job.active_runs.find((r) => r.workflow === effect.workflow && (r.lens ?? null) === effect.lens && !r.run_id && !r.error);
          try {
            const id = await gh.dispatch(effect.workflow, config.base_branch, effect.inputs);
            if (run) run.run_id = id;
            log(`#${effect.issue}: dispatched ${effect.workflow}${id ? ` (run ${id})` : ""}`);
          } catch (error) {
            if (run) run.error = error.message;
            throw error;
          }
          break;
        }
        case "comment":
          await gh.createComment(effect.number, effect.body);
          break;
        case "labels":
          await gh.addLabels(effect.number, effect.add);
          for (const label of effect.remove) await gh.removeLabel(effect.number, label);
          break;
        case "pr_ready":
          await gh.markReady(effect.number);
          break;
        case "pr_close":
          await gh.closePullRequest(effect.number);
          break;
        case "issue_close":
          await gh.closeIssue(effect.number);
          break;
        case "status": {
          const body = renderStatus(job, { links, stateBranch: config.state_branch, repoUrl });
          const updated = job.status_comment_id ? await gh.updateComment(job.status_comment_id, body) : false;
          if (!updated) job.status_comment_id = await gh.createComment(effect.number, body);
          break;
        }
        default:
          throw new Error(`unknown effect ${effect.type}`);
      }
    } catch (error) {
      errors.push(`#${effect.issue} ${effect.type}: ${error.message}`);
    }
  }
  return errors;
}

export async function runRouter({ gh, stateDir, config, serverUrl = "https://github.com", eventIssue = null, dryRun = false, log = console.log }) {
  const now = new Date().toISOString();
  const snapshot = await gather({ gh, stateDir, config, now, eventIssue });
  const plan = reconcile(snapshot);
  if (dryRun) return { plan, errors: plan.errors };
  const links = linksFor({ serverUrl, repo: gh.repo });
  const save = (message) => {
    for (const job of plan.jobs) writeJob(stateDir, job);
    const board = renderBoard(plan.jobs.filter((job) => !TERMINAL_STAGES.has(job.stage) || job.updated_at > daysAgo(now, 30)), { links });
    writeStateFile(stateDir, "BOARD.md", board);
    commitAndPush(stateDir, message, { branch: config.state_branch });
  };
  // The new state is pushed before any effect, so a stage run reads the files written for it
  // (a new job's issue.md, a feedback file) and a failed push starts nothing.
  for (const write of plan.writes) writeStateFile(stateDir, write.path, write.content);
  const moves = plan.jobs
    .filter((job) => job.history.at(-1)?.at === now)
    .map((job) => `#${job.issue} ${job.history.at(-1).from ?? "new"}->${job.stage}`);
  save(`router: ${moves.join(", ") || "tick"}`);
  const errors = [...plan.errors, ...(await apply({ gh, plan, config, links, repoUrl: `${serverUrl}/${gh.repo}`, log }))];
  // Then the ids of the runs and comments that the effects created.
  save("router: run and comment ids");
  return { plan, errors };
}

function daysAgo(iso, days) {
  return new Date(new Date(iso).getTime() - days * 86_400_000).toISOString();
}
