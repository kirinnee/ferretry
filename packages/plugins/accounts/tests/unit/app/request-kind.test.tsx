/**
 * Accounts' request kind: how the approve-on-phone, recipe-suggestion and 2FA-key asks join the Requests modal Asks owns.
 * Only Accounts' own asks and only those three cards are listed; a phone approval says when it runs out; every card opens with one
 * line naming which ferret wants which account, on which site (built from daemon facts, never the ask's text, and a part
 * nothing names is left out); a read the machine refuses leaves its parts out. The ask page keeps the daemon's words and
 * a button that opens the modal. The queue itself (order, seat, tap, dialog) is Asks' and is proved there.
 */
import { describe, expect, it } from 'bun:test';
import { DaemonCallError, type RequestKind, requestOpens, useRequestKinds } from '@ferretry/app';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { signInApprovalKey } from '../../../contract/index.ts';
import { AccountListSchema, DeviceCodeSchema, PhoneApprovalSchema } from '../../../contract/routes/index.ts';
import half from '../../../app/index.ts';
import { signInRequestKind, SignInRequestSource } from '../../../app/features/sign-in-approval/request-kind.tsx';
import { signInApprovalCard } from '../../../app/surfaces.tsx';
import { headerLine, phoneFacts, requestCardOf } from '../../../app/lib/sign-in-request.ts';
import { list } from '../../support/app/accounts-fixtures.ts';
import { ACCOUNT_REQUEST_KINDS, registeredRequestKinds } from '../../support/app/request-kinds.ts';
import { click, settle } from '../../support/app/dom-form.ts';
import { DAEMON, installShellAsk, promptAnswers, shellAsks } from '../../support/app/shell-ask.ts';
import { mount, must } from '../../support/app/dom.ts';

installShellAsk();

const AT = '2026-10-31T10:00:00.000Z';
const SI = 'si_0000000000000001';
const RP = 'rp_0123456789abcdef';
const STAGE = 'st_0123456789abcdef01234567';
const PA = `pa_${'0'.repeat(23)}1`;
const DC = `dc_${'0'.repeat(23)}1`;

const approval = PhoneApprovalSchema.parse({
  id: PA,
  sessionId: 'lizzette-id',
  agentName: 'lizzette',
  surface: 'browser',
  origin: 'https://company.okta.com',
  signIn: SI,
  account: { id: 'CLICKUP', label: 'ClickUp' },
  username: 'a@gmail.com',
  raisedAt: AT,
  expiresAt: '2099-10-31T14:04:00.000Z',
  state: 'waiting',
});

const accounts = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: [
    {
      kind: 'login',
      id: 'GITHUB',
      label: 'GitHub',
      username: 'octo-fixture',
      fields: { password: true },
      factors: [],
      signIns: [SI],
      createdAt: AT,
      updatedAt: AT,
    },
  ],
  signIns: [
    {
      id: SI,
      account: 'GITHUB',
      place: { kind: 'site', domains: ['github.com'], match: [] },
      method: { kind: 'password' },
      recipe: 'Open github.com',
      recipeVersion: 1,
      createdAt: AT,
      updatedAt: AT,
      proposals: [
        {
          id: RP,
          recipe: 'Open github.com\nPress Sign in',
          base: 'Open github.com',
          why: 'A new form',
          sessionId: 's',
          proposedAt: AT,
          pin: 'a'.repeat(64),
        },
      ],
    },
  ],
});

const keys = {
  phone: signInApprovalKey({ kind: 'phone-approval', id: PA }),
  recipe: signInApprovalKey({ kind: 'recipe-proposal', signIn: SI, proposal: RP }),
  seed: signInApprovalKey({ kind: 'two-factor-seed', stage: STAGE }),
  code: signInApprovalKey({ kind: 'device-code', id: DC }),
  save: signInApprovalKey({ kind: 'copy-save', id: 'cs_000000000000000000000001' }),
};
const row = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  ref: `^${id}`,
  type: 'notice',
  state: 'open',
  title: 'x',
  raiser: 'accounts',
  from: 'lizzette-id',
  at: AT,
  ...patch,
});

/** A machine: the listed asks, each one's raise key, and the facts routes (a route named in `refuse` wants the step-up). */
function rig(
  rows: readonly unknown[],
  raiseKeys: Record<string, string>,
  refuse: readonly string[] = [],
  codes: readonly unknown[] = [],
) {
  const calls: { route: string; quiet: boolean }[] = [];
  let changed: (() => void) | undefined;
  const client = {
    call: async (route: string, init?: { params?: { ask?: string }; quiet?: boolean }) => {
      calls.push({ route, quiet: init?.quiet === true });
      if (refuse.includes(route))
        throw Object.assign(new Error('step-up'), { status: 403, code: 'grant_step_up_required' });
      switch (route) {
        case 'GET /v1/agenda/asks':
          return { rows };
        case 'GET /v1/agenda/asks/:ask':
          return { raiseKey: raiseKeys[init?.params?.ask ?? ''] };
        case 'GET /v1/ferrets':
          return [{ id: 'lizzette-id', name: 'Lizzette' }];
        case 'GET /v1/phone-approvals':
          return { approvals: [approval] };
        case 'GET /v1/device-codes':
          return { requests: codes };
        case 'GET /v1/accounts':
          return accounts;
        case 'GET /v1/accounts/seed-stages/:stage':
          return {
            stage: STAGE,
            account: 'GITHUB',
            label: 'App',
            state: 'waiting',
            expiresAt: '2099-10-31T14:04:00.000Z',
          };
        case 'POST /v1/accounts/:id/factors/seed/:stage/commit':
          return { account: 'GITHUB', factor: list().accounts[0]?.factors[1], mismatch: false };
        default:
          return {};
      }
    },
    subscribe: (event: unknown, listener: () => void) => {
      expect(event).toBe(AsksChangedV2);
      changed = listener;
      return () => {
        changed = undefined;
      };
    },
  };
  return { client: client as never, calls, change: () => changed?.(), listening: () => changed !== undefined };
}

describe('the header line', () => {
  it('names the ferret, account, site and profile, and leaves out a part nothing names', () => {
    expect(headerLine({ ferret: 'Lizzette', account: 'GitHub', site: 'github.com', profile: 'Work' })).toBe(
      'Lizzette · GitHub · github.com · Work',
    );
    expect(headerLine({ ferret: 'Lizzette', account: undefined, site: 'github.com' })).toBe('Lizzette · github.com');
    expect(headerLine({ ferret: 'Lizzette' })).toBe('Lizzette');
  });

  it('builds a phone approval’s from the daemon’s facts, and says so when it knows no account', () => {
    expect(headerLine(phoneFacts(approval))).toBe('lizzette · ClickUp · a@gmail.com · company.okta.com');
    const stranger = PhoneApprovalSchema.parse({
      ...approval,
      account: undefined,
      username: undefined,
      signIn: undefined,
      surface: 'terminal',
      origin: undefined,
    });
    expect(headerLine(phoneFacts(stranger))).toBe("lizzette · an account Ferretry doesn't know · in a terminal");
  });

  it('names the account alone when no username was typed, and leaves the site out when the page has no readable origin', () => {
    const nameless = PhoneApprovalSchema.parse({ ...approval, username: undefined });
    expect(headerLine(phoneFacts(nameless))).toBe('lizzette · ClickUp · company.okta.com');
    // A daemon older or newer than this app may send an origin this build cannot read: it is a fact left out, never fatal.
    const unreadable = { ...approval, origin: 'not a url' };
    expect(phoneFacts(unreadable).site).toBeUndefined();
    expect(headerLine(phoneFacts(unreadable))).toBe('lizzette · ClickUp · a@gmail.com');
    const noPage = PhoneApprovalSchema.parse({ ...approval, origin: undefined });
    expect(phoneFacts(noPage).site).toBeUndefined();
  });

  it('names the account alone when no username is known, and leaves out a site whose origin does not read', () => {
    // The daemon's facts are trusted, but an origin that is not a URL must leave the site out, never guess it.
    const unnamed = { ...approval, username: undefined, origin: 'not a url' } as typeof approval;
    expect(headerLine(phoneFacts(unnamed))).toBe('lizzette · ClickUp');
  });

  it('draws only the cards the modal answers', () => {
    expect(requestCardOf(keys.phone)?.kind).toBe('phone-approval');
    expect(requestCardOf(keys.code)?.kind).toBe('device-code');
    expect(requestCardOf(keys.recipe)?.kind).toBe('recipe-proposal');
    expect(requestCardOf(keys.seed)?.kind).toBe('two-factor-seed');
    expect(requestCardOf(keys.save)).toEqual({ kind: 'copy-save', id: 'cs_000000000000000000000001' });
    expect(requestCardOf('vault.input:abc')).toBeUndefined();
    expect(requestCardOf(undefined)).toBeUndefined();
  });
});

describe('Accounts’ request kind', () => {
  it('draws a copy save as a request that can wait, headed by the ferret, with its own card inside', async () => {
    const world = rig([row('A1')], { A1: keys.save });
    const [card] = await signInRequestKind(world.client).list();
    expect([card?.runsOutAt, card?.title]).toEqual([undefined, 'Save a copy on an account']);
    const view = await mount(<>{card?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    try {
      expect(view.container.querySelector('[data-request-card="copy-save"] [data-request-header]')?.textContent).toBe(
        'Lizzette',
      );
    } finally {
      await view.unmount();
    }
  });

  it('lists only Accounts’ phone, recipe and key asks, quietly, a phone approval with the time it runs out, each with its header line', async () => {
    const world = rig([row('A1'), row('A2'), row('A3'), row('A5', { raiser: 'vault' }), row('A6')], {
      A1: keys.recipe,
      A2: keys.phone,
      A3: keys.seed,
      A5: keys.phone,
    });
    const cards = await signInRequestKind(world.client).list();
    expect(cards.map(each => [each.ask, each.runsOutAt, each.title])).toEqual([
      ['A1', undefined, 'Sign-in recipe suggestion'],
      ['A2', approval.expiresAt, 'Approve on your phone'],
      ['A3', undefined, 'Save a 2FA key'],
    ]);
    expect(cards.every(each => each.pending && each.key === each.ask && each.raisedAt === AT)).toBe(true);
    expect(world.calls.every(each => each.route === 'GET /v1/agenda/asks/:ask' || each.quiet)).toBe(true);
    const headers: string[] = [];
    for (const card of cards) {
      const mounted = await mount(<>{card.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
      try {
        await settle();
        headers.push(must(document.body.querySelector('[data-request-header]'), 'header').textContent ?? '');
      } finally {
        await mounted.unmount();
      }
    }
    expect(headers).toEqual([
      'Lizzette · GitHub · octo-fixture · github.com',
      'lizzette · ClickUp · a@gmail.com · company.okta.com',
      'Lizzette · GitHub · octo-fixture',
    ]);
  });

  it('lists a waiting device code first, by the service it signs in to, with the code to compare inside', async () => {
    const code = (over: Record<string, unknown> = {}) =>
      DeviceCodeSchema.parse({
        id: DC,
        ferret: 'lizzette-id',
        agentName: 'lizzette',
        terminal: 'dev',
        service: 'github',
        code: 'ABCD-1234',
        host: 'github.com',
        path: '/login/device',
        amber: 'program',
        raisedAt: AT,
        expiresAt: '2099-10-31T14:04:00.000Z',
        state: 'waiting',
        ...over,
      });
    const listed = async (codes: readonly unknown[], refuse: readonly string[] = []) =>
      await signInRequestKind(rig([row('A1')], { A1: keys.code }, refuse, codes).client).list();
    const [card] = await listed([code()]);
    expect([card?.ask, card?.runsOutAt, card?.title]).toEqual([
      'A1',
      '2099-10-31T14:04:00.000Z',
      'Code for GitHub sign-in',
    ]);
    const mounted = await mount(<>{card?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    try {
      await settle();
      const drawn = must(mounted.container.querySelector('[data-request-card="device-code"]'), 'card');
      expect(drawn.querySelector('[data-request-header]')).toBeNull();
      expect(drawn.textContent).toContain('lizzette ran');
      expect(mounted.container.querySelector('[data-device-code-value]')?.textContent).toBe('ABCD-1234');
    } finally {
      await mounted.unmount();
    }
    expect((await listed([code({ service: 'other' })])).map(each => each.title)).toEqual(['Sign-in code']);
    // One the daemon no longer holds, or that is over, has nothing to draw; one that could not be read is still said.
    expect(await listed([])).toEqual([]);
    expect(await listed([code({ state: 'finished' })])).toEqual([]);
    const [unread] = await listed([], ['GET /v1/device-codes']);
    expect(unread?.title).toBe('Sign-in code');
    const waiting = await mount(<>{unread?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    try {
      await settle();
      expect(waiting.container.textContent).toBe('Could not read the code. Trying again.');
    } finally {
      await waiting.unmount();
    }
    // A device that may not read codes at all gets no window with nothing in it.
    const limited = rig([row('A1')], { A1: keys.code });
    const denied = {
      ...(limited.client as object),
      call: async (route: string, init?: object) => {
        if (route === 'GET /v1/device-codes') throw new DaemonCallError(403, 'grant_not_granted', 'no');
        return await (limited.client as { call: (route: string, init?: object) => Promise<unknown> }).call(route, init);
      },
    };
    expect(await signInRequestKind(denied as never).list()).toEqual([]);
  });

  it('reads each ask’s raise key once, and skips an ask whose key cannot be read', async () => {
    const world = rig([row('A1'), row('A2')], { A1: keys.phone });
    const kind = signInRequestKind(world.client);
    expect((await kind.list()).map(each => each.ask)).toEqual(['A1']);
    await kind.list();
    expect(world.calls.filter(each => each.route === 'GET /v1/agenda/asks/:ask')).toHaveLength(2);
  });

  it('names only the ferret when the machine wants the owner’s unlock for the facts, and lists nothing without cards', async () => {
    const locked = rig([row('A1'), row('A2')], { A1: keys.recipe, A2: keys.phone }, [
      'GET /v1/accounts',
      'GET /v1/phone-approvals',
      'GET /v1/ferrets',
    ]);
    const cards = await signInRequestKind(locked.client).list();
    const mounted = await mount(<>{cards[0]?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    try {
      await settle();
      expect(must(document.body.querySelector('[data-request-header]'), 'header').textContent).toBe('lizzette-id');
    } finally {
      await mounted.unmount();
    }
    const none = rig([row('A1', { raiser: 'vault' })], {});
    expect(await signInRequestKind(none.client).list()).toEqual([]);
    expect(none.calls.map(each => each.route)).toEqual(['GET /v1/agenda/asks']);
  });

  it('follows ask changes and stops when asked', () => {
    const world = rig([], {});
    const kind = signInRequestKind(world.client);
    let heard = 0;
    const stop = kind.subscribe?.(() => {
      heard += 1;
    });
    world.change();
    expect(heard).toBe(1);
    stop?.();
    expect(world.listening()).toBe(false);
  });
});

describe('Accounts’ shell hooks', () => {
  it('gives the shell a background view that registers the kind for its machine', async () => {
    expect(Object.keys(half.shell.background ?? {})).toEqual(['sign-in-requests']);
    const seen: (readonly RequestKind[])[] = [];
    const Probe = () => {
      seen.push(useRequestKinds('m'));
      return null;
    };
    const world = rig([row('A2')], { A2: keys.phone });
    const mounted = await mount(
      <>
        <Probe />
        <SignInRequestSource client={world.client} daemon="m" />
      </>,
    );
    try {
      await settle();
      const registered = seen.at(-1) ?? [];
      expect(registered).toHaveLength(ACCOUNT_REQUEST_KINDS.length);
      expect((await registered[0]?.list())?.map(each => each.ask)).toEqual(['A2']);
    } finally {
      await mounted.unmount();
    }
  });

  it('keeps the ask page to the daemon’s words and a button that opens the modal on that ask', async () => {
    const value = {
      ask: 'A2',
      raiseKey: keys.phone,
      subject: 'Approve on your phone: on okta.com',
      why: 'Your account',
      ferret: 'f',
    };
    const mounted = await mount(<>{signInApprovalCard({ call: async () => ({}) } as never, value, undefined, 'm')}</>);
    try {
      expect(mounted.container.querySelector('[data-phone-approval]')).toBeNull();
      expect(mounted.container.textContent).toContain('Approve on your phone: on okta.com');
      await click(must(mounted.container.querySelector<HTMLElement>('[data-open-request="A2"]'), 'open button'));
      expect(requestOpens.take('m')).toBe('A2');
    } finally {
      await mounted.unmount();
    }
  });

  it('draws the inline card where the ask page cannot open the modal (no machine or no ask id)', async () => {
    const value = { raiseKey: keys.phone, subject: 's', ferret: 'lizzette-id' };
    const world = rig([], {});
    const inline = await mount(<>{signInApprovalCard(world.client, value, undefined, 'm')}</>);
    try {
      expect(inline.container.querySelector('[data-open-request]')).toBeNull();
    } finally {
      await inline.unmount();
    }
  });
});

describe('Accounts’ 2FA key card in the modal', () => {
  /** The modal's seed card, drawn from the kind Accounts registered for machine `DAEMON`. */
  const seedCard = async (world: ReturnType<typeof rig>) => {
    const seen: (readonly RequestKind[])[] = [];
    const Probe = () => {
      seen.push(useRequestKinds(DAEMON));
      return null;
    };
    const source = await mount(
      <>
        <Probe />
        <SignInRequestSource client={world.client} daemon={DAEMON} />
      </>,
    );
    await settle();
    const cards = (await seen.at(-1)?.[0]?.list()) ?? [];
    const card = await mount(<>{cards[0]?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    await settle();
    return { card, source };
  };

  it('saving takes the shell’s add-2fa-key passkey for this machine and the staged key, then one commit', async () => {
    promptAnswers('yes');
    const world = rig([row('A4')], { A4: keys.seed });
    const { card, source } = await seedCard(world);
    try {
      await click(card.container.querySelector('[data-seed-warning-tick]'));
      await click(card.container.querySelector('[data-seed-allow]'));
      await settle();
      expect(shellAsks()).toHaveLength(1);
      expect(shellAsks()[0]).toMatchObject({ daemon: DAEMON, request: { actId: 'add-2fa-key', subject: STAGE } });
      expect(world.calls.filter(each => each.route.endsWith('/commit'))).toHaveLength(1);
    } finally {
      await card.unmount();
      await source.unmount();
    }
  });

  it('a dismissed prompt saves nothing', async () => {
    promptAnswers('no');
    const world = rig([row('A4')], { A4: keys.seed });
    const { card, source } = await seedCard(world);
    try {
      await click(card.container.querySelector('[data-seed-warning-tick]'));
      await click(card.container.querySelector('[data-seed-allow]'));
      await settle();
      expect(shellAsks()).toHaveLength(1);
      expect(world.calls.some(each => each.route.endsWith('/commit'))).toBe(false);
    } finally {
      await card.unmount();
      await source.unmount();
    }
  });
});

it('registers exactly the request kinds the tests count, so a new kind says which one is new', () => {
  expect(registeredRequestKinds()).toEqual([...ACCOUNT_REQUEST_KINDS]);
});
