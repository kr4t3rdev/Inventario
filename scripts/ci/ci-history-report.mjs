import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { summarizeCiStages } from './ci-stage-report.mjs';

function range(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    median: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
    min: sorted[0], max: sorted.at(-1),
  };
}

/** Offline cohort summary, not an attestation of the supplied metadata or workflow fingerprint. */
export function summarizeCiHistory(samples) {
  if (!Array.isArray(samples)) throw new Error('Expected an array of CI attempts');
  const seen = new Set();
  const groups = new Map();
  for (const sample of samples) {
    const { workflowFingerprint } = sample;
    if (typeof workflowFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(workflowFingerprint)) {
      throw new Error('Expected SHA-256 workflow fingerprint');
    }
    const report = summarizeCiStages(sample);
    const { identity, stages, results, buildObservation } = report;
    const attemptKey = `${identity.id}:${identity.attempt}`;
    if (seen.has(attemptKey)) throw new Error('Duplicate CI attempt');
    seen.add(attemptKey);
    const key = `${identity.event}:${identity.workflowId}:${workflowFingerprint}`;
    if (!groups.has(key)) groups.set(key, {
      event: identity.event, workflowId: identity.workflowId, workflowFingerprint, included: [], excluded: [], observations: [],
    });
    const group = groups.get(key);
    const byName = new Map(sample.jobs.jobs.map((job) => [job.name, job]));
    const started = (name) => Date.parse(byName.get(name).started_at);
    const ended = (name) => Date.parse(byName.get(name).completed_at);
    const chronological = stages.slice(0, 10).every(({ name }) => started(name) >= Date.parse(sample.run.run_started_at)) &&
      stages.slice(2, 6).every(({ name }) => ended(name) <= started('Combined unit coverage')) &&
      ended('Build') <= started('Required CI checks');
    const complete = chronological && report.status === 'completed' && report.conclusion === 'success' && results.success === 10 &&
      results.skipped === 1 && stages.slice(0, 10).every((stage) => stage.conclusion === 'success' && stage.seconds !== null) &&
      stages[10].conclusion === 'skipped' && report.wallSeconds !== null && report.jobSeconds !== null &&
      report.shards.complete && buildObservation !== null;
    const reason = identity.attempt !== 1 ? 'retry' : complete ? null : 'not-complete-success';
    if (reason) group.excluded.push({ ...identity, reason });
    else {
      group.included.push(identity);
      group.observations.push({
        wallSeconds: report.wallSeconds, jobSeconds: report.jobSeconds,
        postgresSeconds: stages[6].seconds, buildSeconds: stages[8].seconds,
        shardSpreadSeconds: report.shards.spreadSeconds, buildGapSeconds: buildObservation.gapSeconds,
      });
    }
  }
  return {
    groups: [...groups.values()].map(({ observations, ...group }) => ({
      ...group, metrics: observations.length < 3 ? null : Object.fromEntries(
        Object.keys(observations[0]).map((metric) => [metric, range(observations.map((entry) => entry[metric]))]),
      ),
    })),
    scope: 'Observed first-attempt complete successes grouped by event, workflow ID and supplied workflow fingerprint; null means insufficient samples. This is not causal evidence, not billing or savings, and not independently verified metadata.',
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(`${JSON.stringify(summarizeCiHistory(JSON.parse(readFileSync(0, 'utf8'))), null, 2)}\n`);
  } catch {
    process.stderr.write('CI history unavailable: invalid or duplicate attempt metadata.\n');
    process.exitCode = 1;
  }
}
