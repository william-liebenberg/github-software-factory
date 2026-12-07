// Routing: which reviewers a job gets, which workflow runs each stage, and what an APPROVE does.

const STAGE_WORKFLOWS = {
  intake: "factory-intake.lock.yml",
  spec: "factory-spec.lock.yml",
  build: "factory-build.lock.yml",
  gate: "factory-gate.yml",
  approve: "factory-approve.lock.yml",
  merging: "factory-merge.yml",
};

export const ROUTER_WORKFLOW = "factory-router.yml";

// Reviewers for a risk level plus the reviewers of each surface, in config order, without duplicates.
export function reviewersFor({ risk, surfaces = [] }, config) {
  const lenses = [...(config.reviewers[risk] ?? [])];
  for (const surface of surfaces) lenses.push(...(config.reviewers[`surface:${surface}`] ?? []));
  return [...new Set(lenses)];
}

export function workflowFor(stage, lens) {
  if (stage === "review") {
    if (!lens) throw new Error("review stage needs a reviewer lens");
    return `factory-review-${lens}.lock.yml`;
  }
  const workflow = STAGE_WORKFLOWS[stage];
  if (!workflow) throw new Error(`stage ${stage} has no workflow`);
  return workflow;
}

// After APPROVE: "merge" when auto_merge allows it for the job's risk, else "escalate"
// (mark the PR ready and wait for a person to merge it).
export function afterApprove(risk, config) {
  return config.auto_merge[risk] === true ? "merge" : "escalate";
}

export function branchFor(issue, slug) {
  return `factory/${issue}-${slug}`;
}
