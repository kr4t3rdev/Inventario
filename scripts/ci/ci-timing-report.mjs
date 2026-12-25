// Input is an already-normalized, complete list of jobs for one workflow attempt.
// Times measure elapsed job duration, not billed runner minutes.
function timestamp(value) {
  if (value == null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) {
    throw new Error('Fecha inválida');
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) !== value.slice(0, 19)) {
    throw new Error('Fecha inválida');
  }
  return ms;
}

function duration({ startedAt, completedAt, conclusion }) {
  const start = timestamp(startedAt);
  const end = timestamp(completedAt);
  if (start !== null && end !== null && end < start) throw new Error('Tiempo negativo');
  return start === null || end === null || !conclusion ? null : (end - start) / 1000;
}

const positiveInteger = (n) => Number.isSafeInteger(n) && n > 0;

export function summarizeCiTiming(run) {
  if (!positiveInteger(run.id) || !positiveInteger(run.attempt) || !Array.isArray(run.jobs)) {
    throw new Error('Identidad de ejecución inválida');
  }
  const wallSeconds = duration(run);
  const seen = new Set();
  const shardIds = new Set();
  const seconds = [null, null, null, null];
  const incompleteJobs = [];
  const skippedJobs = [];
  let sum = 0;
  for (const job of run.jobs) {
    if (!positiveInteger(job.id) || job.runId !== run.id || job.attempt !== run.attempt) {
      throw new Error('Identidad de job inválida');
    }
    if (seen.has(job.id)) throw new Error('Job duplicado');
    seen.add(job.id);
    const elapsed = duration(job);
    const shard = /^Test \(shard ([1-4])\/4\)$/.exec(job.name)?.[1];
    if (shard && shardIds.has(shard)) throw new Error('Shard duplicado');
    if (shard) shardIds.add(shard);
    if (job.conclusion === 'skipped') {
      skippedJobs.push(job.id);
      continue;
    }
    if (elapsed === null) incompleteJobs.push(job.id);
    else sum += elapsed;
    if (shard) seconds[Number(shard) - 1] = elapsed;
  }
  const jobSeconds = wallSeconds !== null && run.jobs.length && !incompleteJobs.length ? sum : null;
  const complete = seconds.every((value) => value !== null);
  const maxSeconds = complete ? Math.max(...seconds) : null;
  return {
    runId: run.id, attempt: run.attempt, conclusion: run.conclusion ?? null,
    wallSeconds, jobSeconds, jobMinutes: jobSeconds === null ? null : jobSeconds / 60,
    incompleteJobs, skippedJobs,
    shards: { complete, seconds, maxSeconds, spreadSeconds: complete ? maxSeconds - Math.min(...seconds) : null },
  };
}
