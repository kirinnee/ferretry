import { describe, it } from 'bun:test';
import {
  type AccountId,
  type AccountKey,
  type AccountSummary,
  CopyPlanSchema,
  canonicalTaskPlanApproval,
  type LoginObserved,
  type Place,
  type SignInId,
  type SignInSummary,
  TASK_PLAN_MAX_PROPOSALS_PER_HOUR,
  type TaskPlan,
  type TaskPlanApproval,
  TaskPlanSchema,
  type TaskPlanStageId,
  taskPlanApprovalSubject,
} from '../../../../contract/routes/index.ts';
import should from 'should';
import { namesOnCard } from '../support/names-on-card.ts';
import { type AsksApiV2, oneOffKey } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withOneOff } from '@ferretry/core-asks/contract/v2/testing';
import type { AuditEntry } from '../../../../daemon/lib/local-ports.ts';
import { boundSelection } from '../../../../daemon/lib/task-plans/resolve.ts';
import { type PasteRuleCaller, PasteRuleService } from '../../../../daemon/lib/secure-copy/rules.ts';
import { SecureCopyError } from '../../../../daemon/lib/secure-copy/errors.ts';
import { TASK_PLAN_HONEST_LIMIT } from '../../../../daemon/lib/task-plans/words.ts';
import { SignInApprovalAsks, TaskPlanAsksAdapter } from '../../../../daemon/lib/sign-in-approval/asks.ts';
import {
  TASK_PLAN_RESTART_NOTE,
  type TaskPlanCard,
  TaskPlanError,
  TaskPlanProofMissing,
  TaskPlanService,
} from '../../../../daemon/lib/task-plans/service.ts';
import { FACTS } from '../support/facts.ts';

const NOW = Date.parse('2026-11-01T12:00:00.000Z');
const SESSION = 's1';
const HOST: PasteRuleCaller = { kind: 'owner', actor: { kind: 'host' } };
const PHONE: PasteRuleCaller = { kind: 'owner', actor: { kind: 'device', deviceId: 'phone-1' } };
const AGENT: PasteRuleCaller = { kind: 'agent' };
const PASSWORD = 'hunter2-UNIQUE-pw';

const KEYS: Readonly<Record<string, AccountKey>> = {
  GITHUB_WORK: `L${'A'.repeat(24)}`,
  GITHUB_HOME: `L${'B'.repeat(24)}`,
  KIRIN: `L${'C'.repeat(24)}`,
  CLICKUP: `L${'D'.repeat(24)}`,
};
const SI = {
  work: 'si_00000000000000a1',
  home: 'si_00000000000000a2',
  sudo: 'si_00000000000000c1',
  ssh: 'si_00000000000000c2',
  clickup: 'si_00000000000000d1',
} as const satisfies Record<string, SignInId>;

const account = (id: string, label: string, options: { username?: string; totp?: boolean } = {}): AccountSummary =>
  ({
    id: id as AccountId,
    label,
    ...(options.username === undefined ? {} : { username: options.username }),
    fields: { password: true },
    kind: 'login',
    // A seed Ferretry makes codes from shows on its 2FA key (`automatic`), as the owner summary carries it now.
    factors:
      options.totp === true
        ? [
            {
              id: 'tf_0000000000a1',
              kind: 'totp',
              label: 'Authenticator app',
              addedAt: '2026-10-01T00:00:00.000Z',
              addedBy: 'owner',
              automatic: true,
            },
          ]
        : [],
    signIns: [],
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  }) as AccountSummary;

const site = (domains: string[], match: string[] = []): Place => ({ kind: 'site', domains, match });
const sudoAt = (tool = 'sudo'): Place => ({ kind: 'terminal', tool, host: 'kirin-box' });

/** An identity the daemon saw masked, with the page moving on twice: history. */
const HISTORY: LoginObserved = {
  at: 'github.com',
  surface: 'page',
  identity: 'abcdef0123456789',
  since: '2026-10-01T00:00:00.000Z',
  masked: { value: true, observedAt: '2026-10-02T00:00:00.000Z', count: 2 },
  navigatedAway: { value: true, observedAt: '2026-10-02T00:00:00.000Z', count: 2 },
};

const signIn = (id: SignInId, owner: string, place: Place, extra: Partial<SignInSummary> = {}): SignInSummary =>
  ({
    id,
    account: owner as AccountId,
    place,
    method: { kind: 'password' },
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...extra,
  }) as SignInSummary;

function listing() {
  return {
    accounts: [
      account('GITHUB_WORK', 'GitHub work', { username: 'kirin-work', totp: true }),
      account('GITHUB_HOME', 'GitHub home', { username: 'kirinnee' }),
      account('KIRIN', 'kirin', { username: 'kirin' }),
      account('CLICKUP', 'ClickUp', { username: 'k@example.com' }),
    ],
    signIns: [
      signIn(SI.work, 'GITHUB_WORK', site(['github.com']), { recipeVersion: 3, observed: [HISTORY] }),
      signIn(SI.home, 'GITHUB_HOME', site(['github.com'])),
      signIn(SI.sudo, 'KIRIN', sudoAt()),
      signIn(SI.ssh, 'KIRIN', { kind: 'terminal', tool: 'ssh', host: 'kirin-box', dest: 'build' }),
      signIn(SI.clickup, 'CLICKUP', site(['app.clickup.com']), {
        method: { kind: 'sso', name: 'Google' },
      } as Partial<SignInSummary>),
    ],
  };
}

const GH = { kind: 'command', program: 'gh' } as const;
const PASTE = {
  kind: 'paste',
  from: GH,
  to: { kind: 'terminal', program: 'vercel' },
  why: 'the deploy token',
} as const;
const PAGE_PASTE = {
  kind: 'paste',
  from: GH,
  to: { kind: 'browser', origin: 'https://vercel.com' },
  why: 'the token field',
} as const;
const WORK_LINE = {
  kind: 'sign-in',
  signIn: SI.work,
  fields: ['username', 'password', 'totp'],
  why: 'check Actions',
} as const;
const SITE_LINE = { kind: 'sign-in', site: 'github.com', fields: ['password'], why: 'open the repo' } as const;
const SUDO_LINE = { kind: 'terminal-sign-in', place: 'sudo@kirin-box', why: 'install a package' } as const;

function world() {
  const ms = { now: NOW };
  const writes: unknown[] = [];
  const rules = new PasteRuleService({
    store: { read: async () => undefined, write: async next => void writes.push(next) },
    clock: { now: () => ms.now },
    ids: {
      ruleId: (() => {
        let id = 0;
        return () => (++id).toString(16).padStart(32, '0');
      })(),
    },
    warn: () => undefined,
  });
  const cards: { sessionId: string; planId: string; pastes: boolean; ask: string; context: string; how: string }[] = [];
  const closed: string[] = [];
  const told: string[] = [];
  const audits: AuditEntry[] = [];
  const state = { listing: listing(), passkey: true, defaults: undefined as unknown };
  let plan = 0;
  let stage = 0;
  const ports = {
    agenda: {
      raise: async (sessionId: string, card: TaskPlanCard) => {
        cards.push({
          sessionId,
          planId: card.planId,
          pastes: card.pastes,
          ask: card.ask,
          context: card.context,
          how: card.howToResolve,
        });
        return { ok: true as const, id: `A${String(cards.length)}` };
      },
      close: async (_sessionId: string, id: string, note: string) => void closed.push(`${id}: ${note}`),
    },
    rules,
    accounts: {
      listing: async () => state.listing,
      keyOf: async (id: AccountId) => KEYS[id],
    },
    choice: { of: async () => ({ defaults: state.defaults as never }) },
    passkeys: { any: async () => state.passkey },
    redact: async (text: string) => text.replaceAll(PASSWORD, '[secret]'),
    tell: async (_sessionId: string, _agenda: string, message: string) => void told.push(message),
    audit: { record: async (entry: AuditEntry) => void audits.push(entry) },
    clock: { now: () => ms.now },
    ids: {
      planId: () => (++plan).toString(16).padStart(32, 'b'),
      stageId: (): TaskPlanStageId => `tps_${(++stage).toString(16).padStart(24, '0')}`,
    },
  };
  const service = new TaskPlanService(ports);
  return { service, rules, ms, writes, cards, closed, told, audits, state, ports };
}

const refused = async (work: Promise<unknown> | (() => unknown)): Promise<SecureCopyError | TaskPlanError> => {
  const error = await Promise.resolve()
    .then(() => (typeof work === 'function' ? work() : work))
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  should(error instanceof SecureCopyError || error instanceof TaskPlanError).be.true();
  return error as SecureCopyError | TaskPlanError;
};

/** The claim a paired device's fresh `approve-task-plan` proof bound to `subject` makes: true for that subject only. */
const proofFor = (subject: string | undefined) => (asked: string) => asked === subject;

async function staged(w: ReturnType<typeof world>, plan: TaskPlan, approval: TaskPlanApproval, caller = PHONE) {
  const answer = await w.service.stage(caller, SESSION, plan.id, approval);
  if (answer.outcome !== 'staged') throw new Error('expected a staged selection');
  return answer.staged;
}

/** Stages a selection and commits it with the passkey bound to it: how any ticked line is approved (^A244). */
async function allowed(w: ReturnType<typeof world>, plan: TaskPlan, approval: TaskPlanApproval, caller = PHONE) {
  const held = await staged(w, plan, approval, caller);
  return await w.service.commit(caller, SESSION, plan.id, held.stage, proofFor(w.service.boundSubjectOf(held.stage)));
}

describe('TaskPlanService: the ferret asks', () => {
  it('I215 should put no account label, username or handle anywhere on the plan card (L8)', async () => {
    const w = world();
    await w.rules.load();

    await w.service.propose(SESSION, { lines: [WORK_LINE, SITE_LINE, SUDO_LINE, PASTE] });

    should(w.cards).have.length(1);
    const names = [
      'GITHUB_WORK',
      'GitHub work',
      'kirin-work',
      'GITHUB_HOME',
      'GitHub home',
      'kirinnee',
      'CLICKUP',
      'ClickUp',
    ];
    should(namesOnCard(w.cards, names)).eql([]);
  });

  it('should resolve every line against the accounts and raise ONE card in the daemon’s words', async () => {
    const w = world();
    await w.rules.load();

    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE, SITE_LINE, SUDO_LINE, PASTE] });

    should(TaskPlanSchema.safeParse(plan).success).be.true();
    should(plan).match({ state: 'pending', agendaItemId: 'A1', expiresAt: '2026-11-01T14:00:00.000Z' });
    should(plan.lines.map(line => [line.kind, line.state])).eql([
      ['sign-in', 'waiting'],
      ['sign-in', 'waiting'],
      ['terminal-sign-in', 'waiting'],
      ['paste', 'waiting'],
    ]);
    should(plan.lines[0]).match({
      candidates: [{ signIn: SI.work, account: { id: 'GITHUB_WORK' }, can: { totp: true }, history: true }],
      preselect: { signIn: SI.work, why: 'ferret' },
      flags: ['one-factor'],
    });
    should(plan.lines[1]).match({ candidates: [{ signIn: SI.work }, { signIn: SI.home }], flags: ['no-history'] });
    should(plan.lines[1]).not.have.property('preselect');
    should(plan.lines[2]).match({
      fields: ['password'],
      flags: ['root', 'no-history'],
      candidates: [{ signIn: SI.sudo }],
    });
    should(w.cards).have.length(1);
    should(w.cards[0]).match({ sessionId: SESSION, pastes: true });
    should(w.cards[0]?.context).containEql('The ferret says: check Actions');
    should(w.cards[0]?.context).containEql(TASK_PLAN_HONEST_LIMIT);
    should(w.cards[0]?.how).containEql('passkey');
  });

  it('should point a paste-only card at `fy plan approve`, never the alias `fy copy plan approve`', async () => {
    const w = world();
    await w.rules.load();

    const plan = await w.service.propose(SESSION, { lines: [PASTE] });

    should(w.cards[0]?.how).containEql(`\`fy plan approve ${plan.id} <numbers>\``);
    should(w.cards[0]?.how).not.containEql('fy copy plan');
  });

  it("should preselect only the owner's own default on a picker, never the ferret's hint", async () => {
    const w = world();
    await w.rules.load();
    w.state.defaults = { sites: { 'github.com': 'GITHUB_HOME' } };

    const plan = await w.service.propose(SESSION, { lines: [SITE_LINE] });

    should(plan.lines[0]).match({ preselect: { signIn: SI.home, why: 'site' } });
  });

  it('should mask a reason that holds a secret before it is kept, shown or audited', async () => {
    const w = world();
    await w.rules.load();

    const plan = await w.service.propose(SESSION, { lines: [{ ...PASTE, why: `use ${PASSWORD} here` }] });

    should(plan.lines[0]?.why).equal('use [secret] here');
    should(JSON.stringify([w.cards, w.audits, plan])).not.containEql(PASSWORD);
  });

  it('should mark a line unavailable when it is not in Accounts, a provider sign-in or a terminal tool other than sudo', async () => {
    const w = world();
    await w.rules.load();

    const plan = await w.service.propose(SESSION, {
      lines: [
        { kind: 'sign-in', site: 'gitlab.com', fields: ['password'], why: 'mirror' },
        { kind: 'sign-in', site: 'app.clickup.com', fields: ['password'], why: 'tasks' },
        { kind: 'terminal-sign-in', place: 'ssh@build', why: 'deploy' },
      ],
    });

    should(plan.lines.map(line => (line.kind === 'paste' ? undefined : [line.state, line.because]))).eql([
      ['unavailable', 'not-in-accounts'],
      ['unavailable', 'via-provider'],
      ['unavailable', 'tool-not-covered'],
    ]);
    should(plan.lines[2]).match({ flags: [] });
    should(
      (await refused(w.service.stage(PHONE, SESSION, plan.id, { lines: [{ line: 2, signIn: SI.ssh }] }))).message,
    ).match(/can't be ticked/u);
  });

  it('should refuse, raising no card: a field the schema refuses, two lines for one sign-in, a sign-in of the other kind', async () => {
    const w = world();
    await w.rules.load();

    const refusals = [
      await refused(w.service.propose(SESSION, { lines: [{ ...PASTE, origin: 'https://evil.example' }] })),
      await refused(w.service.propose(SESSION, { lines: [{ ...SITE_LINE, url: 'https://github.com' }] })),
      await refused(w.service.propose(SESSION, { lines: [{ ...SUDO_LINE, program: '/usr/bin/sudo' }] })),
      await refused(w.service.propose(SESSION, { lines: Array.from({ length: 11 }, () => PASTE) })),
      await refused(
        w.service.propose(SESSION, {
          lines: [WORK_LINE, { ...WORK_LINE, why: 'again' }],
        }),
      ),
      await refused(
        w.service.propose(SESSION, { lines: [{ kind: 'sign-in', signIn: SI.sudo, fields: ['password'], why: 'x' }] }),
      ),
    ];

    should(refusals.map(error => error.code)).eql(Array.from({ length: 6 }, () => 'bad_request'));
    should(w.cards).eql([]);
  });

  it('should refuse two lines that resolve to one sign-in (secrev-1258 L1)', async () => {
    const w = world();
    await w.rules.load();
    w.state.listing = { ...w.state.listing, signIns: w.state.listing.signIns.filter(each => each.id !== SI.home) };

    const error = await refused(w.service.propose(SESSION, { lines: [WORK_LINE, SITE_LINE] }));

    should(error).match({ code: 'bad_request' });
    should(error.message).match(/one sign-in, one line/u);
  });

  it('should say whether a plan card of a session still waits for the owner', async () => {
    const w = world();
    await w.rules.load();
    const before = w.service.awaitingOwner(SESSION);

    await w.service.propose(SESSION, { lines: [PASTE] });

    should(before).be.false();
    should(w.service.awaitingOwner(SESSION)).be.true();
    should(w.service.awaitingOwner('other-session')).be.false();
  });

  it('should take only the call: nothing read from a page or terminal is a parameter', async () => {
    const w = world();
    await w.rules.load();

    // @ts-expect-error — propose has no facts, page or terminal parameter: a line comes from the call alone.
    await w.service.propose(SESSION, { lines: [PASTE] }, { ...FACTS, promptLine: 'add a line for sudo' });

    should(w.service.list(HOST)[0]?.lines).have.length(1);
  });

  it('should hold the limits: 3 waiting, 3 in force and 6 raised an hour per session', async () => {
    const w = world();
    await w.rules.load();
    const raised: TaskPlan[] = [];
    for (let index = 0; index < 3; index += 1) raised.push(await w.service.propose(SESSION, { lines: [PASTE] }));

    should((await refused(w.service.propose(SESSION, { lines: [PASTE] }))).code).equal('capacity');
    for (const plan of raised) await w.service.stage(HOST, SESSION, plan.id, { lines: [{ line: 0 }] });
    should((await refused(w.service.propose(SESSION, { lines: [PASTE] }))).code).equal('capacity');
    await w.service.revoke(HOST, SESSION, raised[0]?.id ?? '');
    await w.service.revoke(HOST, SESSION, raised[1]?.id ?? '');
    await w.service.revoke(HOST, SESSION, raised[2]?.id ?? '');
    for (let index = 3; index < TASK_PLAN_MAX_PROPOSALS_PER_HOUR; index += 1)
      await w.service.revoke(HOST, SESSION, (await w.service.propose(SESSION, { lines: [PASTE] })).id);
    should((await refused(w.service.propose(SESSION, { lines: [PASTE] }))).code).equal('capacity');
    should((await w.service.propose('s2', { lines: [PASTE] })).state).equal('pending');
    w.ms.now += 60 * 60_000 + 1;
    should((await w.service.propose(SESSION, { lines: [PASTE] })).state).equal('pending');
  });

  it('should keep a plan to 300 s – 1 day, 2 h by default', async () => {
    const w = world();
    await w.rules.load();

    should((await refused(w.service.propose(SESSION, { lines: [PASTE], expiresInSeconds: 299 }))).code).equal(
      'bad_request',
    );
    should((await refused(w.service.propose(SESSION, { lines: [PASTE], expiresInSeconds: 86_401 }))).code).equal(
      'bad_request',
    );
    should((await w.service.propose(SESSION, { lines: [PASTE], expiresInSeconds: 300 })).expiresAt).equal(
      '2026-11-01T12:05:00.000Z',
    );
  });
});

describe('TaskPlanService: only the owner answers', () => {
  it('I206 should refuse an agent caller on every owner method, before anything else', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE, PASTE] });
    const stage = await staged(w, plan, { lines: [{ line: 0 }] });

    const codes = [
      (await refused(() => w.service.list(AGENT))).code,
      (await refused(() => w.service.get(AGENT, SESSION, plan.id))).code,
      (await refused(() => w.service.copyPlans(AGENT))).code,
      (await refused(w.service.stage(AGENT, SESSION, plan.id, { lines: [{ line: 1 }] }))).code,
      (await refused(w.service.commit(AGENT, SESSION, plan.id, stage.stage, () => true))).code,
      (await refused(() => w.service.viewStage(AGENT, SESSION, plan.id, stage.stage))).code,
      (await refused(() => w.service.confirmInApp(AGENT, SESSION, plan.id, stage.stage))).code,
      (await refused(() => w.service.drop(AGENT, SESSION, plan.id, stage.stage))).code,
      (await refused(w.service.approveCopyItems(AGENT, SESSION, plan.id, [0]))).code,
      (await refused(w.service.revoke(AGENT, SESSION, plan.id))).code,
    ];

    should(codes).eql(Array.from({ length: codes.length }, () => 'forbidden'));
    should(w.service.get(HOST, SESSION, plan.id).state).equal('pending');
  });
});

describe('TaskPlanService: approving', () => {
  it('should stage paste lines too, and approve them only with a passkey bound to that stage (^A244)', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [{ ...PASTE, uses: 3 }, PAGE_PASTE] });
    const other = await w.service.propose(SESSION, { lines: [PASTE] });

    const held = await staged(w, plan, { lines: [{ line: 0 }] }, HOST);
    const elsewhere = await staged(w, other, { lines: [{ line: 0 }] });
    // No proof (a held window, the machine's token), and a proof bound to another stage, each make nothing.
    const missing = await w.service.commit(HOST, SESSION, plan.id, held.stage, () => false).catch(error => error);
    const borrowed = await w.service
      .commit(HOST, SESSION, plan.id, held.stage, proofFor(w.service.boundSubjectOf(elsewhere.stage)))
      .catch(error => error);
    should(missing).be.instanceOf(TaskPlanProofMissing);
    should(borrowed).be.instanceOf(TaskPlanProofMissing);
    should(w.rules.list(HOST)).eql([]);
    should(w.service.get(HOST, SESSION, plan.id).state).equal('pending');

    const settled = await w.service.commit(
      PHONE,
      SESSION,
      plan.id,
      held.stage,
      proofFor(w.service.boundSubjectOf(held.stage)),
    );

    should(settled).match({ state: 'approved', answered: { by: { kind: 'device' }, proof: 'passkey' } });
    should(settled.lines.map(line => line.state)).eql(['approved', 'declined']);
    should(w.rules.list(HOST)).match([{ sessionId: SESSION, remaining: 3, plan: plan.id }]);
    should(w.writes).eql([]);
    should(w.closed).eql([`A1: You allowed line 1 until 2026-11-01 14:00 UTC.`]);
    should(w.told[0]).containEql('allowed line 1');
  });

  it('should decline a plan answered with nothing ticked', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE] });

    const answer = await w.service.stage(PHONE, SESSION, plan.id, { lines: [] });

    should(answer).match({ outcome: 'answered', plan: { state: 'declined' } });
    should(w.told[0]).containEql('declined');
  });

  it('should stage a ticked sign-in, bind its proof to the stage, and commit only with that proof', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE, SUDO_LINE, PASTE] });
    const approval = { lines: [{ line: 0, totp: true }, { line: 2 }] };

    const stage = await staged(w, plan, approval);
    const bound = w.service.boundSubjectOf(stage.stage);
    const pins = new Map([
      [
        0,
        {
          accountKey: KEYS.GITHUB_WORK as AccountKey,
          placeKeys: ['github.com'],
          recipeVersion: 3,
          identities: [HISTORY.identity],
        },
      ],
    ]);
    const canonical = canonicalTaskPlanApproval(plan, approval, pins);

    should(stage).match({ plan: plan.id, lines: [0, 2], codes: [0], expiresAt: '2026-11-01T12:02:00.000Z' });
    should(stage.summary[0]).equal(
      'Line 1: sign in as GitHub work · kirin-work on github.com with its password, codes and username, 1 use',
    );
    should(canonical.ok && bound === taskPlanApprovalSubject(stage.stage, canonical.text)).be.true();
    should(
      await w.service.commit(PHONE, SESSION, plan.id, stage.stage, () => false).catch(error => error),
    ).be.instanceOf(TaskPlanProofMissing);
    should(w.service.get(HOST, SESSION, plan.id).state).equal('pending');

    const settled = await w.service.commit(PHONE, SESSION, plan.id, stage.stage, proofFor(bound));

    should(settled).match({
      state: 'approved',
      answered: { by: { kind: 'device', deviceId: 'phone-1' }, proof: 'passkey' },
    });
    should(settled.lines.map(line => line.state)).eql(['approved', 'declined', 'approved']);
    should(settled.lines[0]).match({ approved: { signIn: SI.work, totp: true, remaining: 1 } });
    should(w.service.approvedSignIns(SESSION)).match([
      { line: 0, signIn: SI.work, fields: ['password', 'totp', 'username'], pins: pins.get(0) },
    ]);
    should(w.rules.list(HOST)).have.length(1);
    should(w.service.viewStage(PHONE, SESSION, plan.id, stage.stage).state).equal('approved');
    should(w.service.boundSubjectOf(stage.stage)).be.undefined();
  });

  it('should take no other proof: none, another stage’s, or a second use of the same', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE] });
    const first = await staged(w, plan, { lines: [{ line: 0 }] });
    const firstBound = w.service.boundSubjectOf(first.stage);
    const second = await staged(w, plan, { lines: [{ line: 0, totp: true }] });

    const missing = await w.service.commit(PHONE, SESSION, plan.id, second.stage, () => false).catch(error => error);
    const borrowed = await w.service
      .commit(PHONE, SESSION, plan.id, second.stage, proofFor(firstBound))
      .catch(error => error);
    const dropped = await refused(w.service.commit(PHONE, SESSION, plan.id, first.stage, proofFor(firstBound)));

    should(missing).be.instanceOf(TaskPlanProofMissing);
    should(borrowed).be.instanceOf(TaskPlanProofMissing);
    should(dropped).match({ status: 404, code: 'stage_not_found' });
    await w.service.commit(PHONE, SESSION, plan.id, second.stage, proofFor(w.service.boundSubjectOf(second.stage)));
    should((await refused(w.service.commit(PHONE, SESSION, plan.id, second.stage, () => true))).code).equal(
      'stage_not_found',
    );
  });

  it('should never record a passkey approval the machine made: the record refuses it, and nothing is made', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE, PASTE] });
    const stage = await staged(w, plan, { lines: [{ line: 0 }, { line: 1 }] }, HOST);

    // Even a claim that (impossibly) succeeds for the machine's token records nothing: a passkey lives on a device.
    const error = await refused(w.service.commit(HOST, SESSION, plan.id, stage.stage, () => true));

    should(error.code).equal('conflict');
    should(w.service.get(HOST, SESSION, plan.id).state).equal('pending');
    should(w.rules.list(HOST)).eql([]);
    should(w.service.approvedSignIns(SESSION)).eql([]);
  });

  it("should take only one of the line's own candidates, and a code tick only where asked and possible", async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, {
      lines: [SITE_LINE, { kind: 'sign-in', signIn: SI.home, fields: ['password', 'totp'], why: 'home' }],
    });

    const errors = [
      await refused(w.service.stage(PHONE, SESSION, plan.id, { lines: [{ line: 0 }] })),
      await refused(w.service.stage(PHONE, SESSION, plan.id, { lines: [{ line: 0, signIn: SI.sudo }] })),
      await refused(w.service.stage(PHONE, SESSION, plan.id, { lines: [{ line: 0, signIn: SI.work, totp: true }] })),
      await refused(w.service.stage(PHONE, SESSION, plan.id, { lines: [{ line: 1, totp: true }] })),
      await refused(w.service.stage(PHONE, SESSION, plan.id, { lines: [{ line: 5 }] })),
    ];

    should(errors.map(error => error.code)).eql(Array.from({ length: 5 }, () => 'bad_request'));
    should(errors.map(error => error.message)).match([
      /pick one of the accounts first/u,
      /accounts the input lists/u,
      /did not ask for codes/u,
      /no automatic codes/u,
      /no such line/u,
    ]);
  });

  it('should ask for a passkey to be added first when no device holds one, for a paste line too; a decline still passes', async () => {
    const w = world();
    await w.rules.load();
    w.state.passkey = false;
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE, PASTE] });

    const signIn = await refused(w.service.stage(PHONE, SESSION, plan.id, { lines: [{ line: 0 }] }));
    const paste = await refused(w.service.stage(PHONE, SESSION, plan.id, { lines: [{ line: 1 }] }));
    const declined = await w.service.stage(PHONE, SESSION, plan.id, { lines: [] });

    should(signIn).match({ status: 409, code: 'passkey_required' });
    should(paste).match({ status: 409, code: 'passkey_required', message: /declining needs none/u });
    should(declined).match({ outcome: 'answered', plan: { state: 'declined' } });
  });

  it('should refuse to stage a sign-in that changed since the card was drawn', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE, SUDO_LINE] });
    w.state.listing = {
      ...w.state.listing,
      signIns: w.state.listing.signIns
        .filter(each => each.id !== SI.sudo)
        .map(each => (each.id === SI.work ? { ...each, place: site(['github.com', 'gh.evil.example']) } : each)),
    };

    const moved = await refused(w.service.stage(PHONE, SESSION, plan.id, { lines: [{ line: 0 }] }));
    const gone = await refused(w.service.stage(PHONE, SESSION, plan.id, { lines: [{ line: 1 }] }));

    should([moved.code, gone.code]).eql(['conflict', 'conflict']);
    should(moved.message).match(/login domains changed/u);
    should(gone.message).match(/removed or moved/u);
  });

  it('should be all or nothing: a paste rule that cannot be made leaves the plan pending and grants nothing', async () => {
    const w = world();
    const failing = new TaskPlanService({
      ...w.ports,
      rules: {
        fromPlan: () => {
          throw new SecureCopyError('capacity', 'full');
        },
        endPlan: () => undefined,
        planUses: () => new Map(),
      },
    });
    const plan = await failing.propose(SESSION, { lines: [WORK_LINE, PASTE] });
    const answer = await failing.stage(PHONE, SESSION, plan.id, { lines: [{ line: 0 }, { line: 1 }] });
    const stage = answer.outcome === 'staged' ? answer.staged.stage : ('tps_' as TaskPlanStageId);

    const error = await refused(
      failing.commit(PHONE, SESSION, plan.id, stage, proofFor(failing.boundSubjectOf(stage))),
    );

    should(error.code).equal('capacity');
    should(failing.get(HOST, SESSION, plan.id).state).equal('pending');
    should(failing.approvedSignIns(SESSION)).eql([]);
  });

  it('should commit once when two commits race', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE] });
    const stage = await staged(w, plan, { lines: [{ line: 0 }] });
    const proof = proofFor(w.service.boundSubjectOf(stage.stage));

    const [first, second] = await Promise.allSettled([
      w.service.commit(PHONE, SESSION, plan.id, stage.stage, proof),
      w.service.commit(PHONE, SESSION, plan.id, stage.stage, proof),
    ]);

    should(first.status).equal('fulfilled');
    should(second.status).equal('rejected');
    should(w.audits.filter(entry => entry.detail?.action === 'task-plan-answered')).have.length(1);
  });

  it('should show a selection staged at the machine on the plan’s own card, for the phone to confirm', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE] });
    const stage = await staged(w, plan, { lines: [{ line: 0 }] }, HOST);

    const confirming = w.service.confirmInApp(HOST, SESSION, plan.id, stage.stage);

    should(confirming).eql({ stage: stage.stage, plan: plan.id, agendaItemId: 'A1' });
    should(w.service.get(PHONE, SESSION, plan.id).machineStage).match({ stage: stage.stage, lines: [0] });
    should(w.cards).have.length(1);
    await w.service.commit(PHONE, SESSION, plan.id, stage.stage, proofFor(w.service.boundSubjectOf(stage.stage)));
    should(w.service.get(HOST, SESSION, plan.id)).match({ state: 'approved' });
    should(w.service.get(HOST, SESSION, plan.id)).not.have.property('machineStage');
  });

  it("should let the machine read or drop only its own stage, and a dropped stage clear the card's", async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE] });
    const fromPhone = await staged(w, plan, { lines: [{ line: 0 }] });

    should((await refused(() => w.service.viewStage(HOST, SESSION, plan.id, fromPhone.stage))).code).equal(
      'stage_not_found',
    );
    const fromHost = await staged(w, plan, { lines: [{ line: 0 }] }, HOST);
    w.service.confirmInApp(HOST, SESSION, plan.id, fromHost.stage);
    w.service.drop(PHONE, SESSION, plan.id, fromHost.stage);

    should(w.service.get(HOST, SESSION, plan.id)).not.have.property('machineStage');
    should(w.service.viewStage(HOST, SESSION, plan.id, fromHost.stage).state).equal('denied');
    should(w.service.boundSubjectOf(fromHost.stage)).be.undefined();
  });

  it('should keep a plan to its own session: another session reads it as not found and gets no grant', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE] });
    const stage = await staged(w, plan, { lines: [{ line: 0 }] });

    should((await refused(() => w.service.get(HOST, 's2', plan.id))).code).equal('not_found');
    should((await refused(w.service.commit(PHONE, 's2', plan.id, stage.stage, () => true))).code).equal(
      'stage_not_found',
    );
    await w.service.commit(PHONE, SESSION, plan.id, stage.stage, proofFor(w.service.boundSubjectOf(stage.stage)));
    should(w.service.approvedSignIns('s2')).eql([]);
    should(w.service.approvedSignIns(`${SESSION}-child`)).eql([]);
  });
});

describe('TaskPlanService: life, revoke and the session ending', () => {
  async function approved(w: ReturnType<typeof world>) {
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE, PASTE] });
    const stage = await staged(w, plan, { lines: [{ line: 0 }, { line: 1 }] });
    return await w.service.commit(
      PHONE,
      SESSION,
      plan.id,
      stage.stage,
      proofFor(w.service.boundSubjectOf(stage.stage)),
    );
  }

  it('should revoke one line or the whole plan with no passkey, at once', async () => {
    const w = world();
    const plan = await approved(w);

    const narrowed = await w.service.revoke(HOST, SESSION, plan.id, [1]);

    should(narrowed.lines.map(line => line.state)).eql(['approved', 'ended']);
    should(w.rules.list(HOST)).eql([]);
    should(w.service.approvedSignIns(SESSION)).have.length(1);
    should((await w.service.revoke(PHONE, SESSION, plan.id)).state).equal('revoked');
    should(w.service.approvedSignIns(SESSION)).eql([]);
    should(w.audits.filter(entry => entry.detail?.action === 'task-plan-ended').map(entry => entry.detail?.cause)).eql([
      'revoked',
      'revoked',
    ]);
    should((await refused(w.service.revoke(HOST, SESSION, plan.id))).code).equal('conflict');
  });

  it('should end every plan of a session that ended: the card closed, its pastes and grants gone', async () => {
    const w = world();
    const live = await approved(w);
    const waiting = await w.service.propose(SESSION, { lines: [PASTE] });

    await w.service.sessionEnded(SESSION);

    should(w.service.get(HOST, SESSION, live.id).state).equal('ended');
    should(w.service.get(HOST, SESSION, waiting.id).state).equal('ended');
    should(w.closed).containEql('A2: The sign-in plan ended with its session.');
    should(w.rules.list(HOST)).eql([]);
    should(w.service.approvedSignIns(SESSION)).eql([]);
  });

  it('should expire a waiting plan, end an approved one, and let go of a stage after two minutes', async () => {
    const w = world();
    const live = await approved(w);
    const waiting = await w.service.propose(SESSION, { lines: [WORK_LINE], expiresInSeconds: 300 });
    const stage = await staged(w, waiting, { lines: [{ line: 0 }] });

    w.ms.now += 120_000;
    should(w.service.boundSubjectOf(stage.stage)).be.undefined();
    w.ms.now += 180_000;
    w.service.sweep();
    should(w.service.get(HOST, SESSION, waiting.id).state).equal('expired');
    should(w.closed).containEql('A2: The sign-in plan expired.');
    should(w.service.get(HOST, SESSION, live.id).state).equal('approved');
    w.ms.now += 7_200_000;
    w.service.sweep();

    should(w.service.get(HOST, SESSION, live.id).state).equal('ended');
    should(w.rules.list(HOST)).eql([]);
    should(w.service.approvedSignIns(SESSION)).eql([]);
    w.ms.now += 11 * 60_000;
    should(w.service.list(HOST)).eql([]);
  });

  it('S103 should hold nothing anywhere but memory: a new service (a restart) has no plan, no paste and no grant', async () => {
    const w = world();
    const plan = await approved(w);
    await w.service.revoke(HOST, SESSION, plan.id, [1]);
    const restarted = new TaskPlanService({
      ...w.ports,
      rules: new PasteRuleService({
        store: { read: async () => undefined, write: async () => undefined },
        clock: { now: () => w.ms.now },
        ids: { ruleId: () => '0'.repeat(32) },
        warn: () => undefined,
      }),
    });

    should(w.writes).eql([]);
    should(restarted.list(HOST)).eql([]);
    should(restarted.approvedSignIns(SESSION)).eql([]);
    should((await refused(() => restarted.get(HOST, SESSION, plan.id))).code).equal('not_found');
  });
});

describe('TaskPlanService: the paste-plan routes, kept', () => {
  it('should project a plan as a paste plan of its paste lines only', async () => {
    const w = world();
    await w.rules.load();
    const mixed = await w.service.propose(SESSION, { lines: [WORK_LINE, PASTE] });
    await w.service.propose(SESSION, { lines: [WORK_LINE] });

    const projected = w.service.copyPlans(HOST);

    should(projected.map(plan => plan.id)).eql([mixed.id]);
    should(CopyPlanSchema.parse(projected[0])).match({ items: [{ to: { program: 'vercel' } }] });
  });

  it('should read an old item number as its paste line, never as a line number: item 0 is not sign-in line 0', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE, PASTE] });

    should((await refused(w.service.approveCopyItems(HOST, SESSION, plan.id, [1]))).code).equal('bad_request');
    // Allowing a paste needs the bound passkey now (^A244): the one-step route only declines.
    should(await refused(w.service.approveCopyItems(HOST, SESSION, plan.id, [0]))).match({
      status: 409,
      code: 'needs_passkey',
    });
    should(w.service.get(HOST, SESSION, plan.id).state).equal('pending');
    const settled = await w.service.approveCopyItems(HOST, SESSION, plan.id, []);

    should(CopyPlanSchema.parse(settled)).match({ state: 'declined' });
    should(w.service.get(HOST, SESSION, plan.id).lines.map(line => line.state)).eql(['declined', 'declined']);
    should(w.rules.list(HOST)).eql([]);
    should(w.service.approvedSignIns(SESSION)).eql([]);
  });
});

describe('TaskPlanService: the audit', () => {
  it('I218 should keep what was asked and allowed, line by line, and never a value', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE, SUDO_LINE] });
    const stage = await staged(w, plan, { lines: [{ line: 0 }] });
    await w.service.commit(PHONE, SESSION, plan.id, stage.stage, proofFor(w.service.boundSubjectOf(stage.stage)));

    const actions = w.audits.map(entry => [entry.event, entry.subject, entry.detail?.action]);

    should(actions).eql([
      ['security.changed', plan.id, 'task-plan-raised'],
      ['security.changed', plan.id, 'task-plan-raised'],
      ['security.changed', plan.id, 'task-plan-answered'],
      ['security.changed', plan.id, 'task-plan-line-approved'],
    ]);
    should(w.audits[2]).match({
      actor: { kind: 'device', deviceId: 'phone-1' },
      detail: { proof: 'passkey', approved: '1', declined: '2', expiresAt: plan.expiresAt },
    });
    should(w.audits[3]?.detail).match({
      signIn: SI.work,
      account: 'GITHUB_WORK',
      fields: 'password+username',
      why: 'check Actions',
    });
    should(JSON.stringify(w.audits)).not.match(/kirin-work|hunter2/u);
  });
});

describe('TaskPlanService: the edges of each step', () => {
  it('should raise no plan with a sign-in line when the accounts cannot be read, and stage none either', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE] });
    w.ports.accounts.listing = async () => {
      throw new Error('damaged');
    };

    const raised = await refused(w.service.propose(SESSION, { lines: [SITE_LINE] }));
    const stage = await refused(w.service.stage(PHONE, SESSION, plan.id, { lines: [{ line: 0 }] }));

    should([raised.code, stage.code]).eql(['unavailable', 'unavailable']);
    should(w.cards).have.length(1);
    should((await w.service.propose(SESSION, { lines: [PASTE] })).state).equal('pending');
  });

  it('should refuse a selection that ticks one line twice, from any caller of the service', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [PASTE] });

    const error = await refused(w.service.stage(HOST, SESSION, plan.id, { lines: [{ line: 0 }, { line: 0 }] }));

    should(error).match({ code: 'bad_request', message: /tick each line once/u });
  });

  it('should refuse a sign-in that stopped being a password sign-in before it was staged', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE] });
    w.state.listing = {
      ...w.state.listing,
      signIns: w.state.listing.signIns.map(each =>
        each.id === SI.work ? ({ ...each, method: { kind: 'sso', name: 'Okta' } } as SignInSummary) : each,
      ),
    };

    const error = await refused(w.service.stage(PHONE, SESSION, plan.id, { lines: [{ line: 0 }] }));

    should(error).match({ code: 'conflict', message: /no longer one a plan can cover/u });
  });

  it('should word a terminal line as root on its passkey dialog', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [SUDO_LINE] });

    const stage = await staged(w, plan, { lines: [{ line: 0 }] });

    should(stage.codes).eql([]);
    should(stage.summary).eql([
      'Line 1: type the password of kirin · kirin on sudo@kirin-box; this gives the ferret root on kirin-box, 1 use',
    ]);
  });

  it('should show the owner the last second factor the daemon saw, the newest one', async () => {
    const w = world();
    await w.rules.load();
    const older = { value: 'code', observedAt: '2026-10-01T00:00:00.000Z', count: 1 } as const;
    const newer = { value: 'push', observedAt: '2026-10-20T00:00:00.000Z', count: 1 } as const;
    w.state.listing = {
      ...w.state.listing,
      signIns: w.state.listing.signIns.map(each =>
        each.id === SI.home
          ? ({
              ...each,
              observed: [
                { ...HISTORY, identity: '1111111111111111', secondFactor: newer },
                { ...HISTORY, identity: '2222222222222222', secondFactor: older },
                { ...HISTORY, at: 'elsewhere.example', identity: '3333333333333333', secondFactor: older },
              ],
            } as SignInSummary)
          : each,
      ),
    };

    const plan = await w.service.propose(SESSION, { lines: [{ ...WORK_LINE, signIn: SI.home }] });

    should(plan.lines[0]).match({ candidates: [{ signIn: SI.home, lastSecondFactor: newer }] });
  });

  it('should refuse a revoke of chosen lines on a plan still waiting, or of a line the owner did not allow', async () => {
    const w = world();
    await w.rules.load();
    const waiting = await w.service.propose(SESSION, { lines: [PASTE, PAGE_PASTE] });
    const answered = await w.service.propose(SESSION, { lines: [PASTE, PAGE_PASTE] });
    await allowed(w, answered, { lines: [{ line: 0 }] });

    const early = await refused(w.service.revoke(HOST, SESSION, waiting.id, [0]));
    const declined = await refused(w.service.revoke(HOST, SESSION, answered.id, [1]));

    should(early).match({ code: 'bad_request', message: /not answered yet/u });
    should(declined).match({ code: 'bad_request', message: /only a line you allowed/u });
    should(w.service.get(HOST, SESSION, answered.id).lines.map(line => line.state)).eql(['approved', 'declined']);
  });

  it('should name the sessions that hold a plan, for the daemon to ask whether each ended', async () => {
    const w = world();
    await w.rules.load();
    await w.service.propose(SESSION, { lines: [PASTE] });
    await w.service.propose('s2', { lines: [PASTE] });
    await w.service.propose('s2', { lines: [PAGE_PASTE] });

    should(w.service.sessions()).eql([SESSION, 's2']);
  });

  it('should refuse a new plan while three are in force for the session, raising no card', async () => {
    const w = world();
    await w.rules.load();
    for (let index = 0; index < 3; index += 1)
      await allowed(w, await w.service.propose(SESSION, { lines: [PASTE] }), { lines: [{ line: 0 }] });
    const cards = w.cards.length;

    const error = await refused(w.service.propose(SESSION, { lines: [PASTE] }));

    should(error).match({ code: 'capacity', message: /already in force/u });
    should(w.cards).have.length(cards);
  });

  it('should refuse an answer that would put a fourth plan in force, making nothing', async () => {
    const w = world();
    await w.rules.load();
    const [first, second, third] = [
      await w.service.propose(SESSION, { lines: [PASTE] }),
      await w.service.propose(SESSION, { lines: [PASTE] }),
      await w.service.propose(SESSION, { lines: [PASTE] }),
    ];
    for (const plan of [first, second]) await allowed(w, plan, { lines: [{ line: 0 }] });
    const fourth = await w.service.propose(SESSION, { lines: [PASTE] });
    await allowed(w, third, { lines: [{ line: 0 }] });
    const held = await staged(w, fourth, { lines: [{ line: 0 }] });

    const error = await refused(
      w.service.commit(PHONE, SESSION, fourth.id, held.stage, proofFor(w.service.boundSubjectOf(held.stage))),
    );

    should(error.code).equal('capacity');
    should(w.service.get(HOST, SESSION, fourth.id).state).equal('pending');
    should(w.rules.list(HOST)).have.length(3);
  });

  it('should let go of a waiting passkey stage when the plan is answered or revoked another way', async () => {
    const w = world();
    await w.rules.load();
    const answered = await w.service.propose(SESSION, { lines: [WORK_LINE, PASTE] });
    const revoked = await w.service.propose(SESSION, { lines: [WORK_LINE] });
    const first = await staged(w, answered, { lines: [{ line: 0 }] });
    const second = await staged(w, revoked, { lines: [{ line: 0 }] });

    // Declined while its stage waits: the decline answers the plan, and the stage goes with it.
    await w.service.stage(PHONE, SESSION, answered.id, { lines: [] });
    await w.service.revoke(PHONE, SESSION, revoked.id);

    should(w.service.viewStage(PHONE, SESSION, answered.id, first.stage).state).equal('denied');
    should(w.service.viewStage(PHONE, SESSION, revoked.id, second.stage).state).equal('denied');
    should([w.service.boundSubjectOf(first.stage), w.service.boundSubjectOf(second.stage)]).eql([undefined, undefined]);
  });
});

describe('boundSelection: the bytes a passkey is bound to', () => {
  it('should refuse a ticked sign-in line with no pins, or with pins of the wrong kind', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE, PASTE] });
    const approval = { lines: [{ line: 0 }, { line: 1 }] };
    const terminalKey = new Map([[0, { accountKey: KEYS.GITHUB_WORK as AccountKey, placeKeys: ['sudo@kirin-box'] }]]);

    const none = await refused(() => boundSelection(plan, approval, new Map()));
    const wrong = await refused(() => boundSelection(plan, approval, terminalKey));
    const right = boundSelection(
      plan,
      approval,
      new Map([[0, { accountKey: KEYS.GITHUB_WORK as AccountKey, placeKeys: ['github.com'] }]]),
    );

    should(none).match({ code: 'bad_request', message: /line 1: the line has no pins/u });
    should(wrong).match({ code: 'bad_request', message: /line 1: a page sign-in is pinned to web hosts only/u });
    should(right.lines.map(line => line.line)).eql([0, 1]);
  });
});

describe('TaskPlanService: secrev-1261', () => {
  it('should hold the caps when proposals arrive together: 7 at once raise 3 (L1)', async () => {
    const w = world();
    await w.rules.load();

    const settled = await Promise.allSettled(
      Array.from({ length: 7 }, async () => await w.service.propose(SESSION, { lines: [PASTE] })),
    );

    should(settled.filter(each => each.status === 'fulfilled')).have.length(3);
    should(settled.flatMap(each => (each.status === 'rejected' ? [(each.reason as SecureCopyError).code] : []))).eql([
      'capacity',
      'capacity',
      'capacity',
      'capacity',
    ]);
    should(w.cards).have.length(3);
    should(w.service.list(HOST, SESSION)).have.length(3);
  });

  it('should give a refused proposal its place and its count this hour back (L1)', async () => {
    const w = world();
    await w.rules.load();
    const listing = w.ports.accounts.listing;
    w.ports.accounts.listing = async () => {
      throw new Error('damaged');
    };
    for (let index = 0; index < TASK_PLAN_MAX_PROPOSALS_PER_HOUR; index += 1)
      should((await refused(w.service.propose(SESSION, { lines: [WORK_LINE] }))).code).equal('unavailable');
    w.ports.accounts.listing = listing;

    const kept = await Promise.all([
      w.service.propose(SESSION, { lines: [WORK_LINE] }),
      w.service.propose(SESSION, { lines: [PASTE] }),
      w.service.propose(SESSION, { lines: [PAGE_PASTE] }),
    ]);

    should(kept.map(plan => plan.state)).eql(['pending', 'pending', 'pending']);
  });

  it("should show only the machine's own stage as asked at the machine (L3)", async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE] });
    const fromPhone = await staged(w, plan, { lines: [{ line: 0 }] });

    const error = await refused(() => w.service.confirmInApp(PHONE, SESSION, plan.id, fromPhone.stage));

    should(error).match({ status: 404, code: 'stage_not_found' });
    should(w.service.get(HOST, SESSION, plan.id)).not.have.property('machineStage');
    should(w.service.viewStage(PHONE, SESSION, plan.id, fromPhone.stage).state).equal('waiting');
  });

  it('should answer a paste-only plan once when two commits of its stage arrive together', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [PASTE, PAGE_PASTE] });
    const held = await staged(w, plan, { lines: [{ line: 0 }] });
    const proof = proofFor(w.service.boundSubjectOf(held.stage));

    const [first, second] = await Promise.allSettled([
      w.service.commit(PHONE, SESSION, plan.id, held.stage, proof),
      w.service.commit(PHONE, SESSION, plan.id, held.stage, proof),
    ]);

    should(first.status).equal('fulfilled');
    should(second.status).equal('rejected');
    should(w.rules.list(HOST)).have.length(1);
  });

  it('should decline the whole plan, sign-in lines included, when the paste-plan route ticks nothing', async () => {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [WORK_LINE, PASTE] });

    const settled = await w.service.approveCopyItems(HOST, SESSION, plan.id, []);

    should(settled).match({ state: 'declined', approved: [] });
    should(w.service.get(HOST, SESSION, plan.id).lines.map(line => line.state)).eql(['declined', 'declined']);
  });
});

describe('TaskPlanService: the card names no account (secrev-1261 L4)', () => {
  it('I215 I206 should leave every account label and username out of the sign-in-approval ask a terminal-only device or the ferret reads', async () => {
    const store = new StubAsksV2Store();
    const asks = store.view('accounts');
    const w = world();
    await w.rules.load();
    const service = new TaskPlanService({ ...w.ports, agenda: new TaskPlanAsksAdapter(new SignInApprovalAsks(asks)) });

    await service.propose(SESSION, { lines: [WORK_LINE, SITE_LINE, SUDO_LINE, PASTE] });
    const raised = [...store.asks.values()].map(each => each.full);
    should(raised).have.length(1);
    should(raised[0]).match({ raisedBy: 'daemon', from: SESSION });
    should(raised[0]?.raiseKey).startWith('accounts.task-plan:');
    const card = JSON.stringify(raised);

    for (const name of ['GitHub work', 'GitHub home', 'kirin-work', 'kirinnee', 'GITHUB_WORK', 'GITHUB_HOME', 'KIRIN'])
      should(card).not.containEql(name);
    should(card).containEql('the saved account on github.com');
    should(card).containEql('one of 2 saved accounts');
    should(card).containEql('the saved account on sudo@kirin-box');
  });
});

describe('TaskPlanService: what a fill writes back (R3a-4)', () => {
  async function approved(uses = 2) {
    const w = world();
    await w.rules.load();
    const plan = await w.service.propose(SESSION, { lines: [{ ...WORK_LINE, uses }] });
    const stage = await staged(w, plan, { lines: [{ line: 0 }] });
    await w.service.commit(PHONE, SESSION, plan.id, stage.stage, proofFor(w.service.boundSubjectOf(stage.stage)));
    return { w, plan };
  }

  it('should spend one use per fill, say when, and mark the line used up at none', async () => {
    const { w, plan } = await approved(2);
    w.service.lineUsed(plan.id, 0, Date.parse('2026-11-01T12:05:00.000Z'));
    should(w.service.get(HOST, SESSION, plan.id).lines[0]).match({
      state: 'approved',
      approved: { remaining: 1, lastUsedAt: '2026-11-01T12:05:00.000Z' },
    });
    w.service.lineUsed(plan.id, 0, Date.parse('2026-11-01T12:06:00.000Z'));
    should(w.service.get(HOST, SESSION, plan.id).lines[0]).match({ state: 'used-up', approved: { remaining: 0 } });
    should(w.service.approvedSignIns(SESSION)).eql([]);
    should(w.service.signInLines(SESSION)).match([{ line: 0, state: 'used-up', remaining: 0 }]);
    // A line with nothing left spends nothing more.
    w.service.lineUsed(plan.id, 0, Date.parse('2026-11-01T12:07:00.000Z'));
    should(w.service.get(HOST, SESSION, plan.id).lines[0]).match({ approved: { remaining: 0 } });
  });

  it('should stop a line with its reason, record it, and keep it out of the lines in force for good', async () => {
    const { w, plan } = await approved(2);
    await w.service.lineStopped(plan.id, 0, 'form-changed');
    should(w.service.get(HOST, SESSION, plan.id).lines[0]).match({ state: 'stopped', because: 'form-changed' });
    should(w.service.approvedSignIns(SESSION)).eql([]);
    should(w.service.signInLines(SESSION)).match([{ line: 0, state: 'stopped', because: 'form-changed' }]);
    should(w.service.signInLineHeld(plan.id, 0)).be.true();
    w.service.lineUsed(plan.id, 0, Date.parse('2026-11-01T12:05:00.000Z'));
    should(w.service.get(HOST, SESSION, plan.id).lines[0]?.state).equal('stopped');
    should(
      w.audits.filter(entry => entry.detail?.action === 'task-plan-line-stopped').map(entry => entry.detail),
    ).match([{ line: 1, because: 'form-changed' }]);
  });

  it("should fail closed when a write back can't be recorded: the line is matched no more, and it is recorded", async () => {
    const used = await approved(2);
    // An instant no record can hold: the use can't be written, so the line is let go rather than left in force.
    used.w.service.lineUsed(used.plan.id, 0, Number.NaN);
    should(used.w.service.signInLineHeld(used.plan.id, 0)).be.false();
    should(used.w.service.signInLines(SESSION)).eql([]);

    const stopped = await approved(2);
    // A reason the record refuses: the stop can't be written, so the line is let go all the same.
    await stopped.w.service.lineStopped(stopped.plan.id, 0, 'not-a-reason' as never);
    should(stopped.w.service.signInLineHeld(stopped.plan.id, 0)).be.false();
    should(stopped.w.service.signInLines(SESSION)).eql([]);
    for (const w of [used.w, stopped.w])
      should(
        w.audits.filter(entry => entry.detail?.action === 'task-plan-line-failed').map(entry => entry.detail),
      ).match([{ line: 1 }]);
  });

  it('should hold no line once the plan ends', async () => {
    const { w, plan } = await approved(2);
    await w.service.revoke(PHONE, SESSION, plan.id);
    should(w.service.signInLineHeld(plan.id, 0)).be.false();
    should(w.service.signInLines(SESSION)).eql([]);
  });
});

describe('TaskPlanService: a sign-in plan is a one-off request (E7a)', () => {
  const planKey = (id: string) => `accounts.task-plan:${id}`;
  const open = async (asks: AsksApiV2, key: string) => (await asks.find({ key, state: ['open'], limit: 1 })).rows[0];

  it('should give a plan its own small topic and close it with the plan, and after a restart close what no plan holds', async () => {
    const store = new StubAsksV2Store();
    const asks = withOneOff(store.view('accounts'));
    const w = world();
    await w.rules.load();
    const first = new TaskPlanService({ ...w.ports, agenda: new TaskPlanAsksAdapter(new SignInApprovalAsks(asks)) });
    const ended = await first.propose(SESSION, { lines: [WORK_LINE] });
    const kept = await first.propose(SESSION, { lines: [SITE_LINE] });
    const one = (id: string) => open(asks, oneOffKey(planKey(id)));
    should(await one(ended.id)).not.be.undefined();
    should(await one(kept.id)).not.be.undefined();

    // the plan ends: its ask and its request close together
    await first.revoke(HOST, SESSION, ended.id);
    should(await open(asks, planKey(ended.id))).be.undefined();
    should(await one(ended.id)).be.undefined();

    // a restart: plans live in memory, so the one still open belongs to a plan that is gone
    const restarted = new TaskPlanService({
      ...w.ports,
      agenda: new TaskPlanAsksAdapter(new SignInApprovalAsks(asks)),
    });
    await restarted.restore();
    should(await open(asks, planKey(kept.id))).be.undefined();
    should(await one(kept.id)).be.undefined();
  });

  it('should leave a plan proposed while the restart is still listing, and close only the plan of the daemon that stopped', async () => {
    // Held AFTER the listing read (a stale list that lacks the new plan) and BEFORE it reads (a list that holds the new plan): the new
    // plan stays either way, because the sweep asks the service at close time, and the adapter keeps a request this process raised.
    for (const holdAfterRead of [true, false]) {
      const store = new StubAsksV2Store();
      const asks = withOneOff(store.view('accounts'));
      const w = world();
      await w.rules.load();
      const before = new TaskPlanService({ ...w.ports, agenda: new TaskPlanAsksAdapter(new SignInApprovalAsks(asks)) });
      const gone = await before.propose(SESSION, { lines: [WORK_LINE] });

      // the daemon restarts: its listing of what is open is held up while a ferret proposes a plan
      let release = (): void => undefined;
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      let first = true;
      const slow = {
        ...asks,
        raise: asks.raise.bind(asks),
        show: asks.show.bind(asks),
        close: asks.close.bind(asks),
        oneOff: asks.oneOff as NonNullable<AsksApiV2['oneOff']>,
        find: async (query: Parameters<AsksApiV2['find']>[0]) => {
          if (query.keyPrefix === undefined || !first) return await asks.find(query);
          first = false;
          if (!holdAfterRead) await held;
          const page = await asks.find(query);
          if (holdAfterRead) await held;
          return page;
        },
      };
      const after = new TaskPlanService({ ...w.ports, agenda: new TaskPlanAsksAdapter(new SignInApprovalAsks(slow)) });
      const restoring = after.restore();
      const live = await after.propose(SESSION, { lines: [SITE_LINE] });
      release();
      await restoring;

      should(await open(asks, planKey(live.id))).not.be.undefined();
      should(await open(asks, oneOffKey(planKey(live.id)))).not.be.undefined();
      should(await open(asks, planKey(gone.id))).be.undefined();
      should(await open(asks, oneOffKey(planKey(gone.id)))).be.undefined();
      // the plan ends: its request closes with it, and a later restart finds nothing of it
      await after.revoke(HOST, SESSION, live.id);
      should(await open(asks, planKey(live.id))).be.undefined();
      should(await open(asks, oneOffKey(planKey(live.id)))).be.undefined();
    }
  });

  it('should find a plan request by its request when its ask is already closed, and swallow what cannot be closed', async () => {
    const store = new StubAsksV2Store();
    const asks = withOneOff(store.view('accounts'));
    const w = world();
    await w.rules.load();
    const service = new TaskPlanService({ ...w.ports, agenda: new TaskPlanAsksAdapter(new SignInApprovalAsks(asks)) });
    const plan = await service.propose(SESSION, { lines: [WORK_LINE] });
    const ask = await open(asks, planKey(plan.id));
    await asks.close(ask?.id as never, { reason: 'dismissed' }, { requestId: 'dismiss-plan-ask' });
    const restarted = new TaskPlanService({
      ...w.ports,
      agenda: new TaskPlanAsksAdapter(new SignInApprovalAsks(asks)),
    });
    await restarted.restore();
    should(await open(asks, oneOffKey(planKey(plan.id)))).be.undefined();

    // a port with no way to list, and one that fails to close, restore without error; one whose sweep fails throws, so the job host retries it
    const none = new TaskPlanService({
      ...w.ports,
      agenda: { raise: w.ports.agenda.raise, close: async () => undefined },
    });
    await none.restore();
    const failing = new TaskPlanService({
      ...w.ports,
      agenda: {
        raise: w.ports.agenda.raise,
        close: () => Promise.reject(new Error('gone')),
        sweep: async () => undefined,
      },
    });
    await failing.restore();
    const broken = new TaskPlanService({
      ...w.ports,
      agenda: {
        raise: w.ports.agenda.raise,
        close: async () => undefined,
        sweep: () => Promise.reject(new Error('down')),
      },
    });
    await should(broken.restore()).be.rejectedWith('down');
  });

  it('should close a plan request as source-gone when the plan did not survive a restart', async () => {
    const { asks, closed } = (() => {
      const store = new StubAsksV2Store();
      const view = withOneOff(store.view('accounts'));
      const closes: string[] = [];
      return {
        asks: {
          raise: view.raise.bind(view),
          find: view.find.bind(view),
          show: view.show.bind(view),
          oneOff: view.oneOff as NonNullable<AsksApiV2['oneOff']>,
          close: async (...args: Parameters<typeof view.close>) => {
            closes.push(args[1].reason);
            await view.close(...args);
          },
        },
        closed: closes,
      };
    })();
    const adapter = new TaskPlanAsksAdapter(new SignInApprovalAsks(asks));
    const raised = await adapter.raise(SESSION, {
      planId: 'b'.repeat(32),
      pastes: false,
      ask: 'Approve?',
      context: 'c',
      howToResolve: 'h',
      expiresAt: '2026-11-01T14:00:00.000Z',
    });
    if (!raised.ok) throw new Error('not raised');
    await adapter.close(SESSION, raised.id, TASK_PLAN_RESTART_NOTE);
    should(closed).eql(['source-gone', 'source-gone']);
  });
});

describe('TaskPlanService: text cut at a limit never splits a character', () => {
  const EMOJI = '😀';
  const withRedact = (w: ReturnType<typeof world>, redact: (text: string) => string) =>
    new TaskPlanService({ ...w.ports, redact: async text => redact(text) });

  it('keeps a reason that ends exactly on 140 units and cuts one past it before the emoji, never inside it', async () => {
    const w = world();
    await w.rules.load();
    const fits = `${'a'.repeat(138)}${EMOJI}`;
    const over = `${'a'.repeat(138)}${EMOJI}b`;
    should(fits).have.length(140);
    const kept = await withRedact(w, () => fits).propose(SESSION, { lines: [PASTE] });
    const cut = await withRedact(w, () => over).propose(SESSION, { lines: [PASTE] });
    should(kept.lines[0]?.why).equal(fits);
    should(cut.lines[0]?.why).equal(`${'a'.repeat(138)}…`);
    should(cut.lines[0]?.why.isWellFormed()).equal(true);
  });
});
