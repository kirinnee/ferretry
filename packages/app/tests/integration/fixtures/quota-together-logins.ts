/**
 * THE LOGINS OF "WHAT IS LEFT, ALL TOGETHER" in every state a picture or a check needs, for the fake machine of `mobile-scene.tsx`
 * (`?logins=<state>`). Every name and number is invented. Times are relative to the real clock the page reads.
 *
 *   busy      12 logins of 3 kinds: Claude (5), ChatGPT (4, two of them one shared sign-in), GLM (3)
 *   one       a lone Claude sign-in
 *   full      every week full      empty   every week used up      signedout   one of two is signed out
 *   none      signed in, nothing measured      old   one week read long ago
 */
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const QUOTA_STATES = ['twolong', 'noneout', 'host64', 'busy', 'one', 'full', 'empty', 'signedout', 'none', 'old', 'long', 'hold', 'fail'] as const;

interface Window {
  readonly used?: number;
  readonly resetInDays?: number;
  readonly resetInMinutes?: number;
}

const status = (word: 'ready' | 'needs_sign_in') => ({
  word,
  label: word === 'ready' ? 'Ready' : 'Needs sign-in',
  reason: word === 'ready' ? 'access_current' : 'not_signed_in',
  explanation: word === 'ready' ? 'The access token is current.' : 'Nobody has signed in yet.',
  lastCheckInconclusive: false,
});

const actions = {
  signIn: { available: false, reason: 'already signed in' },
  checkNow: { available: true },
  signOut: { available: true, sentence: 'Sign out of this login?', runtimesAffected: 0, signsOutTerminal: false },
};

interface Spec {
  readonly id: string;
  readonly label: string;
  readonly kind: 'claude' | 'codex' | 'glm';
  readonly store?: 'host' | 'ferretry' | 'environment';
  readonly week?: Window;
  readonly five?: Window;
  readonly signedOut?: true;
  readonly off?: true;
  readonly paused?: true;
  readonly at?: number;
}

const login = (spec: Spec, now: number) => {
  const reset = (w: Window | undefined): string | undefined =>
    w === undefined || (w.resetInDays === undefined && w.resetInMinutes === undefined)
      ? undefined
      : new Date(now + (w.resetInDays ?? 0) * DAY + (w.resetInMinutes ?? 0) * MIN).toISOString();
  const window = (w: Window | undefined) => ({
    ...(w?.used === undefined ? {} : { usedPercent: w.used }),
    ...(reset(w) === undefined ? {} : { resetsAt: reset(w) }),
  });
  const env = spec.kind === 'glm';
  const store = spec.store ?? (env ? 'environment' : 'ferretry');
  return {
    id: spec.id,
    harness: spec.kind === 'codex' ? 'codex' : 'claude-code',
    harnesses: [spec.kind === 'codex' ? 'codex' : 'claude-code'],
    store,
    label: spec.label,
    needsLabel: false,
    sharedWithTerminal: store === 'host',
    status: status(spec.signedOut === true ? 'needs_sign_in' : 'ready'),
    ...(spec.off === true ? { disabled: { source: 'login' } } : {}),
    ...(spec.paused === true
      ? {
          budget: {
            timeZone: 'UTC',
            timeZoneSet: false,
            level: 'over_hard',
            unpriced: 0,
            measured: true,
            daily: {
              hard: 5,
              spentUsd: 6,
              level: 'over_hard',
              startsAt: new Date(now - HOUR).toISOString(),
              resetsAt: new Date(now + HOUR).toISOString(),
            },
          },
        }
      : {}),
    usage: {
      fiveHour: window(spec.five),
      weekly: window(spec.week),
      ...(spec.at === undefined ? {} : { at: new Date(spec.at).toISOString() }),
    },
    usedBy: [],
    ...(env
      ? {
          environment: {
            preset: { id: 'glm-plan', label: 'GLM plan', docs: 'https://example.invalid/docs' },
            variables: [],
            quotaSource: 'zai-coding-plan',
            missingSecrets: [],
            test: { available: false, reason: 'no' },
          },
        }
      : {}),
    ...actions,
  };
};

const BUSY: readonly Spec[] = [
  {
    id: 'cl-ember',
    label: 'ember',
    kind: 'claude',
    week: { used: 62, resetInDays: 1, resetInMinutes: 30 },
    five: { used: 92, resetInMinutes: 100 },
  },
  {
    id: 'cl-fjord',
    label: 'fjord',
    kind: 'claude',
    week: { used: 35, resetInDays: 2 },
    five: { used: 10, resetInMinutes: 200 },
  },
  { id: 'cl-loft', label: 'loft', kind: 'claude', week: { used: 81, resetInDays: 1, resetInMinutes: 30 } },
  { id: 'cl-mesa', label: 'mesa', kind: 'claude', week: { used: 12, resetInDays: 4 }, paused: true },
  { id: 'cl-atlas', label: 'atlas', kind: 'claude', week: { used: 5, resetInDays: 3 }, signedOut: true },
  { id: 'cx-quill', label: 'quill', kind: 'codex', week: { used: 48, resetInDays: 2, resetInMinutes: 400 } },
  { id: 'cx-reed', label: 'reed', kind: 'codex', week: { used: 20, resetInDays: 5 } },
  { id: 'cx-host', label: 'terminal', kind: 'codex', store: 'host', week: { used: 70, resetInDays: 3 } },
  { id: 'cx-host2', label: 'terminal copy', kind: 'codex', store: 'host', week: { used: 70, resetInDays: 3 } },
  { id: 'gl-one', label: 'GLM one', kind: 'glm', week: { used: 30, resetInDays: 6 } },
  { id: 'gl-two', label: 'GLM two', kind: 'glm', week: { used: 55, resetInDays: 8 } },
  { id: 'gl-three', label: 'GLM three', kind: 'glm', week: { used: 90, resetInDays: 2 }, off: true },
];

const specsFor = (state: string, now: number): readonly Spec[] => {
  switch (state) {
    case 'one':
      return [{ id: 'cl-solo', label: 'solo', kind: 'claude', week: { used: 52, resetInDays: 2, resetInMinutes: 15 } }];
    case 'full':
      return BUSY.filter(s => s.signedOut !== true).map(s => ({
        ...s,
        week: { used: 0, resetInDays: s.week?.resetInDays ?? 3 },
        five: { used: 0, resetInMinutes: 200 },
      }));
    case 'empty':
      return BUSY.filter(s => s.signedOut !== true).map(s => ({
        ...s,
        week: { used: 100, resetInDays: s.week?.resetInDays ?? 3 },
        five: { used: 100, resetInMinutes: 200 },
      }));
    case 'signedout':
      return [
        { id: 'cl-ember', label: 'ember', kind: 'claude', week: { used: 40, resetInDays: 2 } },
        { id: 'cl-atlas', label: 'atlas', kind: 'claude', signedOut: true },
      ];
    case 'twolong':
      return [
        { id: 'cl-a', label: 'a very long name a person gave the first login', kind: 'claude', week: { used: 64, resetInDays: 2 } },
        { id: 'cl-b', label: 'another long name for the second login', kind: 'claude', week: { used: 64, resetInDays: 2 } },
      ];
    case 'noneout':
      return [
        { id: 'cl-ember', label: 'ember', kind: 'claude', store: 'host' },
        { id: 'cl-atlas', label: 'atlas', kind: 'claude', signedOut: true },
      ];
    case 'host64':
      return [
        { id: 'cl-ember', label: 'ember', kind: 'claude', store: 'host', week: { used: 64, resetInDays: 3 } },
        { id: 'cx-quill', label: 'quill', kind: 'codex', store: 'host' },
      ];
    case 'none':
      return [
        { id: 'cl-ember', label: 'ember', kind: 'claude', store: 'host' },
        { id: 'cx-quill', label: 'quill', kind: 'codex', store: 'host' },
      ];
    case 'old':
      return [
        { id: 'cl-ember', label: 'ember', kind: 'claude', week: { used: 40, resetInDays: 2 } },
        { id: 'cl-fjord', label: 'fjord', kind: 'claude', week: { used: 10 }, at: now - 9 * DAY },
      ];
    case 'long':
      return [
        ...BUSY,
        {
          id: 'cx-long',
          label: 'a very long name a person gave this login so that nothing fits on one line at all',
          kind: 'codex',
          week: { used: 40, resetInDays: 2 },
        },
      ];
    default:
      return BUSY;
  }
};

/** The `GET /v1/logins` answer of a state (`hold` and `fail` are the scene's, not an answer). */
export const quotaLogins = (state: string, now: number) => ({
  format: 1,
  machine: 'workshop-host',
  logins: specsFor(state, now).map(spec => login(spec, now)),
});
