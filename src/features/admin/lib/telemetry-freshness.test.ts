import { describe, expect, it } from 'vitest';

import { classifyTelemetrySample } from './telemetry-freshness';

const processSample = {
  source: 'process', observedAtMs: 1000, outcome: 'healthy',
};
const externalFailure = {
  source: 'external_monitor', observedAtMs: 1000, outcome: 'failed',
};

describe('operational telemetry freshness contract', () => {
  it.each([processSample, externalFailure])(
    'preserves a fresh observed outcome without inferring another source',
    sample => {
      expect(classifyTelemetrySample(sample, 1100, 100)).toEqual({
        state: 'fresh', source: sample.source, observedAtMs: 1000,
        lastObservedOutcome: sample.outcome,
      });
    },
  );

  it.each([processSample, externalFailure])(
    'labels expired observations stale regardless of their last outcome',
    sample => {
      expect(classifyTelemetrySample(sample, 1101, 100)).toEqual({
        state: 'stale', source: sample.source, observedAtMs: 1000,
        lastObservedOutcome: sample.outcome,
      });
    },
  );

  it.each([undefined, null])('does not invent an absent observation', sample => {
    expect(classifyTelemetrySample(sample, 1100, 100)).toEqual({
      state: 'not_measured',
    });
  });

  it.each([
    { ...processSample, observedAtMs: 1101 },
    { ...processSample, observedAtMs: -1 },
    { ...processSample, observedAtMs: 10.5 },
    { ...processSample, observedAtMs: Number.NaN },
    { ...processSample, source: 'unknown_provider' },
    { ...processSample, outcome: 'unknown' },
    {},
  ])('rejects invalid observation evidence', sample => {
    expect(classifyTelemetrySample(sample, 1100, 100)).toEqual({ state: 'unknown' });
  });

  it.each([
    [1100, undefined],
    [1100, 0],
    [1100, -1],
    [1100, Number.POSITIVE_INFINITY],
    [undefined, 100],
    [-1, 100],
  ])('requires an explicit valid clock and freshness threshold', (now, maxAge) => {
    expect(classifyTelemetrySample(processSample, now, maxAge)).toEqual({
      state: 'unknown',
    });
  });
});
