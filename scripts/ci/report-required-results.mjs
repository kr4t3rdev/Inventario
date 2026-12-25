import { appendFileSync } from 'node:fs';

const jobs = ['lint', 'typecheck', 'test', 'coverage', 'integration', 'build'];
const states = new Set(['success', 'failure', 'cancelled', 'skipped']);
const numeric = (value) => typeof value === 'string' && /^[0-9]+$/.test(value) ? value : 'unknown';

const results = JSON.parse(process.env.REQUIRED_RESULTS || '{}');
const output = process.env.GITHUB_STEP_SUMMARY;
if (!output) throw new Error('Step summary path is required');

const rows = jobs.map((name) => {
  const result = results?.[name]?.result;
  const state = result == null ? 'missing' : states.has(result) ? result : 'unknown';
  return `| ${name} | ${state} |`;
});

appendFileSync(output, [
  '## CI dependency results (diagnostic only)',
  '',
  `Run ${numeric(process.env.GITHUB_RUN_ID)}, attempt ${numeric(process.env.GITHUB_RUN_ATTEMPT)}`,
  '',
  '| Dependency | Result |',
  '| --- | --- |',
  ...rows,
  '',
].join('\n') + '\n');
