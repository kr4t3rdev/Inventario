import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeCiTiming } from '../ci-timing-report.mjs';

const at = (seconds) => new Date(Date.UTC(2026, 11, 24) + seconds * 1000).toISOString();
const job = (id, name, seconds, extra = {}) => ({
  id, runId: 10, attempt: 2, name, startedAt: at(0), completedAt: at(seconds),
  conclusion: 'success', ...extra,
});
const fixture = () => ({
  id: 10, attempt: 2, startedAt: at(0), completedAt: at(480), conclusion: 'success',
  jobs: [60, 80, 100, 120].map((seconds, i) => job(i + 1, `Test (shard ${i + 1}/4)`, seconds))
    .concat(job(5, 'Build', 240, { startedAt: at(240), completedAt: at(480) })),
});

test('distingue duración transcurrida y suma de tiempos de jobs paralelos', () => {
  assert.deepEqual(summarizeCiTiming(fixture()), {
    runId: 10, attempt: 2, conclusion: 'success', wallSeconds: 480,
    jobSeconds: 600, jobMinutes: 10, incompleteJobs: [], skippedJobs: [],
    shards: { complete: true, seconds: [60, 80, 100, 120], maxSeconds: 120, spreadSeconds: 60 },
  });
});

test('no mezcla intentos ni ejecuciones y rechaza identificadores repetidos', () => {
  for (const extra of [{ attempt: 1 }, { runId: 11 }, { id: 2 }]) {
    const run = fixture();
    Object.assign(run.jobs[0], extra);
    assert.throws(() => summarizeCiTiming(run), /identidad|duplicad/i);
  }
});

test('rechaza timestamps inválidos o intervalos negativos', () => {
  for (const extra of [{ completedAt: 'invalido' }, { completedAt: at(-1) }]) {
    const run = fixture();
    Object.assign(run.jobs[0], extra);
    assert.throws(() => summarizeCiTiming(run), /tiempo|fecha/i);
  }
});

test('impide interpretar ejecución incompleta como duración o capacidad cero', () => {
  const run = fixture();
  Object.assign(run, { completedAt: null, conclusion: null });
  Object.assign(run.jobs[1], { completedAt: null, conclusion: null });
  const report = summarizeCiTiming(run);
  assert.equal(report.wallSeconds, null);
  assert.equal(report.jobSeconds, null);
  assert.equal(report.jobMinutes, null);
  assert.deepEqual(report.incompleteJobs, [2]);
  assert.deepEqual(report.shards, { complete: false, seconds: [60, null, 100, 120], maxSeconds: null, spreadSeconds: null });
});

test('separa skipped de incompletos y no compara shards omitidos', () => {
  const run = fixture();
  Object.assign(run.jobs[1], { startedAt: null, completedAt: null, conclusion: 'skipped' });
  run.jobs.push(job(6, 'Optional', 0, { startedAt: null, completedAt: null, conclusion: 'skipped' }));
  const report = summarizeCiTiming(run);
  assert.equal(report.jobSeconds, 520);
  assert.deepEqual(report.skippedJobs, [2, 6]);
  assert.deepEqual(report.incompleteJobs, []);
  assert.equal(report.shards.complete, false);
  assert.equal(report.shards.maxSeconds, null);
});

test('un resultado fallido conserva tiempos reales y no se presenta como aprobado', () => {
  const run = fixture();
  run.conclusion = 'failure';
  run.jobs[0].conclusion = 'failure';
  const report = summarizeCiTiming(run);
  assert.equal(report.conclusion, 'failure');
  assert.equal(report.jobSeconds, 600);
  assert.equal(report.shards.complete, true);
});

test('no compara matriz de shards incompleta y rechaza una posición duplicada', () => {
  const run = fixture();
  run.jobs.splice(1, 1);
  assert.deepEqual(summarizeCiTiming(run).shards.seconds, [60, null, 100, 120]);
  assert.equal(summarizeCiTiming(run).shards.complete, false);
  run.jobs.push(job(9, 'Test (shard 1/4)', 60));
  assert.throws(() => summarizeCiTiming(run), /duplicad/i);
});

test('rechaza fecha inexistente que Date.parse normalizaría', () => {
  const run = fixture();
  run.jobs[0].startedAt = '2026-02-30T00:00:00Z';
  assert.throws(() => summarizeCiTiming(run), /fecha/i);
});
