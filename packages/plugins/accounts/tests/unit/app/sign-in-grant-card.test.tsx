/**
 * The just-in-time grant card in the Requests modal (W1-9, owner ruling 17 Dec): one card names which ferret wants which
 * accounts, on which site and profile; a chain lists every sign-in root first and takes ONE yes; a first-seen form shows
 * its picture; a plain Yes / No by default, and at strength `passkey` the passkey is asked right after the yes. The yes
 * sends the revision and sign-ins the card SHOWED, and a card that moved is read again instead of granted on.
 */
import type { ReactElement } from 'react';
import { describe, expect, it } from 'bun:test';
import { type RequestCard, type RequestKind, useRequestKinds } from '@ferretry/app';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { SignInRequestSource } from '../../../app/features/sign-in-approval/request-kind.tsx';
import { signInGrantKind } from '../../../app/features/sign-in-approval/sign-in-grant-kind.tsx';
import { signInApprovalCard } from '../../../app/surfaces.tsx';
import { signInApprovalKey } from '../../../contract/index.ts';
import { SignInGrantCardSchema } from '../../../contract/routes/index.ts';
import { click, settle } from '../../support/app/dom-form.ts';
import { ACCOUNT_REQUEST_KINDS } from '../../support/app/request-kinds.ts';
import { DAEMON, installShellAsk, promptAnswers, shellAsks } from '../../support/app/shell-ask.ts';
import { mount, must } from '../../support/app/dom.ts';

installShellAsk();

const AT = '2026-12-17T10:00:00.000Z';
const GOOGLE = 'si_0000000000000001';
const GITHUB = 'si_0000000000000002';
const VERCEL = 'si_0000000000000003';

const step = (signIn: string, label: string, domain: string) => ({
  signIn,
  account: { id: label.toUpperCase(), label },
  place: { kind: 'site', domains: [domain], match: [domain] },
});

const grant = (patch: Record<string, unknown> = {}) =>
  SignInGrantCardSchema.parse({
    ask: 'A7',
    revision: 4,
    ferret: 'lizzette-id',
    profile: 'work',
    root: GOOGLE,
    strength: 'app',
    raisedAt: AT,
    steps: [
      step(GOOGLE, 'Google', 'accounts.google.com'),
      step(GITHUB, 'GitHub', 'github.com'),
      step(VERCEL, 'Vercel', 'vercel.com'),
    ],
    forms: [],
    ...patch,
  });

type Answer = { kind: 'granted'; expiresAt: string } | { kind: 'declined' } | { kind: 'changed' } | { kind: 'no-card' };

/** A machine: the cards it lists and what it answers to a yes or no, recording what each answer carried. */
function rig(cards: readonly unknown[], answer: Answer | (() => never) = { kind: 'granted', expiresAt: AT }) {
  const calls: { route: string; quiet: boolean; body?: Record<string, unknown> }[] = [];
  let changed: (() => void) | undefined;
  const client = {
    call: async (route: string, init?: { quiet?: boolean; body?: Record<string, unknown> }) => {
      calls.push({ route, quiet: init?.quiet === true, ...(init?.body === undefined ? {} : { body: init.body }) });
      switch (route) {
        case 'GET /v1/sign-in-grants':
          return { cards };
        case 'GET /v1/ferrets':
          return [{ id: 'lizzette-id', name: 'Lizzette' }];
        case 'POST /v1/sign-in-grants/:ask/answer':
          return typeof answer === 'function' ? answer() : answer;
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

/** Draws the one card the kind lists, with the hooks counted. */
async function open(world: ReturnType<typeof rig>, askPasskey?: () => Promise<boolean>) {
  const [card] = await signInGrantKind(world.client, askPasskey).list();
  const done = { done: 0, refresh: 0 };
  const mounted = await mount(
    must(card, 'a card').render({
      onDone: () => {
        done.done += 1;
      },
      onRefresh: () => {
        done.refresh += 1;
      },
    }) as ReactElement,
  );
  await settle();
  return { mounted, done, card: must(card, 'a card') as RequestCard };
}

const query = (root: Element, selector: string) => root.querySelector<HTMLElement>(selector);
const answers = (world: ReturnType<typeof rig>) => world.calls.filter(each => each.route.endsWith('/answer'));

describe('the grant card’s list', () => {
  it('lists the daemon’s cards quietly, one per ferret and chain, in the modal’s order between a code and a suggestion', async () => {
    const world = rig([grant(), grant({ ask: 'A8', root: GITHUB })]);
    const cards = await signInGrantKind(world.client).list();
    expect(cards.map(each => [each.ask, each.title, each.pending, each.raisedAt])).toEqual([
      ['A7', 'Sign-in request', true, AT],
      ['A8', 'Sign-in request', true, AT],
    ]);
    expect(cards.every(each => each.rank > 0 && each.rank < 1 && each.key === each.ask)).toBe(true);
    expect(world.calls.every(each => each.quiet)).toBe(true);
  });

  it('asks nothing else of the machine when nothing waits, and follows ask changes', async () => {
    const world = rig([]);
    const kind = signInGrantKind(world.client);
    expect(await kind.list()).toEqual([]);
    expect(world.calls.map(each => each.route)).toEqual(['GET /v1/sign-in-grants']);
    let heard = 0;
    const stop = kind.subscribe?.(() => {
      heard += 1;
    });
    world.change();
    expect(heard).toBe(1);
    stop?.();
    expect(world.listening()).toBe(false);
  });

  it('joins the modal beside the sign-in kind of the same machine', async () => {
    const seen: (readonly RequestKind[])[] = [];
    const Probe = () => {
      seen.push(useRequestKinds(DAEMON));
      return null;
    };
    const world = rig([grant()]);
    const mounted = await mount(
      <>
        <Probe />
        <SignInRequestSource client={world.client} daemon={DAEMON} />
      </>,
    );
    try {
      await settle();
      const kinds = seen.at(-1) ?? [];
      expect(kinds).toHaveLength(ACCOUNT_REQUEST_KINDS.length);
      expect((await kinds[1]?.list())?.map(each => each.ask)).toEqual(['A7']);
    } finally {
      await mounted.unmount();
    }
  });

  it('keeps the ask page to the daemon’s words and a button that opens the modal on that ask', async () => {
    const value = {
      ask: 'A7',
      raiseKey: `${signInApprovalKey({ kind: 'sign-in-grant', ferret: 'lizzette-id', profile: 'work', root: GOOGLE })}:0`,
      subject: 'A ferret needs your OK to sign in',
      ferret: 'lizzette-id',
    };
    const mounted = await mount(
      signInApprovalCard({ call: async () => ({}) } as never, value, undefined, DAEMON) as ReactElement,
    );
    try {
      expect(mounted.container.querySelector('[data-open-request="A7"]')).not.toBeNull();
    } finally {
      await mounted.unmount();
    }
  });
});

describe('the card', () => {
  it('opens with the ferret, the account and site the chain ends at, and the profile', async () => {
    const { mounted } = await open(rig([grant()]));
    try {
      expect(must(query(mounted.container, '[data-request-header]'), 'header').textContent).toBe(
        'Lizzette · Vercel · vercel.com · work',
      );
    } finally {
      await mounted.unmount();
    }
  });

  it('lists a whole chain root first and takes one yes for all of it', async () => {
    const world = rig([grant()]);
    const { mounted, done } = await open(world);
    try {
      const steps = [...mounted.container.querySelectorAll('[data-sign-in-grant-step]')];
      expect(steps.map(each => each.getAttribute('data-sign-in-grant-step'))).toEqual([GOOGLE, GITHUB, VERCEL]);
      expect(steps.map(each => each.textContent)).toEqual([
        '1Googleaccounts.google.com',
        '2GitHubgithub.com',
        '3Vercelvercel.com',
      ]);
      expect(must(query(mounted.container, '[data-sign-in-grant-lead]'), 'lead').textContent).toBe(
        'Lizzette needs 3 sign-ins, in this order. One yes covers all of them.',
      );
      expect(mounted.container.querySelectorAll('[data-sign-in-grant-yes]')).toHaveLength(1);
      await click(query(mounted.container, '[data-sign-in-grant-yes]'));
      await settle();
      expect(answers(world)).toHaveLength(1);
      expect(done).toEqual({ done: 1, refresh: 0 });
    } finally {
      await mounted.unmount();
    }
  });

  it('says what a yes opens: the whole profile, until the ferret stops or 8 hours', async () => {
    const { mounted } = await open(rig([grant({ steps: [step(GOOGLE, 'Google', 'accounts.google.com')] })]));
    try {
      expect(must(query(mounted.container, '[data-sign-in-grant-lead]'), 'lead').textContent).toBe(
        'Lizzette wants to sign in.',
      );
      expect(must(query(mounted.container, '[data-sign-in-grant-scope]'), 'scope').textContent).toContain(
        'every site already signed in there, until it stops, or 8 hours at most',
      );
    } finally {
      await mounted.unmount();
    }
  });

  it('shows a picture for a first-seen form, once, under that sign-in', async () => {
    const forms = [{ signIn: GITHUB, pngBase64: 'iVBORw0KGgo=' }];
    const { mounted } = await open(rig([grant({ forms })]));
    try {
      const shots = mounted.container.querySelectorAll('[data-sign-in-grant-form]');
      expect(shots).toHaveLength(1);
      expect(shots[0]?.getAttribute('data-sign-in-grant-form')).toBe(GITHUB);
      expect(shots[0]?.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
      expect(shots[0]?.textContent).toContain('approves it once, and never again for that form');
      expect(shots[0]?.closest('[data-sign-in-grant-step]')?.getAttribute('data-sign-in-grant-step')).toBe(GITHUB);
    } finally {
      await mounted.unmount();
    }
  });

  it('draws no picture when no form is new', async () => {
    const { mounted } = await open(rig([grant()]));
    try {
      expect(mounted.container.querySelector('[data-sign-in-grant-form]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });
});

describe('answering', () => {
  it('sends the ask, the revision and the sign-ins the card SHOWED, root first', async () => {
    const world = rig([grant({ revision: 9 })]);
    const { mounted } = await open(world);
    try {
      await click(query(mounted.container, '[data-sign-in-grant-yes]'));
      await settle();
      expect(answers(world)).toEqual([
        {
          route: 'POST /v1/sign-in-grants/:ask/answer',
          quiet: false,
          body: {
            ferret: 'lizzette-id',
            profile: 'work',
            root: GOOGLE,
            ask: 'A7',
            revision: 9,
            covers: [GOOGLE, GITHUB, VERCEL],
            yes: true,
          },
        },
      ]);
    } finally {
      await mounted.unmount();
    }
  });

  it('sends a no as a no, and is finished with the card', async () => {
    const world = rig([grant()], { kind: 'declined' });
    const { mounted, done } = await open(world);
    try {
      await click(query(mounted.container, '[data-sign-in-grant-no]'));
      await settle();
      expect(answers(world)[0]?.body?.yes).toBe(false);
      expect(done).toEqual({ done: 1, refresh: 0 });
    } finally {
      await mounted.unmount();
    }
  });

  it('re-draws on a changed card: nothing granted, the list read again, the card kept on screen with why', async () => {
    const world = rig([grant()], { kind: 'changed' });
    const { mounted, done } = await open(world);
    try {
      await click(query(mounted.container, '[data-sign-in-grant-yes]'));
      await settle();
      expect(done).toEqual({ done: 0, refresh: 1 });
      expect(must(query(mounted.container, '[data-sign-in-grant-notice]'), 'notice').textContent).toContain(
        'changed while you looked at it. Nothing was granted',
      );
      expect(query(mounted.container, '[data-sign-in-grant-yes]')).not.toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('is finished with a card that has ended', async () => {
    const { mounted, done } = await open(rig([grant()], { kind: 'no-card' }));
    try {
      await click(query(mounted.container, '[data-sign-in-grant-yes]'));
      await settle();
      expect(done).toEqual({ done: 1, refresh: 0 });
    } finally {
      await mounted.unmount();
    }
  });

  it('says why when the machine refuses the answer, and can be tried again', async () => {
    const world = rig([grant()], () => {
      throw new Error('the machine is busy');
    });
    const { mounted, done } = await open(world);
    try {
      await click(query(mounted.container, '[data-sign-in-grant-yes]'));
      await settle();
      expect(must(query(mounted.container, '[data-sign-in-grant-notice]'), 'notice').textContent).toBe(
        'the machine is busy',
      );
      expect(done).toEqual({ done: 0, refresh: 0 });
      expect(query(mounted.container, '[data-sign-in-grant-yes]')?.hasAttribute('disabled')).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });
});

describe('at strength passkey', () => {
  const passkeyCard = () => grant({ strength: 'passkey' });

  it('asks the passkey right after the yes, then sends the answer', async () => {
    const order: string[] = [];
    const world = rig([passkeyCard()]);
    const { mounted, done } = await open(world, async () => {
      order.push(`passkey after ${String(answers(world).length)} answers`);
      return true;
    });
    try {
      expect(must(query(mounted.container, '[data-sign-in-grant-passkey]'), 'passkey line').textContent).toBe(
        'Then you confirm with your passkey.',
      );
      await click(query(mounted.container, '[data-sign-in-grant-yes]'));
      await settle();
      expect(order).toEqual(['passkey after 0 answers']);
      expect(answers(world)).toHaveLength(1);
      expect(done.done).toBe(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('grants nothing when the passkey is not confirmed, and says so', async () => {
    const world = rig([passkeyCard()]);
    const { mounted, done } = await open(world, async () => false);
    try {
      await click(query(mounted.container, '[data-sign-in-grant-yes]'));
      await settle();
      expect(answers(world)).toHaveLength(0);
      expect(must(query(mounted.container, '[data-sign-in-grant-notice]'), 'notice').textContent).toBe(
        'The passkey was not confirmed. Nothing was granted.',
      );
      expect(done).toEqual({ done: 0, refresh: 0 });
    } finally {
      await mounted.unmount();
    }
  });

  it('asks no passkey for a no', async () => {
    let asked = 0;
    const world = rig([passkeyCard()], { kind: 'declined' });
    const { mounted } = await open(world, async () => {
      asked += 1;
      return true;
    });
    try {
      await click(query(mounted.container, '[data-sign-in-grant-no]'));
      await settle();
      expect(asked).toBe(0);
      expect(answers(world)).toHaveLength(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('offers no yes where this device cannot ask for a passkey, and says why', async () => {
    const world = rig([passkeyCard()]);
    const { mounted } = await open(world, undefined);
    try {
      expect(query(mounted.container, '[data-sign-in-grant-yes]')?.hasAttribute('disabled')).toBe(true);
      expect(must(query(mounted.container, '[data-sign-in-grant-passkey]'), 'line').textContent).toContain(
        'cannot ask for a passkey',
      );
      expect(answers(world)).toHaveLength(0);
    } finally {
      await mounted.unmount();
    }
  });

  it('uses the shell’s one prompt for the grant act through the modal’s own wiring', async () => {
    promptAnswers('yes');
    const seen: (readonly RequestKind[])[] = [];
    const Probe = () => {
      seen.push(useRequestKinds(DAEMON));
      return null;
    };
    const world = rig([passkeyCard()]);
    const source = await mount(
      <>
        <Probe />
        <SignInRequestSource client={world.client} daemon={DAEMON} />
      </>,
    );
    await settle();
    const [card] = (await seen.at(-1)?.[1]?.list()) ?? [];
    const drawn = await mount(card?.render({ onDone: () => undefined, onRefresh: () => undefined }) as ReactElement);
    try {
      await click(query(drawn.container, '[data-sign-in-grant-yes]'));
      await settle();
      expect(shellAsks()).toHaveLength(1);
      expect(shellAsks()[0]).toMatchObject({ daemon: DAEMON, request: { actId: 'approve-sign-in-grant' } });
      expect(shellAsks()[0]?.request.subject).toBeUndefined();
      expect(answers(world)).toHaveLength(1);
    } finally {
      await drawn.unmount();
      await source.unmount();
    }
  });
});
