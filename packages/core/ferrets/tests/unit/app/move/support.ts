/** Fixtures for the move page's suites: a ferret summary and a few daemon answers, as the contract spells them. */
import type { FerretId } from '@ferretry/kernel/contract';
import type { FerretSummary, KnownHarnessKey } from '../../../../contract/index.ts';

/** A ferret on one of the two harnesses a conversation converts between (the move page only offers those). */
export const summaryOf = (
  over: Partial<Omit<FerretSummary, 'id' | 'harness'>> & { id?: string; harness?: KnownHarnessKey } = {},
): FerretSummary & { readonly harness: KnownHarnessKey } =>
  ({
    name: 'Hadi',
    role: 'lead',
    harness: 'claude-code',
    runner: 'tmux',
    runtime: 'claude-default',
    model: 'claude-opus-5',
    folder: '/work/x',
    state: 'idle',
    createdAt: '2026-11-01T00:00:00.000Z',
    stateAt: '2026-11-01T00:00:00.000Z',
    ...over,
    id: (over.id ?? 'f-1') as FerretId,
  }) as FerretSummary & { readonly harness: KnownHarnessKey };
