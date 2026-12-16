import { InstantSchema } from '@ferretry/std';
import { type Observation, ObservationSchema, type WatchSpec, WatchSpecSchema } from '../../../../contract/index.ts';

export const at = (iso: string) => InstantSchema.parse(iso);
export const T0 = at('2026-12-16T17:00:00Z');

export const spec = (extra: Record<string, unknown> = {}): WatchSpec =>
  WatchSpecSchema.parse({
    probe: { kind: 'command', target: 'check-latency', timeoutSec: 20 },
    everySec: 60,
    window: 'forever',
    rules: [{ kind: 'threshold', op: 'above', limit: 500 }],
    wake: ':jonas',
    decisionApi: false,
    modelFilter: false,
    ...extra,
  });

export const seen = (extra: Record<string, unknown> = {}): Observation =>
  ObservationSchema.parse({ at: '2026-12-16T17:01:00Z', status: 'ok', ...extra });

export const FRESH = { failuresInARow: 0 } as const;
