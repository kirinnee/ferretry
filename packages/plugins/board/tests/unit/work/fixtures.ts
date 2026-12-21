import type { Clarity, TransitionContext, TriageRecord } from '../../../contract/index.ts';

const YES = {
  doneCheckable: true,
  placeKnown: true,
  approachKnown: true,
  inputsReachable: true,
  noBlockingUnknowns: true,
  easyToUndo: true,
} as const;

export const clarity = (overrides: Partial<Clarity['answers']> = {}, goalUnclear = false): Clarity => ({
  answers: { ...YES, ...overrides },
  goalUnclear,
});

export const triage = (overrides: Partial<TriageRecord> = {}): TriageRecord => ({
  kind: 'make',
  size: 'small',
  clarity: clarity(),
  assumptions: [],
  discovery: null,
  risk: { level: 'low', tags: [] },
  emergency: false,
  ...overrides,
});

export const ctx = (overrides: Partial<TransitionContext> = {}): TransitionContext => ({
  kind: 'make',
  needsDiscovery: false,
  discoveryCleared: true,
  splits: false,
  hasProvenCheck: false,
  resumeTo: null,
  quick: false,
  ...overrides,
});
