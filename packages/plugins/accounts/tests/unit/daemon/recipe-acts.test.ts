/** W1-16 part 2: what the guide does at each step the page is at, and the order it files for the owner. */
import { describe, expect, it } from 'bun:test';
import type { BrowserLoginFacts, BrowserStepReading } from '@ferretry/plugin-browsers/contract';
import {
  type AccountList,
  AccountListSchema,
  type IdentityLink,
  type Place,
  type RecipeStep,
} from '../../../contract/routes/index.ts';
import { IdentityRecovery } from '../../../daemon/lib/recovery.ts';

const AT = '2026-11-27T09:00:00.000Z';
const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const site = (...domains: string[]): Place => ({ kind: 'site', domains, match: domains });
const IDP = 'https://idp.example';
const CODE = 'https://code.example';

/** IDP_G holds a username and a password; NOPASS holds a username only. `consent` recorded for the IdP, when given. */
function world(over: { recipeSteps?: RecipeStep[]; proposals?: unknown[]; nopass?: boolean } = {}): AccountList {
  const holder = (id: string, signIns: string[], username: string | undefined, password: boolean) => ({
    kind: 'login',
    id,
    label: id,
    ...(username === undefined ? {} : { username }),
    fields: { password },
    factors: [],
    signIns,
    createdAt: AT,
    updatedAt: AT,
  });
  return AccountListSchema.parse({
    v: 1,
    health: 'ready',
    accounts: [
      holder('IDP_G', [SI(1)], 'gee', over.nopass !== true),
      holder('CODEHOST', [SI(2)], undefined, false),
      holder('PLAIN', [SI(3)], undefined, true),
    ],
    signIns: [
      {
        id: SI(1),
        account: 'IDP_G',
        place: site('idp.example'),
        method: { kind: 'password' },
        ...(over.recipeSteps === undefined ? {} : { recipeSteps: over.recipeSteps }),
        ...(over.proposals === undefined ? {} : { proposals: over.proposals }),
        createdAt: AT,
        updatedAt: AT,
      },
      {
        id: SI(2),
        account: 'CODEHOST',
        place: site('code.example'),
        method: { kind: 'google', via: 'IDP_G' },
        via: { account: { id: 'IDP_G', label: 'IDP_G' }, signIn: SI(1) },
        createdAt: AT,
        updatedAt: AT,
      },
      {
        id: SI(3),
        account: 'PLAIN',
        place: site('plain.example'),
        method: { kind: 'password' },
        createdAt: AT,
        updatedAt: AT,
      },
    ],
  });
}
const edge = (n: number): IdentityLink => ({ signIn: SI(n), identity: 'work', seenAt: AT, how: 'filled' });
const page = (host: string, over: Partial<BrowserLoginFacts> = {}): BrowserLoginFacts => ({
  host,
  url: `https://${host}/authorize`,
  login: false,
  chooser: false,
  passwordForm: false,
  fields: [],
  buttons: [],
  verify: false,
  ...over,
});

function guideOf(list: AccountList, links: readonly IdentityLink[] = [edge(1)]) {
  const presses: { step: string }[] = [];
  const filed: { signIn: string; recipe: string; steps: readonly RecipeStep[] }[] = [];
  const guide = new IdentityRecovery({
    links: { links: async () => links },
    accounts: { list: async () => list },
    audit: async press => void presses.push(press),
    providerHosts: { google: ['idp.example'] },
    chainCovered: async () => true,
    proposeSteps: async ask => void filed.push(ask),
  });
  return { guide, presses, filed };
}
const next = (guide: IdentityRecovery, facts: BrowserLoginFacts, from = 'code.example') =>
  guide.next({ ferret: 'f1', identity: 'work', from, facts });
const withStep = (host: string, step: BrowserStepReading, over: Partial<BrowserLoginFacts> = {}) =>
  page(host, { step, ...over });

describe('the guide at each step the page is at', () => {
  it('should raise only the boxes the reader proved, for the username step of a split sign-in', async () => {
    const { guide } = guideOf(world());
    const fields = [{ selector: '#u', role: 'username' as const }];

    const act = await next(guide, withStep('idp.example', { kind: 'username', fields }, { chooser: true, fields }));

    expect(act).toEqual({ do: 'raise', signIn: SI(1), fields });
  });

  it('should stop and hand over when the account does not hold the field the step asks for', async () => {
    const { guide } = guideOf(world({ nopass: true }));
    const fields = [{ selector: '#p', role: 'password' as const }];

    const act = await next(guide, withStep('idp.example', { kind: 'password', fields }, { passwordForm: true }));

    expect(act).toEqual({
      do: 'hand-over',
      stop: { step: 'password', why: 'the account holds no password for this step' },
    });
  });

  it('should stop at a code step when the account has no way to make a code', async () => {
    const { guide } = guideOf(world());
    const fields = [{ selector: '#c', role: 'code' as const }];

    const act = await next(guide, withStep('idp.example', { kind: 'code', fields }, { fields }));

    expect(act).toMatchObject({ do: 'hand-over', stop: { step: 'code' } });
  });

  it('should press the proved picker entry only when it stays on the picker page’s origin (W1-16 review)', async () => {
    const { guide } = guideOf(world());
    const entry = {
      selector: '#me',
      label: 'Continue as x',
      mentions: [0],
      auth: true,
      url: 'https://idp.example/choose',
    };
    const stray = { ...entry, url: 'https://elsewhere.example/choose' };
    const read = { kind: 'picker', choose: '#me' } as const;

    expect(await next(guide, withStep('idp.example', read, { chooser: true, buttons: [entry] }))).toMatchObject({
      do: 'click',
      selector: '#me',
      origins: [IDP],
    });
    expect(await next(guide, withStep('idp.example', read, { chooser: true, buttons: [stray] }))).toMatchObject({
      do: 'hand-over',
      stop: { step: 'picker' },
    });
  });

  it('should hand over, saying why, when more than one entry is the cleared account', async () => {
    const { guide } = guideOf(world());

    const act = await next(guide, withStep('idp.example', { kind: 'picker' }, { chooser: true }));

    expect(act).toMatchObject({ do: 'hand-over', stop: { step: 'picker' } });
  });

  describe('a consent screen', () => {
    const allow = { selector: '#allow', label: 'Allow', url: 'https://idp.example/consent' };
    const read = (asks: string[]): BrowserStepReading => ({ kind: 'consent', asks, allow: '#allow' });
    const recorded = (asks: string[]): RecipeStep[] => [{ origin: IDP, kind: 'consent', asks }];

    it('should press allow when it asks nothing the owner did not approve for this origin', async () => {
      const { guide, presses } = guideOf(world({ recipeSteps: recorded(['read your email', 'see your name']) }));

      const act = await next(guide, withStep('idp.example', read(['read your email']), { buttons: [allow] }));

      expect(act).toMatchObject({ do: 'click', selector: '#allow', provider: false });
      expect(presses.map(each => each.step)).toEqual(['consent']);
    });

    it('should stop when it asks for more than was approved, pressing and logging nothing', async () => {
      const { guide, presses } = guideOf(world({ recipeSteps: recorded(['read your email']) }));

      const act = await next(
        guide,
        withStep('idp.example', read(['read your email', 'delete your files']), { buttons: [allow] }),
      );

      expect(act).toEqual({
        do: 'hand-over',
        stop: { step: 'consent', why: 'the page asks for more than this recipe recorded' },
      });
      expect(presses).toEqual([]);
    });

    it('should stop on a first sight, when nothing is recorded, and when the approval is for another origin', async () => {
      const first = guideOf(world());
      const other = guideOf(
        world({ recipeSteps: [{ origin: 'https://other.example', kind: 'consent', asks: ['read your email'] }] }),
      );
      const facts = withStep('idp.example', read(['read your email']), { buttons: [allow] });

      expect(await next(first.guide, facts)).toMatchObject({ do: 'hand-over', stop: { step: 'consent' } });
      expect(await next(other.guide, facts)).toMatchObject({ do: 'hand-over', stop: { step: 'consent' } });
    });

    it('should let the press land only on this origin, or one the recipes are bound to, never one only the page form names', async () => {
      const { guide } = guideOf(world({ recipeSteps: recorded(['read your email']) }));
      const elsewhere = { selector: '#allow', label: 'Allow', url: 'https://evil.example/collect' };

      const act = await next(guide, withStep('idp.example', read(['read your email']), { buttons: [elsewhere] }));

      expect(act).toMatchObject({ do: 'click', selector: '#allow', origins: [IDP] });
    });

    it('should stop when no single allow button could be told', async () => {
      const { guide } = guideOf(world({ recipeSteps: recorded(['read your email']) }));

      const act = await next(
        guide,
        withStep('idp.example', { kind: 'consent', asks: ['read your email'] }, { buttons: [allow] }),
      );

      expect(act).toMatchObject({ do: 'hand-over', stop: { step: 'consent' } });
    });
  });
});

describe('the order a run read', () => {
  const seen = [
    { origin: CODE, kind: 'login' as const, limits: { maxLength: 40 } },
    { origin: CODE, kind: 'consent' as const, asks: ['see your name'] },
    { origin: IDP, kind: 'username' as const },
    { origin: IDP, kind: 'consent' as const, asks: ['read your email'] },
    { origin: 'https://stranger.example', kind: 'code' as const },
  ];
  const ask = { ferret: 'f1', identity: 'work', from: 'code.example', steps: seen };

  it('should be filed as a proposal for the sign-in whose recipe is bound to each origin, and nowhere else', async () => {
    const { guide, filed } = guideOf(world());

    await guide.seen(ask);

    // The IdP's sign-in is the only one bound to idp.example here (code.example's sign-in has no recipe hosts of its own
    // in this world beyond its place); the stranger's origin is kept nowhere.
    expect(filed.map(each => each.signIn)).toEqual([SI(1), SI(2)]);
    const idp = filed.find(each => each.signIn === SI(1));
    expect(idp?.steps).toEqual([
      { origin: IDP, kind: 'username' },
      { origin: IDP, kind: 'consent', asks: ['read your email'] },
    ]);
    expect(idp?.recipe).toBe('Signs in step by step: username, then consent.');
    // What a box allows rides along with the consent screen the order is filed for.
    expect(filed.find(each => each.signIn === SI(2))?.steps).toEqual([
      { origin: CODE, kind: 'login', limits: { maxLength: 40 } },
      { origin: CODE, kind: 'consent', asks: ['see your name'] },
    ]);
    expect(filed.flatMap(each => each.steps.map(step => step.origin))).not.toContain('https://stranger.example');
  });

  it('should file nothing when the recipe already has the order, or an identical proposal waits', async () => {
    const order: RecipeStep[] = [
      { origin: IDP, kind: 'username' },
      { origin: IDP, kind: 'consent', asks: ['read your email'] },
    ];
    const known = guideOf(world({ recipeSteps: order }));
    const waiting = guideOf(
      world({
        proposals: [
          {
            id: 'rp_0000000000000001',
            recipe: 'Signs in step by step: username, then consent.',
            steps: order,
            why: 'x',
            sessionId: 'f1',
            proposedAt: AT,
          },
        ],
      }),
    );

    await known.guide.seen({ ...ask, steps: seen.slice(2, 4) });
    await waiting.guide.seen({ ...ask, steps: seen.slice(2, 4) });

    expect(known.filed).toEqual([]);
    expect(waiting.filed).toEqual([]);
  });

  it('should keep the owner’s recorded steps and propose a consent screen that asked for more', async () => {
    const { guide, filed } = guideOf(
      world({ recipeSteps: [{ origin: IDP, kind: 'consent', asks: ['read your email'] }] }),
    );

    await guide.seen({ ...ask, steps: [{ origin: IDP, kind: 'consent', asks: ['read your email', 'see your name'] }] });

    expect(filed[0]?.steps).toEqual([{ origin: IDP, kind: 'consent', asks: ['read your email', 'see your name'] }]);
  });

  it('should file nothing for steps that are only typed, new or beside approved ones', async () => {
    const typed = {
      ...ask,
      steps: [
        { origin: IDP, kind: 'username' as const },
        { origin: IDP, kind: 'password' as const, limits: { maxLength: 128 } },
        { origin: IDP, kind: 'code' as const },
      ],
    };
    const fresh = guideOf(world());
    const approved = guideOf(world({ recipeSteps: [{ origin: IDP, kind: 'consent', asks: ['read your email'] }] }));

    await fresh.guide.seen(typed);
    await approved.guide.seen(typed);

    expect(fresh.filed).toEqual([]);
    expect(approved.filed).toEqual([]);
  });

  it('should file nothing for an identity the graph does not hold the site in, or with no way to file', async () => {
    const { guide, filed } = guideOf(world(), [edge(3)]);
    await guide.seen(ask);
    expect(filed).toEqual([]);
    const bare = new IdentityRecovery({
      links: { links: async () => [edge(1)] },
      accounts: { list: async () => world() },
      audit: async () => undefined,
      providerHosts: {},
    });
    await expect(bare.seen(ask)).resolves.toBeUndefined();
  });

  it('should file a direct sign-in’s steps under that sign-in, and nothing when two sign-ins could be the one', async () => {
    const PLAIN = 'https://plain.example';
    const direct = {
      ferret: 'f1',
      identity: 'work',
      from: 'plain.example',
      steps: [
        { origin: PLAIN, kind: 'password' as const },
        { origin: PLAIN, kind: 'consent' as const, asks: ['see your name'] },
      ],
    };
    const one = guideOf(world(), [edge(3)]);

    await one.guide.seen(direct);

    expect(one.filed.map(each => [each.signIn, each.steps])).toEqual([[SI(3), direct.steps]]);

    // A second password sign-in on the same site, live in the same identity: the graph names no single route, so no order is kept.
    const base = world();
    const twice = AccountListSchema.parse({
      ...base,
      accounts: base.accounts.map(each => (each.id === 'PLAIN' ? { ...each, signIns: [SI(3), SI(4)] } : each)),
      signIns: [...base.signIns, { ...(base.signIns[2] as object), id: SI(4) }],
    });
    const two = guideOf(twice, [edge(3), edge(4)]);

    await two.guide.seen(direct);

    expect(two.filed).toEqual([]);
  });
});
