import { summarizeCiTiming } from './ci-timing-report.mjs';

const positiveInteger = (n) => Number.isSafeInteger(n) && n > 0;
const conclusions = new Set([
  'success', 'failure', 'cancelled', 'skipped', 'timed_out', 'neutral', 'action_required',
  'stale', 'startup_failure',
]);
const pending = new Set(['queued', 'in_progress', 'requested', 'waiting', 'pending']);

function checkState(status, conclusion) {
  if (status === 'completed' ? !conclusions.has(conclusion) : !pending.has(status) || conclusion != null) {
    throw new Error('Estado de ejecución inválido');
  }
}

/** Maps complete metadata from one owned CI run attempt, without fetching or executing anything. */
export function summarizeGithubCiAttempt(run, page, expected) {
  const { id, attempt, sha, branch, event, workflowId } = expected;
  if (!positiveInteger(id) || !positiveInteger(attempt) || !positiveInteger(workflowId) ||
    typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha) ||
    typeof branch !== 'string' || !branch || !['pull_request', 'push'].includes(event) ||
    run?.id !== id || run.run_attempt !== attempt || run.head_sha !== sha ||
    run.head_branch !== branch || run.event !== event || run.workflow_id !== workflowId) {
    throw new Error('Identidad de ejecución inválida');
  }
  if (!Array.isArray(page?.jobs) || page.total_count !== page.jobs.length) {
    throw new Error('Página de jobs incompleta');
  }
  checkState(run.status, run.conclusion);
  const results = { success: 0, skipped: 0, failure: 0, cancelled: 0, other: 0, incomplete: 0 };
  const jobs = page.jobs.map((job) => {
    if (job.run_id !== id || job.run_attempt !== attempt || job.head_sha !== sha ||
      !positiveInteger(job.id) || typeof job.name !== 'string') {
      throw new Error('Identidad de job inválida');
    }
    checkState(job.status, job.conclusion);
    const conclusion = job.conclusion ?? null;
    const category = conclusion === null ? 'incomplete' :
      ['success', 'skipped', 'failure', 'cancelled'].includes(conclusion) ? conclusion : 'other';
    results[category] += 1;
    return {
      id: job.id, runId: id, attempt, name: job.name, conclusion,
      startedAt: conclusion === 'skipped' ? null : job.started_at ?? null,
      completedAt: conclusion === 'skipped' ? null : job.completed_at ?? null,
    };
  });
  const executed = jobs.filter((job) => job.conclusion !== 'skipped');
  const complete = run.status === 'completed' && executed.length > 0 &&
    executed.every((job) => job.startedAt !== null && job.completedAt !== null && job.conclusion !== null);
  const completedAt = complete ? executed.reduce((latest, job) =>
    Date.parse(job.completedAt) > Date.parse(latest) ? job.completedAt : latest, executed[0].completedAt) : null;
  return {
    identity: { id, attempt, sha, branch, event, workflowId },
    status: run.status, results,
    ...summarizeCiTiming({
      id, attempt, jobs, startedAt: run.run_started_at ?? null, completedAt,
      conclusion: run.conclusion ?? null,
    }),
  };
}
