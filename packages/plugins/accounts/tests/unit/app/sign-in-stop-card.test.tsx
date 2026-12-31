/**
 * The stopped-sign-in card in the Requests modal (W1-17, https://ferretry-secrets.pages.dev/sign-in/ "Stuck?"): ONE request
 * per stop names which ferret, which account, site and profile; says where the machine stopped and why; shows the machine's
 * picture of its window; and offers exactly two choices. The answer carries the choice and nothing else.
 */
import type { ReactElement } from 'react';
import { describe, expect, it } from 'bun:test';
import { type RequestCard, useRequestKinds } from '@ferretry/app';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { SignInRequestSource } from '../../../app/features/sign-in-approval/request-kind.tsx';
import { signInStopKind } from '../../../app/features/sign-in-approval/sign-in-stop-kind.tsx';
import { STEP_WORDS } from '../../../app/lib/sign-in-stop-card.ts';
import { SIGN_IN_STOP_STEPS, SignInStopCardSchema } from '../../../contract/routes/index.ts';
import { click, settle } from '../../support/app/dom-form.ts';
import { ACCOUNT_REQUEST_KINDS } from '../../support/app/request-kinds.ts';
import { DAEMON, installShellAsk } from '../../support/app/shell-ask.ts';
import { mount, must } from '../../support/app/dom.ts';

installShellAsk();

const AT = '2026-12-18T10:00:00.000Z';
const PICTURE = 'iVBORw0KGgo=';
const STOP = `ss_${'1'.padStart(24, '0')}`;

const stop = (patch: Record<string, unknown> = {}) =>
  SignInStopCardSchema.parse({
    id: STOP,
    ask: 'A7',
    ferret: 'lizzette-id',
    profile: 'work',
    host: 'github.com',
    account: { id: 'ACC1', label: 'Work GitHub' },
    step: 'unknown',
    why: 'the page shows nothing this sign-in can read as a step',
    raisedAt: AT,
    picture: PICTURE,
    ...patch,
  });

type Answer = { kind: 'answered'; choice: 'finish' | 'stop' } | { kind: 'no-request' };

function rig(cards: readonly unknown[], answer: Answer | (() => never) = { kind: 'answered', choice: 'finish' }) {
  const calls: { route: string; quiet: boolean; params?: unknown; body?: Record<string, unknown> }[] = [];
  let changed: (() => void) | undefined;
  const client = {
    call: async (route: string, init?: { quiet?: boolean; params?: unknown; body?: Record<string, unknown> }) => {
      calls.push({
        route,
        quiet: init?.quiet === true,
        ...(init?.params === undefined ? {} : { params: init.params }),
        ...(init?.body === undefined ? {} : { body: init.body }),
      });
      switch (route) {
        case 'GET /v1/sign-in-stops':
          return { cards };
        case 'GET /v1/ferrets':
          return [{ id: 'lizzette-id', name: 'Lizzette' }];
        case 'POST /v1/sign-in-stops/:id/answer':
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

async function open(world: ReturnType<typeof rig>) {
  const [card] = await signInStopKind(world.client).list();
  const done = { done: 0, taken: 0 };
  const mounted = await mount(
    must(card, 'a card').render({
      onDone: () => {
        done.done += 1;
      },
      onTaken: () => {
        done.taken += 1;
      },
      onRefresh: () => undefined,
    }) as ReactElement,
  );
  await settle();
  return { mounted, done, card: must(card, 'a card') as RequestCard };
}

const query = (root: Element, selector: string) => root.querySelector<HTMLElement>(selector);
const answers = (world: ReturnType<typeof rig>) => world.calls.filter(each => each.route.endsWith('/answer'));

describe('the stopped sign-in kind', () => {
  it('lists the daemon’s requests quietly, and follows ask changes', async () => {
    const world = rig([stop()]);
    const kind = signInStopKind(world.client);
    const cards = await kind.list();
    expect(cards.map(each => [each.ask, each.title, each.pending, each.raisedAt])).toEqual([
      ['A7', 'Sign-in stopped', true, AT],
    ]);
    expect(cards.every(each => each.runsOutAt === undefined && each.key === each.ask)).toBe(true);
    expect(world.calls.every(each => each.quiet)).toBe(true);
    let heard = 0;
    const off = kind.subscribe?.(() => {
      heard += 1;
    });
    world.change();
    expect(heard).toBe(1);
    off?.();
    expect(world.listening()).toBe(false);
  });

  it('asks nothing else of the machine when nothing waits', async () => {
    const world = rig([]);
    expect(await signInStopKind(world.client).list()).toEqual([]);
    expect(world.calls.map(each => each.route)).toEqual(['GET /v1/sign-in-stops']);
  });

  it('joins the modal as a further kind of the same machine', async () => {
    const seen: (readonly unknown[])[] = [];
    const Probe = () => {
      seen.push(useRequestKinds(DAEMON));
      return null;
    };
    const world = rig([stop()]);
    const mounted = await mount(
      <>
        <Probe />
        <SignInRequestSource client={world.client} daemon={DAEMON} />
      </>,
    );
    try {
      await settle();
      expect(seen.at(-1) ?? []).toHaveLength(ACCOUNT_REQUEST_KINDS.length);
    } finally {
      await mounted.unmount();
    }
  });
});

describe('the card', () => {
  it('opens with the ferret, the account, the site and the profile', async () => {
    const { mounted } = await open(rig([stop()]));
    try {
      expect(must(query(mounted.container, '[data-request-header]'), 'header').textContent).toBe(
        'Lizzette · Work GitHub · github.com · work',
      );
    } finally {
      await mounted.unmount();
    }
  });

  it('says where the machine stopped and why, in the machine’s own words', async () => {
    const { mounted } = await open(
      rig([stop({ step: 'consent', why: 'the page asks for more than this recipe recorded' })]),
    );
    try {
      expect(must(query(mounted.container, '[data-sign-in-stop-lead]'), 'lead').textContent).toBe(
        'Lizzette’s sign-in to github.com stopped at a screen asking for permission: the page asks for more than this recipe recorded.',
      );
    } finally {
      await mounted.unmount();
    }
  });

  it('has words for every step the machine can stop at', () => {
    expect(Object.keys(STEP_WORDS).sort()).toEqual([...SIGN_IN_STOP_STEPS].sort());
  });

  it('draws the machine’s picture, covered boxes said, and not a word of the page', async () => {
    const { mounted } = await open(rig([stop()]));
    try {
      const picture = must(query(mounted.container, '[data-sign-in-stop-picture]'), 'picture');
      expect(picture.getAttribute('data-sign-in-stop-picture')).toBe('shown');
      expect(must(picture.querySelector('img'), 'image').getAttribute('src')).toBe(`data:image/png;base64,${PICTURE}`);
      expect(picture.textContent).toContain('Password and code boxes are covered');
    } finally {
      await mounted.unmount();
    }
  });

  it('says so when the browser could not take a picture, and still offers both choices', async () => {
    const { picture: _picture, ...bare } = stop();
    const { mounted } = await open(rig([bare]));
    try {
      const picture = must(query(mounted.container, '[data-sign-in-stop-picture]'), 'picture');
      expect(picture.getAttribute('data-sign-in-stop-picture')).toBe('none');
      expect(picture.querySelector('img')).toBeNull();
      expect(query(mounted.container, '[data-sign-in-stop-finish]')).not.toBeNull();
      expect(query(mounted.container, '[data-sign-in-stop-stop]')).not.toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('sends "finish" for I’ll finish it, carrying the request id and nothing but the choice', async () => {
    const world = rig([stop()]);
    const { mounted, done } = await open(world);
    try {
      await click(query(mounted.container, '[data-sign-in-stop-finish]'));
      await settle();
      expect(answers(world)).toEqual([
        { route: 'POST /v1/sign-in-stops/:id/answer', quiet: false, params: { id: STOP }, body: { choice: 'finish' } },
      ]);
      expect(done.done).toBe(1);
      // The machine took his press: the words he left in the box follow it, once.
      expect(done.taken).toBe(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('sends "stop" for Stop', async () => {
    const world = rig([stop()], { kind: 'answered', choice: 'stop' });
    const { mounted, done } = await open(world);
    try {
      await click(query(mounted.container, '[data-sign-in-stop-stop]'));
      await settle();
      expect(answers(world).map(each => each.body)).toEqual([{ choice: 'stop' }]);
      expect(done.done).toBe(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('finishes quietly when the request has already ended', async () => {
    const world = rig([stop()], { kind: 'no-request' });
    const { mounted, done } = await open(world);
    try {
      await click(query(mounted.container, '[data-sign-in-stop-stop]'));
      await settle();
      expect(done.done).toBe(1);
      // It had ended already: this press took nothing, so none of his words go along.
      expect(done.taken).toBe(0);
    } finally {
      await mounted.unmount();
    }
  });

  it('keeps the card and says why when the answer fails', async () => {
    const world = rig([stop()], () => {
      throw new Error('the machine is not reachable');
    });
    const { mounted, done } = await open(world);
    try {
      await click(query(mounted.container, '[data-sign-in-stop-finish]'));
      await settle();
      expect(done.done).toBe(0);
      expect(done.taken).toBe(0);
      expect(must(query(mounted.container, '[data-sign-in-stop-notice]'), 'notice').textContent).toBe(
        'the machine is not reachable',
      );
    } finally {
      await mounted.unmount();
    }
  });
});
