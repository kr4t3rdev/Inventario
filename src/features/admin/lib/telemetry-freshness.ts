const sources = new Set([
  'process', 'database', 'external_monitor', 'authentication', 'scheduler', 'backup',
]);

const nonnegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * Non-operational telemetry contract. Callers must supply the observation
 * timestamp, clock and a reviewed freshness budget (milliseconds). No SLA,
 * historical sample, external measurement or schedule is inferred here.
 * A stale last outcome is evidence about the past, never current health.
 */
export function classifyTelemetrySample(
  sample?: unknown, nowMs?: unknown, maxAgeMs?: unknown,
) {
  if (sample == null) return { state: 'not_measured' } as const;

  if (
    typeof sample !== 'object' ||
    !nonnegativeInteger(nowMs) ||
    !nonnegativeInteger(maxAgeMs) ||
    maxAgeMs === 0
  ) return { state: 'unknown' } as const;

  const { source, observedAtMs, outcome } = sample as Record<string, unknown>;
  if (
    typeof source !== 'string' || !sources.has(source) ||
    !nonnegativeInteger(observedAtMs) || observedAtMs > nowMs ||
    (outcome !== 'healthy' && outcome !== 'failed')
  ) return { state: 'unknown' } as const;

  return {
    state: nowMs - observedAtMs > maxAgeMs ? 'stale' : 'fresh',
    source,
    observedAtMs,
    lastObservedOutcome: outcome,
  } as const;
}
