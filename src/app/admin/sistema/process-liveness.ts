import { useCallback, useEffect, useRef, useState } from 'react';
import { classifyTelemetrySample } from '@/features/admin/lib/telemetry-freshness';

const MAX_AGE_MS = 120_000;
const REQUEST_TIMEOUT_MS = 5_000;
type Sample = { source: 'process'; observedAtMs: number; outcome: 'healthy' | 'failed' };

export function decodeProcessLiveness(httpStatus: number, value: unknown): Sample | null {
  if (!value || typeof value !== 'object') return null;
  const { check, readiness, status, timestamp } = value as Record<string, unknown>;
  if (check !== 'liveness' || readiness !== 'not_checked' || typeof timestamp !== 'string') return null;
  const observedAtMs = Date.parse(timestamp);
  if (!Number.isFinite(observedAtMs) || observedAtMs < 0 || new Date(observedAtMs).toISOString() !== timestamp) return null;
  if (httpStatus === 200 && status === 'healthy') return { source: 'process', observedAtMs, outcome: 'healthy' };
  if (httpStatus === 503 && status === 'unhealthy') return { source: 'process', observedAtMs, outcome: 'failed' };
  return null;
}

/** The caller supplies the existing visible-panel refresh cadence. No external probe. */
export function useProcessLiveness() {
  const [sample, setSample] = useState<Sample | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [attempt, setAttempt] = useState('no consultado');
  const pending = useRef<{ controller: AbortController; timer: number } | null>(null);
  const refresh = useCallback(async () => {
    setNow(Date.now());
    if (pending.current) return;
    const controller = new AbortController();
    const request = { controller, timer: 0 };
    pending.current = request;
    setAttempt('consulta en curso');
    request.timer = window.setTimeout(() => {
      if (pending.current !== request) return;
      pending.current = null;
      controller.abort();
      setAttempt('respuesta no acreditada');
      setNow(Date.now());
    }, REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch('/api/health', {
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
      });
      const received = decodeProcessLiveness(response.status, await response.json());
      if (pending.current !== request) return;
      if (received) setSample(received);
      setAttempt(received ? 'muestra recibida' : 'respuesta no acreditada');
    } catch {
      if (pending.current === request) setAttempt('respuesta no acreditada');
    } finally {
      if (pending.current === request) {
        window.clearTimeout(request.timer);
        pending.current = null;
        setNow(Date.now());
      }
    }
  }, []);

  useEffect(() => () => {
    const request = pending.current;
    pending.current = null;
    if (request) {
      window.clearTimeout(request.timer);
      request.controller.abort();
    }
  }, []);

  const evidence = classifyTelemetrySample(sample, now, MAX_AGE_MS);
  useEffect(() => {
    if (!sample || now < sample.observedAtMs || now - sample.observedAtMs > MAX_AGE_MS) return;
    const timer = window.setTimeout(() => setNow(Date.now()), sample.observedAtMs + MAX_AGE_MS + 1 - now);
    return () => window.clearTimeout(timer);
  }, [sample, now]);
  return { refresh, attempt, evidence };
}
