import { describe, it } from 'bun:test';
import {
  type AccountId,
  type AccountKey,
  SIGN_IN_SWITCH_LIFETIME_SECONDS,
  signInRuleEffective,
} from '../../../../contract/routes/index.ts';
import should from 'should';
import { type GrantSighting, matchSignInGrant } from '../../../../daemon/lib/sign-in-grants/matcher.ts';
import { SignInGrantLedger } from '../../../../daemon/lib/sign-in-grants/ledger.ts';
import { RuleSignInGrants } from '../../../../daemon/lib/sign-in-grants/rules.ts';
import { SignInRuleError } from '../../../../daemon/lib/sign-in-rules/index.ts';
import { identityOf, type InputRequestField } from '../../../../daemon/lib/vault-inputs.ts';
import type { InputTargetFacts } from '@ferretry/core-vault/contract';
import {
  account,
  approved,
  deviceOwner,
  DEVICE,
  evidenceFor,
  GITHUB,
  KEY,
  listing,
  MemoryRuleStore,
  NOW,
  SUDO,
  signIn,
  T,
  tappedFact,
  totpKey,
  USERNAME,
  type World,
  world,
} from './support.ts';

/**
 * THE ACCOUNT SWITCH'S RULE, CHECK BY CHECK (W1-12; docs/input-requests.md "The account switch"). "Use automatically" is
 * one page rule the daemon builds from the account, approved with its one passkey and read by the SAME grant source and
 * matcher every fill goes through. Each check the owner kept (17 Dec) has a case here, driven through the switch path:
 * the real rule service, `RuleSignInGrants` with its switch gate, and `matchSignInGrant`.
 */

const ACCOUNT = 'GITHUB_WORK' as AccountId;
const SESSION = 'mvv6b4qw-49d0158d';
const HOST = 'github.com';
const HOUR = 3_600_000;
const DAY = 86_400_000;

type PageFacts = Extract<InputTargetFacts, { readonly kind: 'page' }>;
const box = { x: 0, y: 0, w: 100, h: 30 };
const field = (id: string, frameOrigin = 'https://github.com'): PageFacts['fields'][number] => ({
  fieldId: id,
  frameOrigin,
  frameId: 'main',
  backendNodeId: id === 'pass' ? 12 : 11,
  field: { tag: 'input', ...(id === 'pass' ? { type: 'password', name: 'password' } : { type: 'text' }) },
  box,
  visible: true,
});
const page = (frameOrigin?: string): PageFacts => ({
  kind: 'page',
  pageId: 'p1',
  origin: 'https://github.com',
  secure: true,
  navigationId: 'n1',
  fields: [field('user', frameOrigin), field('pass', frameOrigin)],
});
const FIELDS: InputRequestField[] = [
  { id: 'user', label: 'Username', sensitivity: 'plain' },
  { id: 'pass', label: 'Password', sensitivity: 'secret' },
];
/** The form the owner's taps have history with: the one these facts describe. */
const FORM = identityOf(page(), HOST) as string;

/** The listing the world has, with GitHub's tapped history on THIS form, and the account's one password page sign-in. */
const withHistory = () => {
  const base = listing();
  return {
    ...base,
    signIns: base.signIns
      .filter(each => each.id === GITHUB || each.id === SUDO)
      .map(each => (each.id === GITHUB ? signIn({ observed: [tappedFact(HOST, 2, FORM)] }) : each)),
  };
};

/** Turns the switch on for GITHUB_WORK exactly as the app does: the daemon stages, one passkey, one commit. */
async function turnedOn(w: World) {
  const staged = await w.service.stageForAccount(deviceOwner(), ACCOUNT);
  const challenge = w.service.challengeOf(staged.stage, DEVICE);
  if (challenge === undefined) throw new Error('no challenge for the approving device');
  const view = await w.service.commit(deviceOwner(), staged.stage, expected =>
    Buffer.from(expected).equals(Buffer.from(challenge)) ? evidenceFor(challenge) : undefined,
  );
  return { staged, view };
}

function sourceOf(w: World, options: { auto?: () => boolean; ledger?: SignInGrantLedger } = {}) {
  const ledger = options.ledger ?? new SignInGrantLedger();
  const source = new RuleSignInGrants({
    rules: w.service,
    ledger,
    keys: async () => KEY as AccountKey,
    switchAuto: options.auto ?? (() => w.service.switchState(ACCOUNT)?.kind === 'auto'),
    terminal: () => true,
    stampedProject: async () => undefined,
    clock: { now: () => w.clock.now },
  });
  return { source, ledger };
}

const seen = (w: World, source: RuleSignInGrants, over: Partial<GrantSighting> = {}): GrantSighting => ({
  sessionId: SESSION,
  facts: page(),
  matchKey: HOST,
  fields: FIELDS,
  listing: w.state.listing,
  keys: new Map([[ACCOUNT, KEY as AccountKey]]),
  scripted: false,
  scriptedOrigins: source.scriptedOrigins(),
  now: w.clock.now,
  ...over,
});

/** What the matcher says of the switch's grant now: `filled`, or the check that missed. */
const verdict = (w: World, source: RuleSignInGrants, over: Partial<GrantSighting> = {}): string => {
  const [grant] = source.of(SESSION);
  if (grant === undefined) return 'no grant';
  const match = matchSignInGrant(grant, seen(w, source, over), new Map());
  return match.ok ? 'filled' : match.reason;
};

describe('the switch turns on ONE page rule, built by the daemon, with ONE passkey', () => {
  it('should stage the account’s rule from the account alone: username and password, every ferret, no fixed end', async () => {
    const w = await world({ listing: withHistory() });
    const staged = await w.service.stageForAccount(deviceOwner(), ACCOUNT);
    const { view } = await turnedOn(w);
    should(view).match({ signIn: GITHUB, revision: 1 });
    should(staged.fields).eql(['username', 'password']);
    should(staged.scope).eql({ kind: 'any' });
    const record = w.store.document?.rules[0];
    should(Date.parse(record?.body.expiresAt ?? '') - Date.parse(record?.body.createdAt ?? '')).equal(
      SIGN_IN_SWITCH_LIFETIME_SECONDS * 1_000,
    );
    should(record?.body.pins).match({ account: ACCOUNT, username: USERNAME, placeKeys: [HOST] });
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'auto', codes: false });
  });

  const seeded = async () => {
    const base = withHistory();
    return await world({
      listing: {
        ...base,
        accounts: [account({ factors: [totpKey('tf_000000000001', T)] }), ...base.accounts.slice(1)],
      },
    });
  };

  it('should type a code only when the owner chose "codes made here" at stage time (and a seed exists), pinning that key', async () => {
    const w = await seeded();
    const staged = await w.service.stageForAccount(deviceOwner(), ACCOUNT, undefined, true);
    should(staged.fields).eql(['username', 'password', 'totp']);
    const challenge = w.service.challengeOf(staged.stage, DEVICE);
    if (challenge === undefined) throw new Error('no challenge');
    // ONE passkey, bound to the bytes that already contain the code: no second act.
    const view = await w.service.commit(deviceOwner(), staged.stage, () => evidenceFor(challenge));
    should(view.totp).be.true();
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'auto', codes: true });
  });

  it('should NOT type a code by default, even with a seed: the rule is username and password until the owner chooses', async () => {
    const w = await seeded();
    const staged = await w.service.stageForAccount(deviceOwner(), ACCOUNT);
    should(staged.fields).eql(['username', 'password']);
    const { view } = await turnedOn(w);
    should(view.totp).be.false();
  });

  it('should refuse codes with no seed (409 no-seed) and stage nothing', async () => {
    const w = await world({ listing: withHistory() });
    const refused = await w.service
      .stageForAccount(deviceOwner(), ACCOUNT, undefined, true)
      .catch((error: unknown) => error);
    should(refused).be.instanceOf(SignInRuleError);
    should(refused).match({ status: 409, code: 'no-seed' });
  });

  it('should drop the code with no passkey when "codes made here" is turned off, and then read it off', async () => {
    const w = await seeded();
    const staged = await w.service.stageForAccount(deviceOwner(), ACCOUNT, undefined, true);
    const challenge = w.service.challengeOf(staged.stage, DEVICE);
    if (challenge === undefined) throw new Error('no challenge');
    await w.service.commit(deviceOwner(), staged.stage, () => evidenceFor(challenge));
    const narrowed = await w.service.dropSwitchCodes(deviceOwner(), ACCOUNT);
    should(narrowed.totp).be.false();
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'auto', codes: false });
  });

  const codesOn = async (w: World) => {
    const staged = await w.service.stageForAccount(deviceOwner(), ACCOUNT, undefined, true);
    const challenge = w.service.challengeOf(staged.stage, DEVICE);
    if (challenge === undefined) throw new Error('no challenge');
    await w.service.commit(deviceOwner(), staged.stage, () => evidenceFor(challenge));
  };

  it('should keep codes off after a restart: the off decision is durable state beside the rule, not only an overlay', async () => {
    const w = await seeded();
    await codesOn(w);
    await w.service.dropSwitchCodes(deviceOwner(), ACCOUNT);
    should(w.store.document?.codesOff).eql([{ id: w.store.document?.rules[0]?.body.id, revision: 1 }]);
    const restarted = await world({ store: w.store, listing: w.state.listing });
    should(restarted.service.switchState(ACCOUNT)).eql({ kind: 'auto', codes: false });
  });

  it('should hold a rule whose off decision was edited away, keep codes off, and resume only on a fresh approval', async () => {
    const w = await seeded();
    await codesOn(w);
    await w.service.dropSwitchCodes(deviceOwner(), ACCOUNT);
    // A hand edit clears the overlay so the signed rule would type the code again.
    const document = structuredClone(w.store.document);
    if (document === undefined) throw new Error('no document');
    delete document.rules[0]?.narrowed;
    w.store.document = document;
    const restarted = await world({ store: w.store, listing: w.state.listing });
    should(restarted.service.switchState(ACCOUNT)).eql({ kind: 'paused', because: 'proof-invalid' });
    should(restarted.store.document?.rules[0]?.suspended?.because).equal('proof-invalid');
    // Resuming is a new approval (revision 2), and the old off decision is gone with the old revision.
    await codesOn(restarted);
    should(restarted.service.switchState(ACCOUNT)).eql({ kind: 'auto', codes: true });
    should(restarted.store.document?.codesOff).be.undefined();
    should(restarted.store.document?.rules[0]?.body.revision).equal(2);
  });

  it('should read a stored rule without the explicit codes opt-in as codes off, whatever field list it was signed with', async () => {
    const w = await seeded();
    await codesOn(w);
    const document = structuredClone(w.store.document);
    if (document === undefined) throw new Error('no document');
    // An earlier rule: signed with the code in its fields but no `codes` choice. Re-sign it as the old bytes would be.
    const record = document.rules[0];
    if (record === undefined) throw new Error('no rule');
    delete record.body.codes;
    w.store.document = document;
    const restarted = await world({ store: w.store, listing: w.state.listing });
    // The changed bytes no longer match the proof, so it is held; the reading is codes off either way (no hold machinery needed).
    should(signInRuleEffective(record, NOW).fields).eql(['username', 'password']);
    should(restarted.service.switchState(ACCOUNT)).not.match({ codes: true });
  });

  it('should say there is nothing to narrow when Use automatically is not on', async () => {
    const w = await seeded();
    const refused = await w.service.dropSwitchCodes(deviceOwner(), ACCOUNT).catch((error: unknown) => error);
    should(refused).match({ status: 409, code: 'no-rule' });
  });

  it('should need no hand sign-ins (W1-12c): an untapped sign-in is offered, its rule pins no form, and its first form asks', async () => {
    const base = withHistory();
    const w = await world({
      listing: { ...base, signIns: base.signIns.map(each => (each.id === GITHUB ? signIn({ observed: [] }) : each)) },
    });
    const { staged } = await turnedOn(w);
    should(w.store.document?.rules[0]?.body.pins.identities).eql([]);
    should(staged.fields).eql(['username', 'password']);
    const { source } = sourceOf(w);
    should(verdict(w, source)).equal('form-unseen');
  });

  it('should fill the first form once the owner said yes to its picture, and never ask about it again (W1-12c)', async () => {
    const base = withHistory();
    const yes = (shown: string[]) => ({
      ...base,
      signIns: base.signIns.map(each =>
        each.id === GITHUB
          ? signIn({
              observed: [
                { at: HOST, surface: 'page', identity: '1111111111111111', since: '2026-12-01T00:00:00.000Z', shown },
              ],
            })
          : each,
      ),
    });
    const w = await world({ listing: yes([]) });
    await turnedOn(w);
    const { source } = sourceOf(w);
    should(verdict(w, source)).equal('form-unseen');
    // The daemon keeps the form as seen beside the sign-in's facts; the rule's signed bytes are untouched.
    w.state.listing = yes([FORM]) as never;
    should(verdict(w, source)).equal('filled');
    should(verdict(w, source)).equal('filled');
  });

  it('should refuse an account with no website sign-in, one with two, and a rule already in force', async () => {
    const none = await world({ listing: withHistory() });
    const sudo = await none.service
      .stageForAccount(deviceOwner(), 'SUDO' as AccountId)
      .catch((error: unknown) => error);
    should(sudo).be.instanceOf(SignInRuleError);
    const base = withHistory();
    const two = await world({
      listing: {
        ...base,
        signIns: [
          ...base.signIns,
          signIn({
            id: 'si_00000000000000b1' as never,
            place: { kind: 'site', domains: ['gist.github.com'], match: [] },
          }),
        ],
      },
    });
    should(await two.service.stageForAccount(deviceOwner(), ACCOUNT).catch((error: unknown) => error)).be.instanceOf(
      SignInRuleError,
    );
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    should(await w.service.stageForAccount(deviceOwner(), ACCOUNT).catch((error: unknown) => error)).be.instanceOf(
      SignInRuleError,
    );
  });

  it('should approve a paused switch again as the next revision (one new passkey), and read auto again', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    await w.service.suspend(w.store.document?.rules[0]?.body.id as never, 'factor-changed');
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'paused', because: 'factor-changed' });
    const { view } = await turnedOn(w);
    should(view.revision).equal(2);
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'auto', codes: false });
  });
});

describe('the pins: the account, the exact host, the projects, the form (switch path)', () => {
  it('should fill at the pinned exact host, and nowhere else (not a subdomain)', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    const { source } = sourceOf(w);
    should(verdict(w, source)).equal('filled');
    should(verdict(w, source, { matchKey: 'gist.github.com' })).equal('not-here');
    should(verdict(w, source, { matchKey: 'github.com.evil.example' })).equal('not-here');
  });

  it('should fill only a form the sign-in has history with, and ask on any other password form', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    const { source } = sourceOf(w);
    const other = {
      ...page(),
      fields: [field('user'), { ...field('pass'), field: { tag: 'input', type: 'password', name: 'new-password' } }],
    } as PageFacts;
    // A rule asks once on the picture instead of suspending (W1-12c): the rule stays in force.
    should(verdict(w, source, { facts: other })).equal('form-unseen');
    should(source.of(SESSION)).have.length(1);
  });

  it('should cover every ferret, or only the sessions stamped with one project when the scope says so', async () => {
    const w = await world({ listing: withHistory() });
    const staged = await w.service.stageForAccount(deviceOwner(), ACCOUNT, {
      kind: 'project',
      project: '0b4cbd4a-6f1c-4d3c-9d55-2a3f5f1c9e01',
    });
    should(staged.scope).eql({ kind: 'project', project: '0b4cbd4a-6f1c-4d3c-9d55-2a3f5f1c9e01' });
  });

  it('should offer a page rule to fills only while the switch reads Use automatically; Ask first and Never fill nothing', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    should(sourceOf(w, { auto: () => true }).source.of(SESSION)).have.length(1);
    should(sourceOf(w, { auto: () => false }).source.of(SESSION)).have.length(0);
    const down = sourceOf(w, { auto: () => false }).source;
    const [grant] = sourceOf(w, { auto: () => true }).source.of(SESSION);
    should(
      grant && down.holds(grant, { sessionId: SESSION, roles: ['username', 'password'], project: undefined, now: NOW }),
    ).be.false();
  });

  it('should leave a terminal rule (sudo, su, doas) alone whatever the switch says: it is no switch’s', async () => {
    const w = await world({ listing: withHistory() });
    await approved(w, { signIn: SUDO, fields: ['password'] });
    const { source } = sourceOf(w, { auto: () => false });
    should(source.of(SESSION).map(grant => grant.surface)).eql(['terminal']);
  });

  it('should end the account’s page rule when the switch is turned down, and only that one', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    await approved(w, { signIn: SUDO, fields: ['password'] });
    await w.service.retireSwitch(ACCOUNT);
    should(w.store.document?.rules.map(rule => rule.body.surface)).eql(['terminal']);
    should(w.service.switchState(ACCOUNT)).be.undefined();
  });
});

describe('the pause rules: each reads as Ask first and says why (switch path)', () => {
  const drift = async (change: (w: World) => void, because: string) => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    const { source } = sourceOf(w);
    should(verdict(w, source)).equal('filled');
    change(w);
    await w.service.accountsChanged(w.state.listing);
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'paused', because });
    should(sourceOf(w).source.of(SESSION)).have.length(0);
  };

  it('should pause when the host list changes', async () => {
    await drift(w => {
      w.state.listing = {
        ...w.state.listing,
        signIns: w.state.listing.signIns.map(each =>
          each.id === GITHUB
            ? signIn({
                place: { kind: 'site', domains: ['github.com', 'gist.github.com'], match: [] },
                observed: each.observed,
              })
            : each,
        ),
      };
    }, 'place-changed');
  });

  it('should pause when the sign-in form changes (the form the owner tapped is gone)', async () => {
    await drift(w => {
      w.state.listing = {
        ...w.state.listing,
        signIns: w.state.listing.signIns.map(each =>
          each.id === GITHUB ? signIn({ observed: [tappedFact(HOST, 2, 'ffffffffffffffff')] }) : each,
        ),
      };
    }, 'form-changed');
  });

  it('should pause when the 2FA keys change', async () => {
    await drift(w => {
      w.state.listing = {
        ...w.state.listing,
        accounts: w.state.listing.accounts.map(each =>
          each.id === ACCOUNT ? account({ factors: [totpKey('tf_000000000009', T)] }) : each,
        ),
      };
    }, 'factor-changed');
  });

  it('should pause when the account is renamed or its sign-in moved to another account (a merge)', async () => {
    await drift(w => {
      w.state.listing = {
        ...w.state.listing,
        accounts: w.state.listing.accounts.map(each =>
          each.id === ACCOUNT ? account({ username: 'someone-else' }) : each,
        ),
      };
    }, 'account-changed');
    await drift(w => {
      w.state.listing = {
        ...w.state.listing,
        keys: new Map([...w.state.listing.keys, [ACCOUNT, `L${'Z'.repeat(24)}`]]),
      };
    }, 'account-changed');
  });

  it('should pause after 60 days unused, at the next fill and at the next sweep, and not before', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    const { source } = sourceOf(w);
    const [grant] = source.of(SESSION);
    w.clock.now = NOW + 59 * DAY;
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'auto', codes: false });
    should(await w.service.fillCheck(grant?.rule?.id as never, 1)).equal('ok');
    // A use resets the clock: 60 days from the LAST fill, not from approval.
    await w.service.used(grant?.rule?.id as never, 1, SESSION);
    w.clock.now = NOW + 118 * DAY;
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'auto', codes: false });
    w.clock.now = NOW + 59 * DAY + 60 * DAY;
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'paused', because: 'unused' });
    should(await w.service.fillCheck(grant?.rule?.id as never, 1)).equal('unused');
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'paused', because: 'unused' });
    should(w.store.document?.rules[0]?.suspended?.because).equal('unused');
  });

  it('should pause by sweep too, so a switch nobody tried is paused on disk', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    w.clock.now = NOW + 61 * DAY;
    await w.service.sweepRules();
    should(w.store.document?.rules[0]?.suspended?.because).equal('unused');
  });

  it('should pause every switch a revoked phone’s passkey turned on', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    await w.service.forgetDevice(DEVICE);
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'paused', because: 'passkey-removed' });
    should(sourceOf(w).source.of(SESSION)).have.length(0);
  });
});

describe('the passkey is bound to the exact bytes (switch path)', () => {
  it('should refuse to fill a switch rule whose stored bytes were edited (a widened host list)', async () => {
    const store = new MemoryRuleStore();
    const first = await world({ store, listing: withHistory() });
    await turnedOn(first);
    const document = structuredClone(store.document);
    if (document === undefined) throw new Error('nothing was written');
    const body = document.rules[0]?.body;
    if (body === undefined) throw new Error('no rule');
    body.pins.placeKeys = [HOST, 'evil.example'];
    store.document = document;
    const reread = await world({ store, listing: withHistory() });
    const record = reread.service.fillable()[0];
    should(await reread.service.fillCheck(record?.body.id as never, 1)).not.equal('ok');
    should(reread.service.switchState(ACCOUNT)).match({ kind: 'paused' });
  });

  it('should hold a switch rule’s fill only while its passkey proof was checked, and stop the moment the passkey is gone', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    const { source } = sourceOf(w);
    const [grant] = source.of(SESSION);
    if (grant === undefined) throw new Error('no grant');
    const at = { sessionId: SESSION, roles: ['username', 'password'] as const, project: undefined, now: NOW };
    await w.service.passkeysChanged();
    should(source.holds(grant, at)).be.true();
    should(await source.verify(grant)).eql({ ok: true });
    w.proofs.held.clear();
    await w.service.passkeysChanged();
    should(source.holds(grant, at)).be.false();
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'paused', because: 'passkey-removed' });
  });
});

describe('frame origin, script and rate: the checks every switch fill passes (switch path)', () => {
  it('should refuse a field whose frame is not the page’s own origin', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    const { source } = sourceOf(w);
    should(verdict(w, source, { facts: page('https://evil.example') })).equal('frame');
  });

  it('should refuse once ANY script ran on that host (any session), and fill nothing while an agent script runs', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    const { source } = sourceOf(w);
    await w.service.fillCheck(w.service.fillable()[0]?.body.id as never, 1);
    const [grant] = source.of(SESSION);
    const at = { sessionId: SESSION, roles: ['username', 'password'] as const, project: undefined, now: NOW };
    const done = source.running();
    should(grant && source.holds(grant, at)).be.false();
    done();
    source.scriptedOn(HOST);
    should(verdict(w, source)).equal('scripted-origin');
    should(grant && source.holds(grant, at)).be.false();
    await new Promise(resolve => setTimeout(resolve, 5));
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'paused', because: 'scripted-origin' });
  });

  it('should let one sign-in fill 10 times an hour and refuse the 11th, then fill again after the hour', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    const { source, ledger } = sourceOf(w);
    const [grant] = source.of(SESSION);
    if (grant === undefined) throw new Error('no grant');
    const reserve = () => ledger.reserve(grant, SESSION, ['password'], 'password', w.clock.now);
    for (let fill = 0; fill < 10; fill += 1) {
      const held = reserve();
      if (typeof held === 'string') throw new Error(`fill ${String(fill)} refused: ${held}`);
      ledger.spent(held, FORM);
    }
    should(reserve()).equal('rate');
    w.clock.now += HOUR + 1;
    should(typeof reserve()).equal('object');
  });

  it('should let one session make 30 fills an hour across sign-ins, and refuse the 31st', async () => {
    const ledger = new SignInGrantLedger();
    const sessionFills = (count: number) => {
      for (let each = 0; each < count; each += 1) {
        const signInId = `si_${String(each % 3).padStart(16, '0')}` as never;
        const held = ledger.reserve(
          { id: `g${String(each % 3)}`, signIn: signInId, remaining: Number.POSITIVE_INFINITY },
          SESSION,
          ['password'],
          'password',
          NOW,
        );
        if (typeof held === 'string') return held;
        ledger.spent(held, FORM);
      }
      return 'ok';
    };
    should(sessionFills(30)).equal('ok');
    should(sessionFills(1)).equal('rate');
  });
});

describe('the code join (switch path)', () => {
  it('should type a code only as the next step of the password this switch typed, never alone', async () => {
    const base = withHistory();
    const w = await world({
      listing: {
        ...base,
        accounts: [account({ factors: [totpKey('tf_000000000001', T)] }), ...base.accounts.slice(1)],
      },
    });
    const staged = await w.service.stageForAccount(deviceOwner(), ACCOUNT, undefined, true);
    const challenge = w.service.challengeOf(staged.stage, DEVICE);
    if (challenge === undefined) throw new Error('no challenge');
    await w.service.commit(deviceOwner(), staged.stage, () => evidenceFor(challenge));
    const { source, ledger } = sourceOf(w);
    const [grant] = source.of(SESSION);
    if (grant === undefined) throw new Error('no grant');
    should(
      ledger.reserve({ ...grant, codeJoinsPassword: true } as never, SESSION, ['totp'], 'totp', w.clock.now),
    ).equal('code-without-sign-in');
  });
});

describe('the commit settles the switch AFTER its proof (W1-12 fix round 1)', () => {
  it('should settle the account only inside the switch rule’s own commit, never at the stage or for a hand-made rule', async () => {
    const settled: string[] = [];
    const w = await world({
      listing: withHistory(),
      switchProven: async each => void settled.push(each),
    });
    const staged = await w.service.stageForAccount(deviceOwner(), ACCOUNT);
    should(settled).eql([]);
    w.service.drop(deviceOwner(), staged.stage);
    await turnedOn(w);
    should(settled).eql([ACCOUNT]);
    const hand = await world({ listing: withHistory(), switchProven: async each => void settled.push(`hand:${each}`) });
    await approved(hand, { signIn: GITHUB, fields: ['username', 'password'] });
    should(settled).eql([ACCOUNT]);
  });

  it('should approve nothing when the settle step cannot run: no rule, the proof spent', async () => {
    const w = await world({
      listing: withHistory(),
      switchProven: async () => Promise.reject(new Error('the file is held')),
    });
    const staged = await w.service.stageForAccount(deviceOwner(), ACCOUNT);
    const challenge = w.service.challengeOf(staged.stage, DEVICE);
    if (challenge === undefined) throw new Error('no challenge');
    const refused = await w.service
      .commit(deviceOwner(), staged.stage, () => evidenceFor(challenge))
      .catch((error: unknown) => error);
    should(refused).be.instanceOf(SignInRuleError);
    should(w.store.document?.rules ?? []).eql([]);
    should(w.service.switchState(ACCOUNT)).be.undefined();
  });

  it('should keep the rule when its own end cannot be saved: the retire rejects and the record stays', async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    w.store.failWrites = true;
    should(await w.service.retireSwitch(ACCOUNT).catch((error: unknown) => error)).be.instanceOf(SignInRuleError);
    w.store.failWrites = false;
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'auto', codes: false });
  });
});

describe('the switch reads EVERY page record of the account (W1-12 fix round 1)', () => {
  const OTHER = 'si_00000000000000b1' as typeof GITHUB;
  /** The account's switch rule, then a second page sign-in (added after, so the stage still had exactly one) with a hand-made rule. */
  const withHandMade = async () => {
    const w = await world({ listing: withHistory() });
    await turnedOn(w);
    w.state.listing = {
      ...w.state.listing,
      signIns: [
        ...w.state.listing.signIns,
        signIn({
          id: OTHER,
          place: { kind: 'site', domains: ['gist.github.com'], match: [] },
          observed: [tappedFact('gist.github.com', 2)],
        } as never),
      ],
    };
    const hand = await approved(w, { signIn: OTHER, fields: ['username', 'password'] });
    return { w, hand };
  };

  it('should read a hand-made active rule alone as no switch, and the switch rule beside it as auto', async () => {
    const { w } = await withHandMade();
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'auto', codes: false });
    await w.service.retireSwitch(ACCOUNT);
    should(w.service.switchState(ACCOUNT)).be.undefined();
  });

  it('should pause the switch when ANY record of the account is paused, whichever comes first', async () => {
    const { w, hand } = await withHandMade();
    await w.service.suspend(hand.view.id, 'factor-changed');
    should(w.service.switchState(ACCOUNT)).eql({ kind: 'paused', because: 'factor-changed' });
  });
});
