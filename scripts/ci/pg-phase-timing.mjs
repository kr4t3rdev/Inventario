import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function parseStart(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) return null;
  const ms = Number(value);
  return Number.isSafeInteger(ms) ? ms : null;
}

export function renderPgPhaseTiming(start, finish, status) {
  const startMs = parseStart(start);
  const elapsed = startMs !== null && Number.isSafeInteger(finish) && finish >= startMs
    ? `${finish - startMs} ms` : 'unavailable';
  const result = ['success', 'failure', 'cancelled'].includes(status) ? status : 'unknown';
  return [
    '## PostgreSQL integration phase (diagnostic wall-clock)',
    '',
    `Elapsed measured interval: ${elapsed}`,
    `Job status at observation: ${result}`,
    'Scope: dependency installation through the last reached PostgreSQL phase step; excludes runner queue, setup and teardown. This is not billed time.',
    '',
  ].join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  if (mode === 'start' && process.env.GITHUB_ENV) {
    appendFileSync(process.env.GITHUB_ENV, `CI_PG_PHASE_START_MS=${Date.now()}\n`);
  } else if (mode === 'finish' && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, renderPgPhaseTiming(
      process.env.CI_PG_PHASE_START_MS, Date.now(), process.env.CI_PG_PHASE_RESULT,
    ));
  } else {
    throw new Error('Runner timing mode or output path unavailable');
  }
}
