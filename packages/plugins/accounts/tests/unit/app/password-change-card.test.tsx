/**
 * The password-change card in the Requests modal (W4-1b): ONE request names who asked, which account and which site, says what a yes does,
 * and offers exactly two choices; the yes asks the machine's passkey first, and the answer carries the choice and nothing else. No password
 * is on it, and nothing a ferret wrote reaches it.
 */
import type { ReactElement } from 'react';
import { describe, expect, it } from 'bun:test';
import { type RequestCard, useRequestKinds } from '@ferretry/app';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { SignInRequestSource } from '../../../app/features/sign-in-approval/request-kind.tsx';
import { passwordChangeKind } from '../../../app/features/sign-in-approval/password-change-kind.tsx';
import { changeOutcome, changeFacts, changeLead, CHANGE_STEPS } from '../../../app/lib/password-change-card.ts';
import { PasswordChangeCardSchema } from '../../../contract/routes/index.ts';
import { click, settle } from '../../support/app/dom-form.ts';
import { ACCOUNT_REQUEST_KINDS } from '../../support/app/request-kinds.ts';
import { DAEMON, installShellAsk, promptAnswers, shellAsks } from '../../support/app/shell-ask.ts';
import { mount, must } from '../../support/app/dom.ts';

installShellAsk();

const AT = '2026-12-21T10:00:00.000Z';
const CHANGE = `pc_${'1'.padStart(24, '0')}`;

const change = (patch: Record<string, unknown> = {}) =>
  PasswordChangeCardSchema.parse({
    id: CHANGE,
    ask: 'A7',
    account: { id: 'GITHUB', label: 'GitHub work' },
    host: 'github.com',
    askedBy: { kind: 'ferret', ferret: 'lizzette-id' },
    raisedAt: AT,
    ...patch,
  });

type Answer = { kind: 'answered'; choice: 'yes' | 'no' } | { kind: 'no-request' };

function rig(cards: readonly unknown[], answer: Answer | (() => never) = { kind: 'answered', choice: 'yes' }) {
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
        case 'GET /v1/password-changes':
          return { cards, running: [] };
        case 'GET /v1/ferrets':
          return [{ id: 'lizzette-id', name: 'Lizzette' }];
        case 'POST /v1/password-changes/:id/answer':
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

async function open(world: ReturnType<typeof rig>, askPasskey?: () => Promise<boolean>) {
  const [card] = await passwordChangeKind(world.client, askPasskey).list();
  const done = { done: 0 };
  const mounted = await mount(
    must(card, 'a card').render({
      onDone: () => {
        done.done += 1;
      },
      onRefresh: () => undefined,
    }) as ReactElement,
  );
  await settle();
  return { mounted, done, card: must(card, 'a card') as RequestCard };
}

const query = (root: Element, selector: string) => root.querySelector<HTMLElement>(selector);
const answers = (world: ReturnType<typeof rig>) => world.calls.filter(each => each.route.endsWith('/answer'));

describe('the password change kind', () => {
  it("lists the daemon's requests quietly, ranked with a grant, and follows ask changes", async () => {
    const world = rig([change()]);
    const kind = passwordChangeKind(world.client);
    const cards = await kind.list();
    expect(cards.map(each => [each.ask, each.title, each.pending, each.raisedAt])).toEqual([
      ['A7', 'Change a password', true, AT],
    ]);
    expect(cards.every(each => each.rank > 0 && each.rank < 1 && each.key === each.ask)).toBe(true);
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
    expect(await passwordChangeKind(world.client).list()).toEqual([]);
    expect(world.calls.map(each => each.route)).toEqual(['GET /v1/password-changes']);
  });

  it('joins the modal as a further kind of the same machine', async () => {
    const seen: (readonly unknown[])[] = [];
    const Probe = () => {
      seen.push(useRequestKinds(DAEMON));
      return null;
    };
    const mounted = await mount(
      <>
        <Probe />
        <SignInRequestSource client={rig([change()]).client} daemon={DAEMON} />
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
  it('opens with who asked, the account and the site, and says what a yes does', async () => {
    const { mounted } = await open(rig([change()]));
    try {
      expect(must(query(mounted.container, '[data-request-header]'), 'header').textContent).toBe(
        'Lizzette · GitHub work · github.com',
      );
      expect(must(query(mounted.container, '[data-password-change-lead]'), 'lead').textContent).toBe(
        'Lizzette asked to change the password of GitHub work on github.com.',
      );
      expect(must(query(mounted.container, '[data-password-change-steps]'), 'steps').textContent).toBe(CHANGE_STEPS);
      expect(mounted.container.textContent).toContain('You never see either');
    } finally {
      await mounted.unmount();
    }
  });

  it('names the owner as the asker when the owner asked, and holds no password anywhere', async () => {
    const card = change({ askedBy: { kind: 'owner' } });
    expect(changeFacts(card, 'Lizzette').ferret).toBe('You');
    expect(changeLead(card, 'Lizzette')).toBe('You asked to change the password of GitHub work on github.com.');
    expect(JSON.stringify([card, changeLead(card, 'x'), CHANGE_STEPS])).not.toMatch(/password":|hunter/u);
  });

  it('sends the choice for the request id and nothing else, with no passkey where nothing can ask', async () => {
    const world = rig([change()]);
    const { mounted, done } = await open(world);
    try {
      await click(query(mounted.container, '[data-password-change-yes]'));
      await settle();
      expect(answers(world)).toHaveLength(1);
      expect(answers(world)[0]).toMatchObject({ params: { id: CHANGE }, body: { choice: 'yes' }, quiet: false });
      expect(done.done).toBe(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('sends "no" for Not now and asks no passkey for it', async () => {
    const asked: string[] = [];
    const world = rig([change()], { kind: 'answered', choice: 'no' });
    const { mounted, done } = await open(world, async () => {
      asked.push('asked');
      return true;
    });
    try {
      await click(query(mounted.container, '[data-password-change-no]'));
      await settle();
      expect(answers(world)[0]?.body).toEqual({ choice: 'no' });
      expect(asked).toEqual([]);
      expect(done.done).toBe(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('asks the passkey right after the yes and sends nothing when it is dismissed', async () => {
    const world = rig([change()]);
    const { mounted, done } = await open(world, async () => false);
    try {
      await click(query(mounted.container, '[data-password-change-yes]'));
      await settle();
      expect(answers(world)).toHaveLength(0);
      expect(must(query(mounted.container, '[data-password-change-notice]'), 'notice').textContent).toBe(
        'The passkey was not confirmed, so nothing was changed.',
      );
      expect(done.done).toBe(0);
    } finally {
      await mounted.unmount();
    }
  });

  it("binds the yes to the sign-in grant act through the shell's one prompt", async () => {
    promptAnswers('yes');
    const world = rig([change()]);
    const mounted = await mount(<SignInRequestSource client={world.client} daemon={DAEMON} />);
    try {
      await settle();
      expect(shellAsks()).toEqual([]);
    } finally {
      await mounted.unmount();
    }
  });

  it("shows the daemon's refusal and stays open", async () => {
    const world = rig([change()], () => {
      throw new Error('That request is gone.');
    });
    const { mounted, done } = await open(world);
    try {
      await click(query(mounted.container, '[data-password-change-yes]'));
      await settle();
      expect(must(query(mounted.container, '[data-password-change-notice]'), 'notice').textContent).toContain('gone');
      expect(done.done).toBe(0);
    } finally {
      await mounted.unmount();
    }
  });
});

describe('what an answer means', () => {
  it("says each in the owner's words, and finishes the card", () => {
    expect(changeOutcome({ kind: 'answered', choice: 'yes' }, true)).toEqual({
      words: 'Changing it now. The account shows the result.',
      done: true,
    });
    expect(changeOutcome({ kind: 'answered', choice: 'no' }, false).words).toBe('Not changed. Nothing was typed.');
    expect(changeOutcome({ kind: 'no-request' }, true)).toEqual({ words: 'This request has ended.', done: true });
  });
});
