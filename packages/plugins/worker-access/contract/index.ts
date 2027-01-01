import { auditKind } from '@ferretry/core-gate/contract';

export * from './endpoints.ts';
export * from './state.ts';
export * from './terminal-line.ts';
export * from './told.ts';
export * from './wire.ts';

/** What the security log is told. The commands themselves stand in this plugin's own list. */
export const WORKER_AUDIT = {
  allowed: auditKind('worker.commands-allowed'),
  refused: auditKind('worker.commands-refused'),
  ended: auditKind('worker.commands-ended'),
  reaches: auditKind('worker.reaches-changed'),
} as const;
