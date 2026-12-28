import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const matrixPath = 'openspec/changes/fortalecer-ci-cd/fixtures/business-evidence-matrix.json';
const load = () => JSON.parse(readFileSync(matrixPath, 'utf8'));
const ids = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'M1', 'M2'];
const coverage = ['documented-case', 'partial', 'not-evidenced'];

test('the contractual inventory is explicitly static and covers all required scopes once', () => {
  const report = load();
  assert.equal(report.scope, 'static-inventory-only');
  assert.match(report.baseReviewed, /^[a-f0-9]{40}$/);
  assert.deepEqual(report.requirements.map(({ id }) => id), ids);
  assert.equal(new Set(report.requirements.map(({ id }) => id)).size, ids.length);
  assert.equal(report.requirements.some(item => 'passed' in item || 'certified' in item || 'runId' in item), false);
});

test('every evidence item records a concrete existing source and does not claim execution', () => {
  const { requirements } = load();
  for (const item of requirements) {
    assert.ok(coverage.includes(item.coverage), item.id);
    assert.ok(item.expectation.length > 0 && item.outstanding.length > 0, item.id);
    assert.ok(Array.isArray(item.sources), item.id);
    assert.equal(item.sources.length > 0, item.coverage !== 'not-evidenced', item.id);
    for (const source of item.sources) {
      assert.match(source.path, /^(src\/|prisma\/|e2e\/|\.github\/workflows\/)[A-Za-z0-9_./-]+$/);
      assert.ok(!source.path.split('/').includes('..'), source.path);
      assert.ok(existsSync(resolve(source.path)), source.path);
      assert.ok(source.case.length > 0, source.path);
      assert.ok(['unit', 'postgres', 'manual-e2e', 'workflow'].includes(source.kind), source.path);
      assert.equal('result' in source || 'passed' in source, false);
    }
  }
});

test('partial POS replay, UI pricing, FIFO variants and sale FX cannot be labeled complete', () => {
  const rows = new Map(load().requirements.map(item => [item.id, item]));
  for (const id of ['B2', 'B3', 'B5', 'B7']) assert.equal(rows.get(id).coverage, 'partial');
  assert.ok(rows.get('B3').sources.some(source => source.kind === 'manual-e2e'));
  assert.equal(rows.get('B9').coverage, 'not-evidenced');
  assert.deepEqual(rows.get('B9').sources, []);
});

test('migration from empty is not evidence of restoration and continuity from historic data', () => {
  const rows = new Map(load().requirements.map(item => [item.id, item]));
  assert.equal(rows.get('M1').coverage, 'documented-case');
  assert.equal(rows.get('M2').coverage, 'partial');
  assert.notEqual(rows.get('M1').expectation, rows.get('M2').expectation);
  assert.ok(rows.get('M1').sources.every(source => source.kind === 'workflow'));
  assert.ok(rows.get('M2').sources.every(source => source.kind === 'postgres' || source.kind === 'unit'));
});

test('matrix tests register in the existing Node entrypoint', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.ok(scripts['test:node'].includes('scripts/ci/__tests__/business-evidence-matrix.node.mjs'));
});
