import { describe, it } from 'bun:test';
import should from 'should';
import { z } from 'zod';
import { AskFullSchema } from '@ferretry/core-asks/contract/v2';
import { AUDIT_KIND_NAMES } from '@ferretry/core-gate/contract';
import {
  INPUT_ACTOR_OBSERVER_BY,
  INPUT_AUDIT_EVENTS,
  INPUT_JOURNAL_EVENT_TYPES,
  INPUT_PROMPT_MARKER,
  inputContextLines,
  INPUT_SINGLE_FIELD_ID,
  type InputActor,
  InputActorSchema,
  InputAgentViewSchema,
  InputAuditDetailSchema,
  InputCancelBodySchema,
  InputDeliverBodySchema,
  InputDeliverResultSchema,
  InputEventSchema,
  InputOutcomeSchema,
  InputRequestListSchema,
  InputRequestSchema,
  inputRaiseFields,
  inputValueProblem,
  LOGIN_OBSERVER_BYS,
  type LoginObserverBy,
  observerByOf,
  ownerTapped,
  padInputValue,
  savedRolesOf,
  unpadInputValue,
  worstRisk,
} from '../../../daemon/lib/inputs/wire.ts';
import {
  INPUT_DEFAULT_EXPIRY_SECONDS,
  INPUT_MAX_EXPIRY_SECONDS,
  INPUT_MAX_FIELDS,
  INPUT_PAD_BUCKET_BYTES,
  INPUT_VALUE_MAX_BYTES,
  InputRaiseSchema,
  InputTargetFactsSchema,
  strongestSensitivity,
} from '../../../contract/index.ts';

const ID = 'b'.repeat(32);
const DIGEST = 'c'.repeat(64);
const AT = '2026-10-30T09:00:00.000Z';
const DELIVERY = '7b0a5f1c-3a49-4a7e-9d69-2f2a7f6c2e11';

const TERMINAL_FACTS = {
  kind: 'terminal',
  paneProof: { paneId: '%12', pid: 4121, sessionCreated: 1_761_800_000 },
  foreground: { pid: 4121, pgid: 4121, comm: 'sudo', argv: 'sudo nixos-rebuild switch' },
  echo: 'off',
  cursorRow: 14,
  promptLine: '[sudo] password for kirin:',
  promptLineDigest: DIGEST,
  program: 'sudo',
  recognisedConsumer: true,
} as const;

const BROWSER_FACTS = {
  kind: 'page',
  pageId: 'page-1',
  origin: 'https://github.com',
  secure: true,
  navigationId: 'nav-9',
  fields: [
    {
      fieldId: 'email',
      frameOrigin: 'https://github.com',
      frameId: 'frame-main',
      backendNodeId: 76,
      field: { tag: 'input', type: 'email', autocomplete: 'username', name: 'login' },
      box: { x: 10, y: 0, w: 300, h: 40 },
      visible: true,
    },
    {
      fieldId: 'password',
      frameOrigin: 'https://github.com',
      frameId: 'frame-main',
      backendNodeId: 77,
      field: { tag: 'input', type: 'password', autocomplete: 'current-password', name: 'password' },
      box: { x: 10, y: 20, w: 300, h: 40 },
      visible: true,
    },
  ],
} as const;

const REQUEST = {
  id: ID,
  sessionId: 'mvv6b4qw-49d0158d',
  agendaItemId: 'A7',
  target: { kind: 'terminal', key: 'dev' },
  prompt: 'sudo for the rebuild',
  sensitivity: 'secret',
  fields: [{ id: 'value', label: 'Password', sensitivity: 'secret' }],
  submit: 'owner-default',
  raisedAt: AT,
  expiresAt: '2026-10-30T09:10:00.000Z',
  observed: TERMINAL_FACTS,
  observedDigest: DIGEST,
  state: 'pending',
} as const;

const EVENT = {
  type: INPUT_JOURNAL_EVENT_TYPES.delivered,
  requestId: ID,
  agendaItemId: 'A7',
  sessionId: 's1',
  target: { kind: 'terminal', key: 'dev' },
  sensitivity: 'secret',
  state: 'delivered',
  submitted: true,
  source: 'typed',
  at: AT,
} as const;

describe('raising an input request', () => {
  it('should take only what the agent says, with the owner offered Enter by default', () => {
    // Arrange / Act
    const parsed = InputRaiseSchema.parse({
      target: { kind: 'terminal', key: '%terminal:dev' },
      prompt: 'sudo for the rebuild',
      sensitivity: 'secret',
    });

    // Assert
    should(parsed.target).deepEqual({ kind: 'terminal', key: 'dev' });
    should(parsed.submit).equal('offer-owner');
  });

  it('should take a hint naming an account or a sign-in, and nothing else', () => {
    // Arrange
    const raise = { target: { kind: 'terminal', key: 'dev' }, prompt: 'p', sensitivity: 'secret' };

    // Act / Assert — the hint is Accounts' id, carried opaque and bounded by the Vault (Accounts parses it, and it is
    // only ever a hint): an account handle and a sign-in id both ride; an empty or unbounded one does not.
    should(InputRaiseSchema.safeParse({ ...raise, secretHint: 'SUDO_KIRIN_BOX' }).success).be.true();
    should(InputRaiseSchema.safeParse({ ...raise, secretHint: 'si_0123456789abcdef' }).success).be.true();
    for (const hint of ['', 'x'.repeat(129)])
      should(InputRaiseSchema.safeParse({ ...raise, secretHint: hint }).success).be.false();
  });

  it('should take the 2FA key a code is from, by its id only', () => {
    const raise = { target: { kind: 'page', key: 'app' }, prompt: 'p', sensitivity: 'private' };
    // The key's id is Accounts', carried opaque and bounded (Accounts parses it).
    should(InputRaiseSchema.safeParse({ ...raise, factor: 'tf_000000000001' }).success).be.true();
    for (const factor of ['', 'x'.repeat(129)])
      should(InputRaiseSchema.safeParse({ ...raise, factor }).success).be.false();
  });

  it('I15 should refuse anything the agent could use to claim what the daemon observes', () => {
    for (const extra of [{ observed: TERMINAL_FACTS }, { echo: 'off' }, { origin: 'https://github.com' }]) {
      should(
        InputRaiseSchema.safeParse({
          target: { kind: 'terminal', key: 'dev' },
          prompt: 'p',
          sensitivity: 'secret',
          ...extra,
        }).success,
      ).be.false();
    }
  });

  it('should bound the prompt, the lifetime and the browser selector', () => {
    const base = { target: { kind: 'terminal', key: 'dev' }, prompt: 'p', sensitivity: 'plain' } as const;

    should(InputRaiseSchema.safeParse({ ...base, prompt: 'x'.repeat(281) }).success).be.false();
    should(InputRaiseSchema.safeParse({ ...base, expiresInSeconds: INPUT_MAX_EXPIRY_SECONDS + 1 }).success).be.false();
    should(InputRaiseSchema.safeParse({ ...base, expiresInSeconds: INPUT_MAX_EXPIRY_SECONDS }).success).be.true();
    should(
      InputRaiseSchema.safeParse({
        target: { kind: 'page', key: 'app' },
        prompt: 'p',
        fields: [{ id: 'email', sensitivity: 'plain', element: { kind: 'selector', selector: 'x'.repeat(513) } }],
      }).success,
    ).be.false();
    should(INPUT_DEFAULT_EXPIRY_SECONDS).be.below(INPUT_MAX_EXPIRY_SECONDS);
  });
});

describe('a card of several fields', () => {
  const base = { target: { kind: 'page', key: 'app' }, prompt: 'Google login' } as const;
  const email = {
    id: 'email',
    label: 'Email',
    sensitivity: 'plain',
    element: { kind: 'selector', selector: '#e' },
  } as const;
  const password = { id: 'password', sensitivity: 'secret', element: { kind: 'ref', ref: 'e12' } } as const;

  it('should name one sensitivity for one value, or fields for several, never both or neither', () => {
    should(InputRaiseSchema.safeParse({ ...base, fields: [email, password] }).success).be.true();
    should(InputRaiseSchema.safeParse({ ...base, sensitivity: 'secret', fields: [email] }).success).be.false();
    should(InputRaiseSchema.safeParse(base).success).be.false();
  });

  it('should refuse two fields with one id, more fields than a card holds, and an id that is not a short word', () => {
    should(InputRaiseSchema.safeParse({ ...base, fields: [email, email] }).success).be.false();
    should(
      InputRaiseSchema.safeParse({
        ...base,
        fields: Array.from({ length: INPUT_MAX_FIELDS + 1 }, (_, index) => ({ ...email, id: `f${index}` })),
      }).success,
    ).be.false();
    for (const id of ['Email', '1st', 'e mail', 'x'.repeat(33)])
      should(InputRaiseSchema.safeParse({ ...base, fields: [{ ...email, id }] }).success).be.false();
  });

  // Contract gap: the frozen `InputFieldRaiseSchema` label is trimmed and bounded but no longer refuses a control
  // character or line break as today's did. Flips to a pass when the contract restores today's label regex.
  it.failing("should refuse a field label that is not one line (today's label rule)", () => {
    const base = { target: { kind: 'page', key: 'app' }, prompt: 'Sign in' };
    const email = { id: 'email', sensitivity: 'plain' };
    should(InputRaiseSchema.safeParse({ ...base, fields: [{ ...email, label: 'a\nb' }] }).success).be.false();
  });

  it('should read a one-value raise as one field called value', () => {
    should(inputRaiseFields({ sensitivity: 'private' })).deepEqual([
      { id: INPUT_SINGLE_FIELD_ID, sensitivity: 'private' },
    ]);
    should(inputRaiseFields({ fields: [email] })).deepEqual([email]);
  });

  it('should record the most careful sensitivity and draw the worst risk', () => {
    should(strongestSensitivity([email, password])).equal('secret');
    should(strongestSensitivity([{ sensitivity: 'plain' }, { sensitivity: 'private' }])).equal('private');
    const red = { level: 'red', reason: 'r' } as const;
    const amber = { level: 'amber', reason: 'a' } as const;
    should(worstRisk([amber, undefined, red])).equal(red);
    should(worstRisk([undefined])).be.undefined();
  });

  it('should keep a confirmed username only with the owner’s new-or-update choice (secrev-1331 M2)', () => {
    const head = { deliveryId: DELIVERY, observedDigest: DIGEST, submit: true, padded: padInputValue('a-password-1') };
    const save = { entry: 'GOOGLE_ERNEST', label: 'Google · ernest@atomi.tech' };

    should(
      InputDeliverBodySchema.safeParse({ ...head, save: { ...save, username: 'ernest@atomi.tech' } }).success,
    ).be.false();
    for (const mode of ['new', 'update'])
      should(
        InputDeliverBodySchema.safeParse({ ...head, save: { ...save, mode, username: 'e@x.com' } }).success,
      ).be.true();
    should(InputDeliverBodySchema.safeParse({ ...head, save: { ...save, mode: 'replace' } }).success).be.false();
  });

  it('I16 should deliver each typed field padded on its own, a saved login for the rest, and never a bare padded beside them', () => {
    const typed = { field: 'email', padded: padInputValue('me@example.com') };
    const head = { deliveryId: DELIVERY, observedDigest: DIGEST, submit: true };

    should(InputDeliverBodySchema.safeParse({ ...head, fields: [typed] }).success).be.true();
    should(InputDeliverBodySchema.safeParse({ ...head, fields: [typed], entry: 'GOOGLE_COM' }).success).be.true();
    should(InputDeliverBodySchema.safeParse({ ...head, fields: [typed], padded: typed.padded }).success).be.false();
    should(InputDeliverBodySchema.safeParse({ ...head, fields: [typed, typed] }).success).be.false();
    should(InputDeliverBodySchema.safeParse({ ...head, fields: [{ ...typed, value: 'x' }] }).success).be.false();
    should(
      InputDeliverBodySchema.safeParse({ ...head, fields: [typed], save: { entry: 'GOOGLE_COM', label: 'Google' } })
        .success,
    ).be.true();
    should(
      InputDeliverBodySchema.safeParse({
        ...head,
        fields: [typed],
        entry: 'GOOGLE_COM',
        save: { entry: 'GOOGLE_COM', label: 'Google' },
      }).success,
    ).be.false();
  });

  it('I26 should keep a login card as ONE saved login: the plain field as the username, the secret as the password', () => {
    should([...(savedRolesOf([email, password]) ?? [])]).deepEqual([
      ['email', 'username'],
      ['password', 'password'],
    ]);
    should([...(savedRolesOf([email, password, { id: 'code', sensitivity: 'private' }]) ?? [])]).deepEqual([
      ['email', 'username'],
      ['password', 'password'],
    ]);
    should(savedRolesOf([{ id: 'code', sensitivity: 'private' }])).be.undefined();
    should(savedRolesOf([email, { ...email, id: 'user' }])).be.undefined();
    should(savedRolesOf([password, { ...password, id: 'again' }])).be.undefined();
  });

  it('should carry per-field facts for a page, each naming its own frame and element', () => {
    should(InputTargetFactsSchema.safeParse({ ...BROWSER_FACTS, fields: [] }).success).be.false();
    should(
      InputTargetFactsSchema.safeParse({ ...BROWSER_FACTS, challenge: { provider: 'recaptcha' } }).success,
    ).be.true();
    should(InputRequestSchema.safeParse({ ...REQUEST, fields: [] }).success).be.false();
    should(InputRequestSchema.safeParse({ ...REQUEST, step: 1 }).success).be.false();
    should(InputRequestSchema.safeParse({ ...REQUEST, chain: 'A6', step: 2 }).success).be.true();
  });
});

describe('an input request', () => {
  it('should read back what the daemon wrote, with terminal facts', () => {
    should(InputRequestSchema.safeParse(REQUEST).success).be.true();
  });

  it('should read a request still being re-observed after a restart, with no facts', () => {
    const { observed: _observed, observedDigest: _digest, ...reobserving } = REQUEST;

    should(InputRequestSchema.safeParse(reobserving).success).be.true();
  });

  it('should carry browser facts only as the browser itself reported them', () => {
    should(InputTargetFactsSchema.safeParse(BROWSER_FACTS).success).be.true();
    should(InputTargetFactsSchema.safeParse({ ...BROWSER_FACTS, extra: 1 }).success).be.false();
    // The remote worker a page runs on is a fact the daemon states: one short line, or none at all.
    should(InputTargetFactsSchema.safeParse({ ...BROWSER_FACTS, worker: 'build-box' }).success).be.true();
    should(InputTargetFactsSchema.safeParse({ ...BROWSER_FACTS, worker: '' }).success).be.false();
    should(InputTargetFactsSchema.safeParse({ ...BROWSER_FACTS, worker: 'w'.repeat(65) }).success).be.false();
  });

  it('should carry the secret store as a name and whether it holds a value, never a value', () => {
    const facts = { kind: 'secret', name: 'VERCEL_TOKEN', exists: false };

    should(InputTargetFactsSchema.safeParse(facts).success).be.true();
    should(InputTargetFactsSchema.safeParse({ ...facts, value: 'vcp_1' }).success).be.false();
    should(InputTargetFactsSchema.safeParse({ ...facts, name: 'vercel token' }).success).be.false();
    should(
      InputRaiseSchema.safeParse({
        target: { kind: 'secret', key: 'VERCEL_TOKEN' },
        prompt: 'the token',
        sensitivity: 'secret',
        source: { kind: 'sealed', name: 'vercel' },
      }).success,
    ).be.true();
    should(
      InputRaiseSchema.safeParse({ target: { kind: 'secret', key: 'lower' }, prompt: 'p', sensitivity: 'secret' })
        .success,
    ).be.false();
    should(
      InputAuditDetailSchema.safeParse({ targetKind: 'secret', sensitivity: 'secret', copy: 'vercel' }).success,
    ).be.true();
  });

  it('should refuse an unknown state, a short id and a request with a field of its own making', () => {
    should(InputRequestSchema.safeParse({ ...REQUEST, state: 'typing' }).success).be.false();
    should(InputRequestSchema.safeParse({ ...REQUEST, id: 'abc' }).success).be.false();
    should(InputRequestSchema.safeParse({ ...REQUEST, note: 'hi' }).success).be.false();
  });

  it('should name the saved login of an outcome by its handle only', () => {
    const outcome = { at: AT, by: { kind: 'host' }, submitted: true, source: 'saved', entry: 'SUDO_KIRIN_BOX' };

    should(InputOutcomeSchema.safeParse(outcome).success).be.true();
    should(InputOutcomeSchema.safeParse({ ...outcome, entry: 'hunter2 with spaces' }).success).be.false();
    should(InputOutcomeSchema.safeParse({ ...outcome, secretName: 'SUDO_KIRIN_BOX' }).success).be.false();
  });

  it('I17 should tell the agent where it stands without a value, a length or a saved secret name', () => {
    const view = { id: 'A7', state: 'delivered', submitted: true, source: 'saved', screen: 'building…' };

    should(InputAgentViewSchema.safeParse(view).success).be.true();
    should(InputAgentViewSchema.safeParse({ ...view, secretName: 'SUDO_KIRIN_BOX' }).success).be.false();
    should(InputAgentViewSchema.safeParse({ ...view, entry: 'SUDO_KIRIN_BOX' }).success).be.false();
    should(InputAgentViewSchema.safeParse({ ...view, saved: { offers: [] } }).success).be.false();
    should(InputAgentViewSchema.safeParse({ ...view, length: 8 }).success).be.false();
  });
});

describe('the events and the audit detail', () => {
  it('should publish one journal event per move, by the closed list of types', () => {
    should(InputEventSchema.safeParse(EVENT).success).be.true();
    should(InputEventSchema.safeParse({ ...EVENT, type: 'surface.input_typed' }).success).be.false();
    should(
      InputEventSchema.safeParse({ ...EVENT, type: 'surface.input_delivering', deliveryId: DELIVERY }).success,
    ).be.true();
    should(InputEventSchema.safeParse({ ...EVENT, deliveryId: 'not a delivery id' }).success).be.false();
    should(Object.values(INPUT_JOURNAL_EVENT_TYPES)).deepEqual([
      'surface.input_requested',
      'surface.input_delivering',
      'surface.input_delivered',
      'surface.input_refused',
      'surface.input_expired',
      'surface.input_cancelled',
    ]);
  });

  it('I18 should carry names and flags in an audit detail, nothing else', () => {
    const detail = {
      targetKind: 'terminal',
      consumer: 'sudo',
      sensitivity: 'secret',
      recognised: true,
      submitted: true,
    };

    should(InputAuditDetailSchema.safeParse(detail).success).be.true();
    should(InputAuditDetailSchema.safeParse({ ...detail, prompt: '[sudo] password for kirin:' }).success).be.false();
  });

  it('should record a fill under a task plan by its plan, line and sign-in, and a miss by its closed reason', () => {
    const filled = {
      targetKind: 'page',
      sensitivity: 'secret',
      plan: ID,
      line: 1,
      signIn: 'si_0123456789abcdef',
      entry: 'GITHUB_KIRINNEE',
      submitted: true,
    };
    const missed = {
      targetKind: 'page',
      sensitivity: 'secret',
      plan: ID,
      line: 1,
      preapproval: 'did-not-apply',
      because: 'frame',
    };

    should(InputAuditDetailSchema.safeParse(filled).success).be.true();
    should(InputAuditDetailSchema.safeParse(missed).success).be.true();
    should(InputAuditDetailSchema.safeParse({ ...missed, because: 'the page looked odd' }).success).be.false();
    should(InputAuditDetailSchema.safeParse({ ...filled, line: 10 }).success).be.false();
    should(InputAuditDetailSchema.safeParse({ ...filled, signIn: 'GITHUB_KIRINNEE' }).success).be.false();
  });
});

describe('a card a task plan filled, or tried to', () => {
  const outcome = { at: AT, by: { kind: 'plan', planId: ID, line: 2 }, submitted: true, source: 'saved' };

  it('should name the plan line a fill was made under as its actor', () => {
    should(InputOutcomeSchema.safeParse(outcome).success).be.true();
    should(InputOutcomeSchema.safeParse({ ...outcome, by: { kind: 'plan', planId: ID } }).success).be.false();
    should(InputOutcomeSchema.safeParse({ ...outcome, by: { kind: 'plan', planId: ID, line: 10 } }).success).be.false();
    should(
      InputOutcomeSchema.safeParse({ ...outcome, by: { kind: 'plan', planId: 'short', line: 2 } }).success,
    ).be.false();
  });

  it('should carry the owner a line that did not apply and its closed reason, and a fill with no reason', () => {
    const missed = { by: 'plan', plan: ID, line: 1, outcome: 'did-not-apply', reason: 'form-changed' };

    should(InputRequestSchema.safeParse({ ...REQUEST, preapproval: missed }).success).be.true();
    should(
      InputRequestSchema.safeParse({ ...REQUEST, preapproval: { by: 'plan', plan: ID, line: 1, outcome: 'filled' } })
        .success,
    ).be.true();
    should(
      InputRequestSchema.safeParse({ ...REQUEST, preapproval: { ...missed, outcome: 'filled' } }).success,
    ).be.false();
    should(InputRequestSchema.safeParse({ ...REQUEST, preapproval: { ...missed, reason: 'nope' } }).success).be.false();
    should(InputRequestSchema.safeParse({ ...REQUEST, preapproval: { ...missed, by: 'rule' } }).success).be.false();
  });

  it('should never tell the ferret about a preapproval', () => {
    should(Object.keys(InputAgentViewSchema.shape)).not.containEql('preapproval');
  });
});

describe('a card a standing sign-in rule filled, or tried to', () => {
  const RULE = `sr_${'1'.repeat(24)}`;
  const outcome = { at: AT, by: { kind: 'sign-in-rule', rule: RULE, revision: 2 }, submitted: true, source: 'saved' };

  it('should name the rule and its revision a fill was made under as its actor, apart from a paste rule', () => {
    should(InputOutcomeSchema.safeParse(outcome).success).be.true();
    should(InputOutcomeSchema.safeParse({ ...outcome, by: { kind: 'sign-in-rule', rule: RULE } }).success).be.false();
    should(
      InputOutcomeSchema.safeParse({ ...outcome, by: { kind: 'sign-in-rule', rule: RULE, revision: 0 } }).success,
    ).be.false();
    // A paste rule's 32-hex id is not a sign-in rule's, and the reverse.
    should(
      InputOutcomeSchema.safeParse({ ...outcome, by: { kind: 'sign-in-rule', rule: ID, revision: 1 } }).success,
    ).be.false();
    should(InputOutcomeSchema.safeParse({ ...outcome, by: { kind: 'rule', ruleId: RULE } }).success).be.false();
    should(InputOutcomeSchema.safeParse({ ...outcome, by: { kind: 'standing', rule: RULE } }).success).be.false();
  });

  // Invariant 14 (R3c §14): the actor → observer mapping is exhaustive, and a rule fill never reads as the owner's tap.
  it('should map every actor to who the login observer says filled it, with no default', () => {
    // Act
    const by = [
      observerByOf({ kind: 'host' }),
      observerByOf({ kind: 'device', deviceId: 'phone' }),
      observerByOf({ kind: 'rule', ruleId: ID }),
      observerByOf({ kind: 'plan', planId: ID, line: 0 }),
      observerByOf({ kind: 'sign-in-rule', rule: RULE, revision: 1 }),
    ];

    // Assert
    should(by).deepEqual(['host', 'device', 'rule', 'plan', 'rule']);
    should(Object.keys(INPUT_ACTOR_OBSERVER_BY).sort()).deepEqual(
      InputActorSchema.options.map(option => option.shape.kind.value).sort(),
    );
    should(LOGIN_OBSERVER_BYS.filter(ownerTapped)).deepEqual(['device']);
  });

  it('should refuse to compile a mapping that leaves an actor kind out (type test)', () => {
    // Arrange — the mapping is keyed by every actor kind: a new kind that is not mapped is a compile error
    type ObserverMap = { readonly [Kind in InputActor['kind']]: LoginObserverBy };
    type WithANewKind = { readonly [Kind in InputActor['kind'] | 'new-kind']: LoginObserverBy };

    // Act / Assert
    const mapped: ObserverMap = INPUT_ACTOR_OBSERVER_BY;
    // @ts-expect-error — an actor kind added without a mapping fails here, instead of falling through to an owner's tap
    const unmapped: WithANewKind = INPUT_ACTOR_OBSERVER_BY;
    // @ts-expect-error — and a mapping missing the sign-in rule does not satisfy the actor kinds
    const missing: ObserverMap = { host: 'host', device: 'device', rule: 'rule', plan: 'plan' };
    should(mapped['sign-in-rule']).equal('rule');
    should(unmapped).equal(INPUT_ACTOR_OBSERVER_BY);
    should(missing.host).equal('host');
  });

  it('should carry the owner a rule that did not apply by its rule and revision, and refuse a source it does not know', () => {
    const missed = { by: 'rule', rule: RULE, revision: 2, outcome: 'did-not-apply', reason: 'scripted-origin' };

    should(InputRequestSchema.safeParse({ ...REQUEST, preapproval: missed }).success).be.true();
    should(
      InputRequestSchema.safeParse({
        ...REQUEST,
        preapproval: { by: 'rule', rule: RULE, revision: 2, outcome: 'filled' },
      }).success,
    ).be.true();
    should(
      InputRequestSchema.safeParse({ ...REQUEST, preapproval: { ...missed, outcome: 'filled' } }).success,
    ).be.false();
    should(InputRequestSchema.safeParse({ ...REQUEST, preapproval: { ...missed, line: 1 } }).success).be.false();
    should(
      InputRequestSchema.safeParse({ ...REQUEST, preapproval: { ...missed, revision: undefined } }).success,
    ).be.false();
    should(InputRequestSchema.safeParse({ ...REQUEST, preapproval: { ...missed, by: 'standing' } }).success).be.false();
    should(InputRequestSchema.safeParse({ ...REQUEST, preapproval: { ...missed, by: undefined } }).success).be.false();
  });

  it('should audit a rule fill by rule and revision beside the sign-in, never a value', () => {
    const filled = {
      targetKind: 'page',
      sensitivity: 'secret',
      by: 'rule',
      signInRule: RULE,
      revision: 2,
      signIn: 'si_0123456789abcdef',
      entry: 'GITHUB_KIRINNEE',
      factor: 'tf_0123456789ab',
      submitted: true,
    };

    should(InputAuditDetailSchema.safeParse(filled).success).be.true();
    should(InputAuditDetailSchema.safeParse({ ...filled, by: undefined }).success).be.false();
    should(InputAuditDetailSchema.safeParse({ ...filled, revision: undefined }).success).be.false();
    should(InputAuditDetailSchema.safeParse({ ...filled, signInRule: undefined }).success).be.false();
    should(InputAuditDetailSchema.safeParse({ ...filled, by: 'plan' }).success).be.false();
    should(InputAuditDetailSchema.safeParse({ ...filled, signInRule: ID }).success).be.false();
    should(InputAuditDetailSchema.safeParse({ ...filled, password: 'hunter2' }).success).be.false();
  });
});

describe('delivering', () => {
  const body = { deliveryId: DELIVERY, observedDigest: DIGEST, padded: padInputValue('hunter2-UNIQUE'), submit: true };

  it('I10 should carry the padded value or a saved login handle, exactly one', () => {
    should(InputDeliverBodySchema.safeParse(body).success).be.true();
    should(
      InputDeliverBodySchema.safeParse({
        deliveryId: DELIVERY,
        observedDigest: DIGEST,
        entry: 'SUDO_X',
        submit: false,
      }).success,
    ).be.true();
    should(InputDeliverBodySchema.safeParse({ ...body, entry: 'SUDO_X' }).success).be.false();
    should(
      InputDeliverBodySchema.safeParse({ deliveryId: DELIVERY, observedDigest: DIGEST, submit: true }).success,
    ).be.false();
  });

  it('should allow saving only a typed value', () => {
    should(
      InputDeliverBodySchema.safeParse({ ...body, save: { entry: 'SUDO_KIRIN_BOX', label: 'sudo on kirin-box' } })
        .success,
    ).be.true();
    should(InputDeliverBodySchema.safeParse({ ...body, save: { entry: 'sudo', label: 'x' } }).success).be.false();
    should(InputDeliverBodySchema.safeParse({ ...body, save: { entry: 'SUDO', label: 'a\nb' } }).success).be.false();
    should(
      InputDeliverBodySchema.safeParse({
        deliveryId: DELIVERY,
        observedDigest: DIGEST,
        entry: 'SUDO_X',
        submit: true,
        save: { entry: 'SUDO_Y', label: 'y' },
      }).success,
    ).be.false();
  });

  it('should take a sign-in in a deliver only with the saved account it is one of', () => {
    // Arrange
    const tapped = { deliveryId: DELIVERY, observedDigest: DIGEST, entry: 'GITHUB_KIRINNEE', submit: true };
    const { entry: _entry, ...typed } = { ...tapped, padded: 'x' };

    // Act / Assert — that it is the account's own sign-in is the daemon's check (service.test.ts), before anything is typed
    should(InputDeliverBodySchema.safeParse({ ...tapped, signIn: 'si_0123456789abcdef' }).success).be.true();
    should(InputDeliverBodySchema.safeParse({ ...typed, signIn: 'si_0123456789abcdef' }).success).be.false();
    should(InputDeliverBodySchema.safeParse({ ...tapped, signIn: 'GITHUB_KIRINNEE' }).success).be.false();
  });

  it('should name a 2FA key only with the saved account it belongs to', () => {
    // Arrange
    const tapped = { deliveryId: DELIVERY, observedDigest: DIGEST, entry: 'GITHUB_KIRINNEE', submit: true };

    // Act / Assert
    should(InputDeliverBodySchema.safeParse({ ...tapped, factor: 'tf_000000000001' }).success).be.true();
    should(InputDeliverBodySchema.safeParse({ ...body, factor: 'tf_000000000001' }).success).be.false();
    should(InputDeliverBodySchema.safeParse({ ...tapped, factor: 'GITHUB_KIRINNEE' }).success).be.false();
  });

  it('should refuse a delivery id that is not a UUID and a body with a plain value field', () => {
    should(InputDeliverBodySchema.safeParse({ ...body, deliveryId: 'again' }).success).be.false();
    should(InputDeliverBodySchema.safeParse({ ...body, value: 'hunter2' }).success).be.false();
  });

  it('should answer with the outcome and no value, and take an empty cancel', () => {
    should(
      InputDeliverResultSchema.safeParse({ id: ID, deliveryId: DELIVERY, state: 'delivered', submitted: true }).success,
    ).be.true();
    should(InputCancelBodySchema.safeParse({}).success).be.true();
    should(InputCancelBodySchema.safeParse({ reason: 'x' }).success).be.false();
  });
});

describe('padding a value for the wire', () => {
  it('I7 should round every value up to a bucket and read it back', () => {
    for (const value of [
      'a',
      'hunter2-UNIQUE',
      'p'.repeat(250),
      'p'.repeat(251),
      'ü'.repeat(300),
      'p'.repeat(INPUT_VALUE_MAX_BYTES),
    ]) {
      const padded = padInputValue(value);

      should(new TextEncoder().encode(padded).length % INPUT_PAD_BUCKET_BYTES).equal(0);
      should(unpadInputValue(padded)).equal(value);
    }
  });

  it('I69 should make a short password and a long one the same size', () => {
    should(padInputValue('a').length).equal(padInputValue('p'.repeat(200)).length);
  });

  it('should keep a value with trailing spaces whole', () => {
    should(unpadInputValue(padInputValue('pass  '))).equal('pass  ');
  });

  it('should refuse a value over the limit', () => {
    should(() => padInputValue('p'.repeat(INPUT_VALUE_MAX_BYTES + 1))).throw(RangeError);
  });

  it('should read nothing from a string that is not exactly what padding writes', () => {
    const good = padInputValue('hunter2');

    should(unpadInputValue('')).be.undefined();
    should(unpadInputValue('hunter2')).be.undefined();
    should(unpadInputValue(good.slice(0, -1))).be.undefined();
    should(unpadInputValue(`${good.slice(0, -1)}x`)).be.undefined();
    should(unpadInputValue(good.replace('00007', '09999'))).be.undefined();
    should(unpadInputValue(good.replace('00007:', '0000x:'))).be.undefined();
    should(unpadInputValue('é'.repeat(256))).be.undefined();
    should(unpadInputValue(`${good}${' '.repeat(256)}`)).be.undefined();
  });
});

describe('what may be typed', () => {
  it('I20 should refuse a control character or a line break for a secret or a private value', () => {
    for (const sensitivity of ['secret', 'private'] as const) {
      should(inputValueProblem('pass\nword', sensitivity)).containEql('press keys');
      should(inputValueProblem('pass\u001b[A', sensitivity)).containEql('press keys');
      should(inputValueProblem('pass\tword', sensitivity)).containEql('press keys');
    }
  });

  it('should allow a Tab in a plain value and any printable text, including non-ASCII', () => {
    should(inputValueProblem('a\tb', 'plain')).be.undefined();
    should(inputValueProblem('pässwörd 密码 🔑', 'secret')).be.undefined();
  });

  it('should refuse an empty value, and one over the byte limit, for every sensitivity', () => {
    for (const sensitivity of ['secret', 'private', 'plain'] as const) {
      should(inputValueProblem('', sensitivity)).be.a.String();
      should(inputValueProblem('p'.repeat(INPUT_VALUE_MAX_BYTES + 1), sensitivity)).containEql('bytes');
    }
  });
});

/**
 * THE "SCHEMA HAS NO VALUE FIELD" TEST. It reads each schema's JSON shape, so a new field fails here
 * whoever adds it and however it is nested.
 */
describe('the schemas that must never hold a value', () => {
  const VALUE_LIKE =
    /^(value|values|password|passphrase|passwd|pin|otp|code|token|secret|secrets|text|typed|plaintext|keys|keystrokes|content|data|body|input|answer|response|raw|padded|length|size|bytes|digest)$/iu;

  type Node = Record<string, unknown>;

  const walk = (node: unknown, visit: (node: Node, path: string) => void, path = '$'): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const [index, child] of node.entries()) walk(child, visit, `${path}[${index}]`);
      return;
    }
    const record = node as Node;
    visit(record, path);
    for (const [key, child] of Object.entries(record)) walk(child, visit, `${path}.${key}`);
  };

  const shapeOf = (schema: z.ZodType): Node =>
    z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'draft-2020-12' }) as Node;

  const propertyNames = (schema: z.ZodType): string[] => {
    const names: string[] = [];
    walk(shapeOf(schema), node => {
      const properties = node.properties;
      if (properties !== null && typeof properties === 'object') names.push(...Object.keys(properties));
    });
    return names;
  };

  const unboundedStrings = (schema: z.ZodType): string[] => {
    const found: string[] = [];
    walk(shapeOf(schema), (node, path) => {
      const bounded =
        node.maxLength !== undefined ||
        node.enum !== undefined ||
        node.const !== undefined ||
        node.format !== undefined ||
        node.pattern !== undefined;
      if (
        node.type === 'string' &&
        !bounded &&
        !path.endsWith('.properties.key') &&
        !path.endsWith('.properties.surface')
      )
        found.push(path);
    });
    return found;
  };

  const WITHOUT_VALUE: ReadonlyArray<readonly [string, z.ZodType]> = [
    ['InputRequest', InputRequestSchema],
    ['InputTargetFacts', InputTargetFactsSchema],
    ['InputRaise', InputRaiseSchema],
    ['InputOutcome', InputOutcomeSchema],
    ['InputAgentView', InputAgentViewSchema],
    ['InputEvent', InputEventSchema],
    ['InputAuditDetail', InputAuditDetailSchema],
    ['InputDeliverResult', InputDeliverResultSchema],
    ['InputCancelBody', InputCancelBodySchema],
    ['Ask', AskFullSchema],
  ];

  for (const [name, schema] of WITHOUT_VALUE) {
    it(`should give ${name} no field named or shaped like a value`, () => {
      const offenders = propertyNames(schema).filter(property => VALUE_LIKE.test(property));
      // `Ask` carries the owner's free text. `InputRequest` carries one count a pasted capture's card may show: how many
      // characters the sealed copy holds (`source.length`), never a sample of it.
      const allowedElsewhere =
        name === 'Ask'
          ? new Set(['body', 'data', 'response', 'answer', 'input', 'text'])
          : name === 'InputRequest'
            ? new Set(['length'])
            : new Set<string>();

      should(offenders.filter(property => !allowedElsewhere.has(property))).deepEqual([]);
    });

    it(`should bound every string ${name} carries, so there is nowhere to put a blob`, () => {
      const unbounded = unboundedStrings(schema);

      should(unbounded.filter(path => name !== 'Ask' || path.includes('input'))).deepEqual([]);
    });
  }

  it('I4 should hold the value in exactly one place: the deliver body, padded', () => {
    should([...new Set(propertyNames(InputDeliverBodySchema).filter(property => VALUE_LIKE.test(property)))]).deepEqual(
      ['padded'],
    );
  });

  it('I1 should reject a value smuggled into any of them', () => {
    const smuggled = { ...REQUEST, value: 'hunter2-UNIQUE' };

    should(InputRequestSchema.safeParse(smuggled).success).be.false();
    should(InputEventSchema.safeParse({ ...EVENT, value: 'hunter2-UNIQUE' }).success).be.false();
    should(
      InputAuditDetailSchema.safeParse({ targetKind: 'terminal', sensitivity: 'secret', value: 'x' }).success,
    ).be.false();
    should(
      InputOutcomeSchema.safeParse({ at: AT, by: { kind: 'host' }, submitted: true, source: 'typed', value: 'x' })
        .success,
    ).be.false();
  });

  it('should audit only events the closed audit list knows', () => {
    for (const event of INPUT_AUDIT_EVENTS) should(AUDIT_KIND_NAMES).containEql(event);
  });

  it('should list requests and refuse a list that carries anything else', () => {
    should(InputRequestListSchema.parse({ requests: [] })).deepEqual({ requests: [] });
    should(InputRequestListSchema.safeParse({ requests: [], value: 'x' }).success).be.false();
  });
});

describe('a one-time code (`code`)', () => {
  it('should rank code above plain and below private and secret', () => {
    // Arrange
    const of = (...kinds: ('secret' | 'private' | 'code' | 'plain')[]) =>
      strongestSensitivity(kinds.map(sensitivity => ({ sensitivity })));

    // Act / Assert — the card, the journal and the audit record the strongest field.
    should(of('plain', 'code')).equal('code');
    should(of('code', 'private')).equal('private');
    should(of('code', 'secret')).equal('secret');
    should(of('code')).equal('code');
  });

  it('I40 should refuse a code that would press keys and never keep one as a saved login', () => {
    // Act / Assert
    should(inputValueProblem('123 456', 'code')).be.undefined();
    should(inputValueProblem('12\t34', 'code')).containEql('press keys');
    should(inputValueProblem('12\n34', 'code')).containEql('press keys');
    should(savedRolesOf([{ id: 'code', sensitivity: 'code' }])).be.undefined();
    should([
      ...(savedRolesOf([
        { id: 'email', sensitivity: 'plain' },
        { id: 'password', sensitivity: 'secret' },
        { id: 'code', sensitivity: 'code' },
      ])?.entries() ?? []),
    ]).eql([
      ['email', 'username'],
      ['password', 'password'],
    ]);
  });

  it('should rank a neutral flag above green and below amber', () => {
    // Arrange
    const green = { level: 'green', reason: 'A password field on a secure page.' } as const;
    const neutral = { level: 'neutral', reason: 'One-time code: the ferret can see it.' } as const;
    const amber = { level: 'amber', reason: 'Not https.' } as const;

    // Act / Assert
    should(worstRisk([green, neutral])).equal(neutral);
    should(worstRisk([neutral, amber])).equal(amber);
  });

  it('should take code from an agent and refuse a sensitivity it does not know, never reading it as plain', () => {
    // Act / Assert — the raise stays closed: an unknown word is a refusal the agent can correct.
    should(
      InputRaiseSchema.safeParse({
        target: { kind: 'terminal', key: 'dev' },
        prompt: 'the 2FA code',
        sensitivity: 'code',
      }).success,
    ).be.true();
    should(
      InputRaiseSchema.safeParse({ target: { kind: 'terminal', key: 'dev' }, prompt: 'x', sensitivity: 'otp' }).success,
    ).be.false();
  });

  it('I41 should read a sensitivity or risk level this build does not know as secret and amber, never plain', () => {
    // Arrange — a request from a NEWER daemon, with a kind and a level this client was built without.
    const newer = {
      ...REQUEST,
      sensitivity: 'passkey-pin',
      fields: [{ id: 'value', label: 'PIN', sensitivity: 'passkey-pin', risk: { level: 'violet', reason: 'New.' } }],
      risk: { level: 'violet', reason: 'New.' },
    };

    // Act
    const read = InputRequestListSchema.parse({ requests: [newer] }).requests[0];

    // Assert
    should(read?.sensitivity).equal('secret');
    should(read?.fields[0]?.sensitivity).equal('secret');
    should(read?.fields[0]?.risk?.level).equal('amber');
    should(read?.risk?.level).equal('amber');
  });

  it('should be refused whole by a client built before code existed, so an older app never draws it as plain', () => {
    // Arrange — the three-value enum every client before this change was built with.
    const older = z.enum(['secret', 'private', 'plain']);
    const olderRequest = z.object({ sensitivity: older, fields: z.array(z.object({ sensitivity: older })) });
    const code = { ...REQUEST, sensitivity: 'code', fields: [{ id: 'value', label: 'Code', sensitivity: 'code' }] };

    // Act / Assert — the request still parses here, and an old reader refuses it rather than guessing.
    should(InputRequestSchema.parse(code).sensitivity).equal('code');
    should(olderRequest.safeParse(code).success).be.false();
  });
});

describe('an input card’s context without the agent’s prompt', () => {
  it('I13 keeps the daemon’s own lines and leaves out the prompt after the marker', () => {
    should(inputContextLines(`This follows ^A7 in the same login.\n${INPUT_PROMPT_MARKER}[sudo] password:`)).equal(
      'This follows ^A7 in the same login.',
    );
  });

  it('is null when the context held only the prompt, or nothing', () => {
    should(inputContextLines(`${INPUT_PROMPT_MARKER}[sudo] password:`)).be.null();
    should(inputContextLines(undefined)).be.null();
    should(inputContextLines('   ')).be.null();
  });

  it('keeps a context with no marker whole', () => {
    should(inputContextLines('Ferretry types it there.')).equal('Ferretry types it there.');
  });
});

describe('InputDeliverBodySchema: a sealed paste', () => {
  const head = { deliveryId: DELIVERY, observedDigest: DIGEST, submit: true };
  const typed = { field: 'value', padded: padInputValue('a-password-1') };

  it('should take a sealed paste alone, and refuse it beside any typed value', () => {
    should(InputDeliverBodySchema.safeParse({ ...head, sealed: true }).success).be.true();
    should(InputDeliverBodySchema.safeParse({ ...head, sealed: true, padded: typed.padded }).success).be.false();
    should(InputDeliverBodySchema.safeParse({ ...head, sealed: true, fields: [typed] }).success).be.false();
    should(InputDeliverBodySchema.safeParse({ ...head, sealed: true, entry: 'GOOGLE_COM' }).success).be.false();
  });

  it('should take a new name and/or scope for a saved paste, only beside sealed, never an empty or unknown place', () => {
    const sealed = { ...head, sealed: true };
    should(InputDeliverBodySchema.safeParse({ ...sealed, place: { name: 'OPENAI_API_KEY' } }).success).be.true();
    should(InputDeliverBodySchema.safeParse({ ...sealed, place: { scope: 'project' } }).success).be.true();
    should(
      InputDeliverBodySchema.safeParse({ ...sealed, place: { name: 'OPENAI_API_KEY', scope: 'ferret' } }).success,
    ).be.true();
    should(InputDeliverBodySchema.safeParse({ ...sealed, place: {} }).success).be.false();
    should(InputDeliverBodySchema.safeParse({ ...sealed, place: { name: 'not a name' } }).success).be.false();
    should(InputDeliverBodySchema.safeParse({ ...sealed, place: { scope: 'everyone' } }).success).be.false();
    // The project and the ferret are never named by the owner's body either: the Vault resolves them.
    should(
      InputDeliverBodySchema.safeParse({ ...sealed, place: { scope: 'project', scopeId: 'shop' } }).success,
    ).be.false();
    should(
      InputDeliverBodySchema.safeParse({ ...head, padded: typed.padded, place: { scope: 'machine' } }).success,
    ).be.false();
  });
});
