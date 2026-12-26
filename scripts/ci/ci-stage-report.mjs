import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { summarizeGithubCiAttempt } from './ci-timing-adapter.mjs';

const predecessors = ['Lint', 'Typecheck', ...[1, 2, 3, 4].map((i) => `Test (shard ${i}/4)`),
  'integration / Integration tests (PostgreSQL)', 'Combined unit coverage'];
const names = [...predecessors, 'Build', 'Required CI checks', 'integration / Chromium E2E (manual, PostgreSQL aislado)'];

/** Offline observation of one complete CI metadata page; depends on the known workflow layout. */
export function summarizeCiStages({ run, jobs, expected }) {
  const summary = summarizeGithubCiAttempt(run, jobs, expected);
  const byName = new Map(jobs.jobs.map((job) => [job.name, job]));
  if (byName.size !== names.length || jobs.jobs.length !== names.length || names.some((name) => !byName.has(name))) {
    throw new Error('CI stage layout does not match this report');
  }
  const stages = names.map((name) => {
    const job = byName.get(name);
    const seconds = job.conclusion && job.conclusion !== 'skipped' && job.started_at && job.completed_at
      ? (Date.parse(job.completed_at) - Date.parse(job.started_at)) / 1000 : null;
    return { name, conclusion: job.conclusion ?? null, seconds };
  });
  const measured = stages.filter((stage) => stage.seconds !== null);
  const longestStages = summary.jobSeconds === null || !measured.length ? null : measured
    .filter((stage) => stage.seconds === Math.max(...measured.map((entry) => entry.seconds))).map((stage) => stage.name);
  const before = predecessors.map((name) => byName.get(name));
  const build = byName.get('Build');
  let buildObservation = null;
  if (run.status === 'completed' && run.run_started_at && build.conclusion === 'success' &&
      build.started_at && build.completed_at && before.every((job) => job.conclusion === 'success' &&
        job.started_at && job.completed_at && Date.parse(job.started_at) >= Date.parse(run.run_started_at))) {
    const latest = Math.max(...before.map((job) => Date.parse(job.completed_at)));
    const gapSeconds = (Date.parse(build.started_at) - latest) / 1000;
    if (gapSeconds >= 0) {
      buildObservation = { lastCompleted: predecessors.filter((name) => Date.parse(byName.get(name).completed_at) === latest), gapSeconds };
    }
  }
  return {
    ...summary, stages, longestStages, buildObservation,
    scope: 'Observed elapsed metadata only, not billed time or optimal critical path; null means unavailable.',
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = summarizeCiStages(JSON.parse(readFileSync(0, 'utf8')));
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch {
    process.stderr.write('CI report unavailable: input metadata invalid or incomplete layout.\n');
    process.exitCode = 1;
  }
}
