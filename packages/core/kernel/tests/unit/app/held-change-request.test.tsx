/**
 * THE `config-held` REQUEST CARD: the one Requests modal shows each held configuration change with Allow and Refuse. The ask
 * itself approves nothing, so the card acts through the kernel's own routes — Allow is `POST /v1/config/confirm`, Refuse is
 * `POST /v1/config/discard` — and says so when the change moved.
 */
import { describe, expect, it } from 'bun:test';
import {
  NOT_HERE_WORDS,
  RequestBody,
  type RequestCard,
  type RequestKind,
  requestOpens,
  useRequestKinds,
} from '@ferretry/app';
import { WaitsForYourOk } from '@ferretry/app/ui';
import { interact, mount, must, ShellContext, unseenFoot, WithViewPlace } from '@ferretry/app/testing';
import type { ComponentProps, ReactNode } from 'react';
import { ConfigChanged } from '../../../contract/index.ts';
import {
  type AskPasskey,
  HeldChangeCard,
  HeldChangeSource,
  heldChangeCard,
  heldChangeKind,
  EDITED_WORDS,
  NOT_CONFIRMED,
  REFUSE_ALSO_DROPS,
  movedSince,
  seenEdits,
  NO_ALSO_TAKES_BACK,
  UNKNOWN_AUTHOR,
} from '../../../app/config-files/held-change-request.tsx';
import type { ConfigPending } from '../../../app/config-files/api.ts';
import { CANNOT_ALLOW_WORDS } from '../../../app/config-files/cannot-allow.ts';
import type { KernelClient } from '../../../app/lib/client.ts';
import { recordingClient, Refusal } from '../../support/app-client.ts';

const pending = {
  path: 'voice.yaml',
  etag: 'etag-1',
  changes: ['raises the limit from 5 to 50'],
  ask: 'A7',
  madeByLine: 'Made by the ferret :wren (named by its session credential).',
};

/** The machine wants the passkey for this act: no minute runs, or the act always asks. */
const wantsPasskey = () =>
  new Refusal(403, 'grant_step_up_required', 'step up', { code: 'grant_step_up_required', demand: {} });

const status = (held: readonly object[]) => ({ directory: '/h/config', files: [], issues: [], pending: held });

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};

function card(
  reply: (route: string) => unknown,
  held: ConfigPending = pending,
  extra: {
    readonly edited?: boolean;
    readonly reviewTo?: string;
    readonly askPasskey?: AskPasskey;
    readonly warnings?: ComponentProps<typeof HeldChangeCard>['warnings'];
  } = {},
) {
  const recorded = recordingClient(route => reply(route));
  const done: string[] = [];
  const element: ReactNode = (
    <HeldChangeCard
      client={recorded.client}
      pending={held}
      {...(extra.edited === undefined ? {} : { edited: extra.edited })}
      {...(extra.reviewTo === undefined ? {} : { reviewTo: extra.reviewTo })}
      {...(extra.warnings === undefined ? {} : { warnings: extra.warnings })}
      {...(extra.askPasskey === undefined ? {} : { askPasskey: extra.askPasskey })}
      onLooked={etag => void done.push(`looked ${etag}`)}
      onDone={() => void done.push('done')}
      onRefresh={() => void done.push('refresh')}
    />
  );
  return { ...recorded, done, element };
}

const press = async (root: HTMLElement, selector: string): Promise<void> => {
  await interact(() => must(root.querySelector<HTMLButtonElement>(selector), selector).click());
  await settle();
};

describe('the card of one held change', () => {
  it('shows the file, the daemon’s sentences and who made it', async () => {
    const w = card(() => ({}));
    const view = await mount(w.element);
    const text = view.container.textContent ?? '';
    expect(text).toContain('voice.yaml');
    expect(text).toContain('raises the limit from 5 to 50');
    expect(text).toContain('Made by the ferret :wren (named by its session credential).');
    expect(w.calls).toEqual([]);
    await view.unmount();
  });

  it('draws the file’s warnings beside Allow, with each fix, and draws nothing extra when there are none', async () => {
    const warning = {
      severity: 'warning' as const,
      path: 'voice.yaml',
      message:
        'Not in effect yet: how many lesson miners one run may start (maxMinersPerRun). This version does not use it; a later update may, with the value that stands here.',
      fix: 'Do not rely on it today. Write only a value that may hold later, or take it out.',
    };
    const withWarning = await mount(card(() => ({}), pending, { warnings: [warning] }).element);
    const text = withWarning.container.textContent ?? '';
    expect(text).toContain(
      'Not in effect yet: how many lesson miners one run may start (maxMinersPerRun). This version does not use it; a later update may, with the value that stands here.',
    );
    expect(text).toContain('Do not rely on it today');
    expect(withWarning.container.querySelectorAll('[data-config-issue="warning"]')).toHaveLength(1);
    await withWarning.unmount();
    const bare = await mount(card(() => ({})).element);
    expect(bare.container.querySelector('[data-config-issues]')).toBeNull();
    await bare.unmount();
  });

  it('is not allowed unseen: at the foot of the window only No stands until the end of the card was in sight', async () => {
    const foot = async (change: ConfigPending) => {
      const w = card(route => (route === 'GET /v1/config/status' ? status([change]) : {}));
      const [listed] = await heldChangeKind(w.client, 'seen-m').list();
      return await unseenFoot(must(listed, 'a card'));
    };
    expect(await foot({ ...pending, alone: true })).toEqual({ look: true, atOnce: ['No'], other: [] });
    // A No that may drop more than the card names waits for the end too, also where nothing can be allowed.
    expect(await foot(pending)).toEqual({ look: true, atOnce: [], other: [] });
    const refused = { ...pending, changes: [`a change: ${CANNOT_ALLOW_WORDS}`] };
    expect(await foot(refused)).toEqual({ look: true, atOnce: [], other: [] });
    expect(await foot({ ...refused, alone: true })).toEqual({ look: false, atOnce: ['No'], other: [] });
  });

  it('the Requests list hands each held file only its own warnings', async () => {
    const warn = (path: string) => ({ severity: 'warning', path, message: `warning of ${path}`, fix: 'f' });
    const w = card(route =>
      route === 'GET /v1/config/status'
        ? {
            ...status([pending, { ...pending, path: 'limits.yaml', etag: 'e2' }]),
            issues: [warn('voice.yaml'), warn('limits.yaml'), { ...warn('voice.yaml'), severity: 'error' }],
          }
        : {},
    );
    const cards = await heldChangeKind(w.client, 'warn-m').list();
    const first = await mount(<>{cards[0]?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    const text = first.container.textContent ?? '';
    expect(text).toContain('warning of voice.yaml');
    expect(text).not.toContain('warning of limits.yaml');
    expect(first.container.querySelectorAll('[data-config-issue]')).toHaveLength(1);
    await first.unmount();
  });

  it('says plainly when who made it is not known (the daemon named nobody)', async () => {
    const { madeByLine: _gone, ...bare } = pending;
    const w = card(() => ({}), bare);
    const view = await mount(w.element);
    expect(view.container.querySelector('[data-held-change-author]')?.textContent).toBe(UNKNOWN_AUTHOR);
    expect(UNKNOWN_AUTHOR).toContain('not known');
    expect(UNKNOWN_AUTHOR).toContain("outside Ferretry's agent door");
    // Who made it is the one fact never folded: the small line says it with Details still closed.
    expect(view.container.querySelector('[data-held-change-asked]')?.textContent).toBe(
      'Changed outside Ferretry, not known by whom',
    );
    expect(view.container.querySelector('[data-held-change-details]')?.hasAttribute('open')).toBe(false);
    await view.unmount();
  });

  it('draws the daemon’s own sentence about the owner’s save or a later change nobody claimed, as it is', async () => {
    const line = 'Made by the ferret :wren (named by its session credential), and a later change nobody claimed.';
    const view = await mount(card(() => ({}), { ...pending, madeByLine: line }).element);
    expect(view.container.querySelector('[data-held-change-author]')?.textContent).toBe(line);
    await view.unmount();
  });

  it('Allow confirms through the confirm route with the path and the etag it read, then is done', async () => {
    const w = card(() => ({ path: 'voice.yaml', confirmed: true }));
    const view = await mount(w.element);
    await press(view.container, '[data-held-change-allow]');
    expect(w.calls).toEqual([
      { route: 'POST /v1/config/confirm', init: { body: { path: 'voice.yaml', etag: 'etag-1' } } },
    ]);
    expect(w.done).toEqual(['done']);
    await view.unmount();
  });

  it('once decided it says what happened and offers neither Allow nor Refuse again', async () => {
    for (const [button, reply, said] of [
      ['allow', { path: 'voice.yaml', confirmed: true }, 'Saved. Some changes count only after a restart.'],
      ['refuse', { path: 'voice.yaml', discarded: true }, 'Refused. The earlier version stays in effect.'],
    ] as const) {
      const w = card(() => reply);
      const view = await mount(w.element);
      await press(view.container, `[data-held-change-${button}]`);
      expect(view.container.querySelector('[role="status"]')?.textContent).toBe(said);
      expect(view.container.querySelectorAll('button')).toHaveLength(0);
      expect(view.container.textContent).not.toContain('until you decide');
      await view.unmount();
    }
    expect(heldChangeCard(recordingClient(() => ({})).client, pending).leaveAfterMs).toBeGreaterThan(0);
  });

  it("may be drawn whole in the asking ferret's chat: it says so, names the ferret by its session id, and holds no field", () => {
    const client = recordingClient(() => ({})).client;
    const named = heldChangeCard(client, { ...pending, ferret: 'f-wren' });
    expect(named.anywhere).toBe(true);
    expect(named.from).toBe('f-wren');
    // A change nobody's ferret made (the person's own save) belongs to no chat.
    expect(heldChangeCard(client, { ...pending, etag: 'etag-2' }).from).toBeUndefined();
  });

  it('Allow is tried first: inside the minute the machine takes it and no passkey is asked', async () => {
    const asked: string[] = [];
    const w = card(() => ({ path: 'voice.yaml', confirmed: true }), pending, {
      askPasskey: async path => {
        asked.push(path);
        return true;
      },
    });
    const view = await mount(w.element);
    await press(view.container, '[data-held-change-allow]');
    expect(asked).toEqual([]);
    expect(w.calls.map(call => call.route)).toEqual(['POST /v1/config/confirm']);
    expect(w.done).toEqual(['done']);
    await view.unmount();
  });

  it('a refusal that wants the passkey opens it once for this file and sends the same Allow once more', async () => {
    const order: string[] = [];
    let first = true;
    const w = card(
      route => {
        order.push(route);
        if (first) {
          first = false;
          return wantsPasskey();
        }
        return { path: 'voice.yaml', confirmed: true };
      },
      pending,
      {
        askPasskey: async path => {
          order.push(`passkey ${path}`);
          return true;
        },
      },
    );
    const view = await mount(w.element);
    await press(view.container, '[data-held-change-allow]');
    expect(order).toEqual(['POST /v1/config/confirm', 'passkey voice.yaml', 'POST /v1/config/confirm']);
    expect(w.done).toEqual(['done']);
    await view.unmount();
  });

  it('a dismissed passkey sends nothing more, says that the change still waits, and Allow can be pressed again', async () => {
    const w = card(() => wantsPasskey(), pending, { askPasskey: async () => false });
    const view = await mount(w.element);
    await press(view.container, '[data-held-change-allow]');
    expect(w.calls.map(call => call.route)).toEqual(['POST /v1/config/confirm']);
    expect(view.container.querySelector('[data-held-change-failed]')?.textContent).toBe(NOT_CONFIRMED);
    expect(view.container.querySelector<HTMLButtonElement>('[data-held-change-allow]')?.disabled).toBe(false);
    expect(w.done).not.toContain('done');
    await view.unmount();
  });

  it('any other refusal opens no prompt and says its reason; a second demand for the passkey after it was given is not asked again', async () => {
    const asked: string[] = [];
    const reasoned = card(
      () => ({ path: 'voice.yaml', confirmed: false, reason: 'The file changed since.' }),
      pending,
      {
        askPasskey: async path => {
          asked.push(path);
          return true;
        },
      },
    );
    const one = await mount(reasoned.element);
    await press(one.container, '[data-held-change-allow]');
    expect(asked).toEqual([]);
    expect(one.container.querySelector('[data-held-change-failed]')?.textContent).toBe('The file changed since.');
    await one.unmount();
    const twice = card(() => wantsPasskey(), pending, {
      askPasskey: async path => {
        asked.push(path);
        return true;
      },
    });
    const two = await mount(twice.element);
    await press(two.container, '[data-held-change-allow]');
    expect(asked).toEqual(['voice.yaml']);
    expect(twice.calls.map(call => call.route)).toEqual(['POST /v1/config/confirm', 'POST /v1/config/confirm']);
    expect(two.container.querySelector('[data-held-change-failed]')?.textContent).toBe(NOT_CONFIRMED);
    await two.unmount();
  });

  it('Refuse asks for no passkey', async () => {
    const asked: string[] = [];
    const w = card(() => ({ path: 'voice.yaml', discarded: true }), pending, {
      askPasskey: async path => {
        asked.push(path);
        return true;
      },
    });
    const view = await mount(w.element);
    await press(view.container, '[data-held-change-refuse]');
    expect(asked).toEqual([]);
    expect(w.done).toEqual(['done']);
    await view.unmount();
  });

  it('Refuse drops through the discard route, and never touches confirm', async () => {
    const w = card(() => ({ path: 'voice.yaml', discarded: true }));
    const view = await mount(w.element);
    await press(view.container, '[data-held-change-refuse]');
    expect(w.calls).toEqual([
      { route: 'POST /v1/config/discard', init: { body: { path: 'voice.yaml', etag: 'etag-1' } } },
    ]);
    expect(w.done).toEqual(['done']);
    await view.unmount();
  });

  it('a change that moved says so and asks the list to be read again, on Allow and on Refuse', async () => {
    for (const [selector, reply] of [
      ['[data-held-change-allow]', { path: 'voice.yaml', confirmed: false }],
      ['[data-held-change-refuse]', { path: 'voice.yaml', discarded: false }],
    ] as const) {
      const w = card(() => reply);
      const view = await mount(w.element);
      await press(view.container, selector);
      expect(view.container.querySelector('[data-held-change-failed]')?.textContent).toContain(
        'no longer the one waiting',
      );
      expect(w.done).toEqual(['refresh']);
      await view.unmount();
    }
  });

  it('a refusal (a passkey the daemon will not take, a grant) is its own sentence and nothing is done', async () => {
    const w = card(() => Object.assign(new Error('this device may not confirm a held edit'), { status: 403 }));
    const view = await mount(w.element);
    await press(view.container, '[data-held-change-allow]');
    expect(view.container.querySelector('[data-held-change-failed]')?.textContent).toBe(
      'this device may not confirm a held edit',
    );
    expect(w.done).toEqual(['refresh']);
    await view.unmount();
  });
});

describe('the line about what No also takes back', () => {
  const the = (container: HTMLElement): string | undefined =>
    container.querySelector('[data-held-change-refuse-drops]')?.textContent ?? undefined;

  it('stays inside Details only when the daemon says the edit is alone', async () => {
    const view = await mount(card(() => ({}), { ...pending, ferretName: 'wren', alone: true }).element);
    expect(the(view.container)).toBeUndefined();
    expect(view.container.querySelector('[data-held-change-details]')?.textContent).toContain(REFUSE_ALSO_DROPS);
    await view.unmount();
  });

  it('stands in sight in every other case: who made it is no proof that nothing else was saved', async () => {
    for (const extra of [
      { ferretName: 'wren' },
      { ownSave: true },
      { ferretName: 'wren', alsoOwnSave: true },
      { ferretName: 'wren', alsoOutside: true },
      { ownSave: true, alsoOutside: true },
      {},
    ]) {
      const view = await mount(card(() => ({}), { ...pending, ...extra }).element);
      expect(the(view.container)).toBe(NO_ALSO_TAKES_BACK);
      await view.unmount();
    }
  });
});

describe('an edit that moved under the card', () => {
  it('keeps Refuse off too until the owner looked again, and says before what Refuse also drops', async () => {
    const w = card(() => ({ path: 'voice.yaml', discarded: true }), pending, { edited: true });
    const view = await mount(w.element);
    // One short line stays in sight; the whole sentence is under Details.
    expect(view.container.querySelector('[data-held-change-refuse-drops]')?.textContent).toBe(NO_ALSO_TAKES_BACK);
    expect(view.container.querySelector('[data-held-change-details]')?.textContent).toContain(REFUSE_ALSO_DROPS);
    const refuse = must(view.container.querySelector<HTMLButtonElement>('[data-held-change-refuse]'), 'refuse');
    expect(refuse.disabled).toBe(true);
    await press(view.container, '[data-held-change-refuse]');
    expect(w.calls).toEqual([]);
    await press(view.container, '[data-held-change-looked]');
    await press(view.container, '[data-held-change-refuse]');
    expect(w.calls).toEqual([
      { route: 'POST /v1/config/discard', init: { body: { path: 'voice.yaml', etag: 'etag-1' } } },
    ]);
    await view.unmount();
  });

  it('says so, keeps Allow off, and Allow cannot be pressed through until the owner looked again', async () => {
    const w = card(() => ({ path: 'voice.yaml', confirmed: true }), pending, { edited: true });
    const view = await mount(w.element);
    expect(view.container.querySelector('[data-held-change-edited]')?.textContent).toBe(EDITED_WORDS);
    const allow = must(view.container.querySelector<HTMLButtonElement>('[data-held-change-allow]'), 'allow');
    expect(allow.disabled).toBe(true);
    await press(view.container, '[data-held-change-allow]');
    expect(w.calls).toEqual([]);
    // The owner looks again, on purpose: that etag is now the one they have seen.
    await press(view.container, '[data-held-change-looked]');
    expect(w.done).toEqual(['looked etag-1']);
    expect(view.container.querySelector<HTMLButtonElement>('[data-held-change-allow]')?.disabled).toBe(false);
    await press(view.container, '[data-held-change-allow]');
    expect(w.calls).toEqual([
      { route: 'POST /v1/config/confirm', init: { body: { path: 'voice.yaml', etag: 'etag-1' } } },
    ]);
    await view.unmount();
  });

  it('an unedited card has Allow on and no warning', async () => {
    const view = await mount(card(() => ({})).element);
    expect(view.container.querySelector('[data-held-change-edited]')).toBeNull();
    expect(view.container.querySelector<HTMLButtonElement>('[data-held-change-allow]')?.disabled).toBe(false);
    await view.unmount();
  });

  it('links the file in Settings › Files, and following the link counts as looking again', async () => {
    const w = card(() => ({}), pending, { edited: true, reviewTo: '/d/m1/settings/kernel/files' });
    const view = await mount(w.element);
    const link = must(view.container.querySelector<HTMLAnchorElement>('[data-held-change-review]'), 'review');
    expect(link.getAttribute('href')).toBe('/d/m1/settings/kernel/files');
    await interact(() => link.click());
    expect(w.done).toEqual(['looked etag-1']);
    expect(view.container.querySelector<HTMLButtonElement>('[data-held-change-allow]')?.disabled).toBe(false);
    await view.unmount();
  });

  it('the kind marks the second etag of one path as edited, and not a card first seen at that etag', async () => {
    let etag = 'one';
    const w = card(route =>
      route === 'GET /v1/config/status' ? status([{ ...pending, path: 'moved.yaml', etag }]) : {},
    );
    const kind = heldChangeKind(w.client, 'm1');
    const first = await kind.list();
    etag = 'two';
    const second = await kind.list();
    const drawn = await mount(<>{first[0]?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    expect(drawn.container.querySelector('[data-held-change-edited]')).toBeNull();
    expect(drawn.container.querySelector('[data-held-change-review]')?.getAttribute('href')).toBe(
      '/d/m1/settings/kernel/files',
    );
    await drawn.unmount();
    const moved = await mount(<>{second[0]?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    expect(moved.container.querySelector('[data-held-change-edited]')).not.toBeNull();
    expect(moved.container.querySelector<HTMLButtonElement>('[data-held-change-allow]')?.disabled).toBe(true);
    await moved.unmount();
  });
});

/** The edited warning of the card a kind lists for `path`, drawn. */
const editedOf = async (
  card: { render: (own: { onDone: () => void; onRefresh: () => void }) => ReactNode } | undefined,
) => {
  const drawn = await mount(<>{card?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
  const edited = drawn.container.querySelector('[data-held-change-edited]') !== null;
  const allow = drawn.container.querySelector<HTMLButtonElement>('[data-held-change-allow]')?.disabled;
  await drawn.unmount();
  return { edited, allow };
};

describe('what the owner was first shown is not forgotten by a read', () => {
  it('a swap through a moment when nothing is held is still an edit (harmless -> text in effect -> bad)', async () => {
    let held: readonly object[] = [{ ...pending, path: 'swap.yaml', etag: 'harmless' }];
    const w = card(route => (route === 'GET /v1/config/status' ? status(held) : {}));
    const kind = heldChangeKind(w.client, 'swap-m');
    const first = await kind.list();
    expect(await editedOf(first[0])).toEqual({ edited: false, allow: false });
    // The text already in effect is written back: nothing is held, and the card reads that.
    held = [];
    expect(await kind.list()).toEqual([]);
    // The bad text is held under the same words.
    held = [{ ...pending, path: 'swap.yaml', etag: 'bad' }];
    const back = await kind.list();
    expect(await editedOf(back[0])).toEqual({ edited: true, allow: true });
  });

  it('two machines with one path: one machine’s read neither clears the other’s memory nor makes a false alarm', async () => {
    let a: readonly object[] = [];
    let b: readonly object[] = [{ ...pending, path: 'both.yaml', etag: 'b1' }];
    const wa = card(route => (route === 'GET /v1/config/status' ? status(a) : {}));
    const wb = card(route => (route === 'GET /v1/config/status' ? status(b) : {}));
    const kindA = heldChangeKind(wa.client, 'two-a');
    const kindB = heldChangeKind(wb.client, 'two-b');
    expect(await editedOf((await kindB.list())[0])).toEqual({ edited: false, allow: false });
    // A reads and lists nothing: B's memory stays.
    await kindA.list();
    b = [{ ...pending, path: 'both.yaml', etag: 'b2' }];
    expect(await editedOf((await kindB.list())[0])).toEqual({ edited: true, allow: true });
    // A's first edit of the same path is a first sight, never an alarm.
    a = [{ ...pending, path: 'both.yaml', etag: 'a1' }];
    expect(await editedOf((await kindA.list())[0])).toEqual({ edited: false, allow: false });
  });

  it('the same etag with other words is edited (a value-free sentence, or a removal that loses something else)', async () => {
    let held: readonly object[] = [
      { ...pending, path: 'words.yaml', etag: 'same', changes: ['raises the limit from 1 to 2'] },
    ];
    const w = card(route => (route === 'GET /v1/config/status' ? status(held) : {}));
    const kind = heldChangeKind(w.client, 'words-m');
    await kind.list();
    held = [{ ...pending, path: 'words.yaml', etag: 'same', changes: ['raises the limit from 1 to 99'] }];
    expect(await editedOf((await kind.list())[0])).toEqual({ edited: true, allow: true });
  });

  it('is cleared only by the owner’s own Allow or Refuse on this card: the next edit is a first sight again', async () => {
    let etag = 'one';
    const w = card(route =>
      route === 'GET /v1/config/status'
        ? status([{ ...pending, path: 'done.yaml', etag }])
        : { path: 'done.yaml', confirmed: true },
    );
    const kind = heldChangeKind(w.client, 'done-m');
    const first = await kind.list();
    const drawn = await mount(<>{first[0]?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    await press(drawn.container, '[data-held-change-allow]');
    await drawn.unmount();
    etag = 'two';
    expect(await editedOf((await kind.list())[0])).toEqual({ edited: false, allow: false });
  });
});

describe('the cards a long-open page has seen are bounded', () => {
  it('lists far more held changes than the memory keeps, and each card still draws', async () => {
    const many = Array.from({ length: 230 }, (_, index) => ({
      ...pending,
      path: `many${String(index)}.yaml`,
      etag: 'm',
    }));
    const w = card(route => (route === 'GET /v1/config/status' ? status(many) : {}));
    const kind = heldChangeKind(w.client, 'many-m');
    const cards = await kind.list();
    expect(cards).toHaveLength(230);
    expect((await kind.list()).map(each => each.key)).toEqual(cards.map(each => each.key));
  });
});

describe('the memory of what was shown', () => {
  const one = { etag: 'e1', changes: ['a'] };

  it('is bounded: past the cap the oldest path is forgotten', () => {
    const memory = seenEdits(2);
    memory.first('m', 'a.yaml', one);
    memory.first('m', 'b.yaml', one);
    memory.first('m', 'c.yaml', one);
    expect(memory.size()).toBe(2);
    expect(memory.first('m', 'a.yaml', { etag: 'e2', changes: ['a'] })).toBeUndefined();
    expect(memory.first('m', 'c.yaml', one)).toEqual(one);
  });

  it('keeps one entry per machine and path, replaces it when the owner looked again, and forgets it on forget', () => {
    const memory = seenEdits();
    expect(memory.first('m1', 'a.yaml', one)).toBeUndefined();
    expect(memory.first('m2', 'a.yaml', { etag: 'x', changes: ['b'] })).toBeUndefined();
    expect(memory.first('m1', 'a.yaml', { etag: 'e9', changes: ['z'] })).toEqual(one);
    memory.looked('m1', 'a.yaml', { etag: 'e9', changes: ['z'] });
    expect(memory.first('m1', 'a.yaml', one)).toEqual({ etag: 'e9', changes: ['z'] });
    memory.forget('m1', 'a.yaml');
    expect(memory.first('m1', 'a.yaml', one)).toBeUndefined();
    expect(memory.size()).toBe(2);
  });

  it('says an edit moved when its etag or its words differ, never for a first sight', () => {
    expect(movedSince(undefined, one)).toBe(false);
    expect(movedSince(one, { etag: 'e1', changes: ['a'] })).toBe(false);
    expect(movedSince(one, { etag: 'e2', changes: ['a'] })).toBe(true);
    expect(movedSince(one, { etag: 'e1', changes: ['b'] })).toBe(true);
    expect(movedSince(one, { etag: 'e1', changes: ['a', 'b'] })).toBe(true);
  });
});

describe('a removal', () => {
  const removal = { path: 'limits.yaml', etag: 'absent:d1', removal: true, changes: ['lifts the limit from 9 to 10'] };

  it('draws "The removal of" from the removal flag, not from the etag', async () => {
    const view = await mount(card(() => ({}), removal).element);
    const text = view.container.textContent ?? '';
    // The title cannot name the file of a removal, so the small line under it does; the Details say it is to be removed.
    expect(view.container.querySelector('[data-held-change-asked]')?.textContent).toStartWith('limits.yaml: ');
    expect(text).toContain('(to be removed)');
    await view.unmount();
  });
});

describe('the kind', () => {
  it('lists one card per held change, named by its path and etag, with its Request as the ask', async () => {
    const w = card(route =>
      route === 'GET /v1/config/status' ? status([pending, { ...pending, path: 'limits.yaml' }]) : {},
    );
    const cards = await heldChangeKind(w.client).list();
    expect(cards.map(each => each.title)).toEqual(['Allow this change?', 'Allow this change?']);
    expect(cards[0]).toMatchObject({ key: 'config-held:voice.yaml@etag-1', ask: 'A7', pending: true });
    expect(w.calls).toEqual([{ route: 'GET /v1/config/status', init: {} }]);
  });

  it('a card keeps the instant it was first seen, and has no ask when the daemon named none', () => {
    const w = card(() => ({}));
    const bare = { path: 'a.yaml', etag: 'e', changes: ['x'] };
    const first = heldChangeCard(w.client, bare);
    expect('ask' in first).toBe(false);
    expect(heldChangeCard(w.client, bare).raisedAt).toBe(first.raisedAt);
  });

  it('is told of a change by the kernel’s own config frame', async () => {
    const w = card(() => ({}));
    const seen: string[] = [];
    const stop = heldChangeKind(w.client).subscribe?.(() => void seen.push('changed'));
    w.emit(ConfigChanged, { plugin: 'voice', path: 'voice.yaml', state: 'held', etag: 'e' });
    expect(seen).toEqual(['changed']);
    stop?.();
  });

  it('with no way to subscribe it hears nothing and stops nothing', () => {
    const stop = heldChangeKind({ call: async () => ({}) as never }).subscribe?.(() => undefined);
    expect(stop?.()).toBeUndefined();
  });
});

describe('the background source', () => {
  it('registers the kind for its machine while mounted, and draws nothing; the card it lists draws itself', async () => {
    const w = card(route => (route === 'GET /v1/config/status' ? status([pending]) : {}));
    let seen: readonly RequestKind[] = [];
    function Probe() {
      seen = useRequestKinds('daemon-1');
      return null;
    }
    const view = await mount(
      <>
        <HeldChangeSource daemon="daemon-1" client={w.client} />
        <Probe />
      </>,
    );
    expect(view.container.innerHTML).toBe('');
    expect(seen).toHaveLength(1);
    const cards = await seen[0]?.list();
    expect(cards?.[0]?.title).toBe('Allow this change?');
    const drawn = await mount(<>{cards?.[0]?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    expect(drawn.container.textContent).toContain('raises the limit from 5 to 50');
    await drawn.unmount();
    await view.unmount();
    expect(seen).toHaveLength(1);
  });

  it('on a device that may not answer the card says so in the place of what it asks for', async () => {
    let seen: readonly RequestKind[] = [];
    function Probe() {
      seen = useRequestKinds('daemon-1');
      return null;
    }
    const asked: string[] = [];
    const place = {
      authorityOf: (route: string) => {
        asked.push(route);
        return { kind: 'refused', refusal: 'device-not-granted' };
      },
    };
    const limited = card(route => (route === 'GET /v1/config/status' ? status([pending]) : {}));
    const view = await mount(
      <WithViewPlace place={place as never}>
        <HeldChangeSource client={limited.client} daemon="daemon-1" />
        <Probe />
      </WithViewPlace>,
    );
    const [held] = (await seen[0]?.list()) ?? [];
    expect(new Set(asked)).toEqual(new Set(['POST /v1/config/confirm']));
    expect(held?.notHere).toBe(true);
    const drawn = await mount(
      <RequestBody
        card={held as RequestCard}
        live
        onDone={() => undefined}
        onRefresh={() => undefined}
        surface="window"
      />,
    );
    expect(drawn.container.textContent).toContain(NOT_HERE_WORDS);
    expect(drawn.container.textContent).toContain('raises the limit from 5 to 50');
    expect(drawn.container.querySelector('[data-held-change-allow], [data-held-change-refuse]')).toBeNull();
    await drawn.unmount();
    await view.unmount();
  });
});

describe('what the pages hear of the files that wait', () => {
  const twoOfOne = [
    { path: 'logins/a.yaml', etag: 'e1', changes: ['x'], set: 'wren' },
    { path: 'logins/b.yaml', etag: 'e2', changes: ['y'], set: 'wren', ask: 'A9' },
  ];

  it('each held file with the Request that decides it: files asked about together share one, and one with no ask goes by its card', async () => {
    let held: readonly object[] = [pending, ...twoOfOne, { path: 'usage.yaml', etag: 'e3', changes: ['z'] }];
    const w = card(route => (route === 'GET /v1/config/status' ? status(held) : {}));
    let kinds: readonly RequestKind[] = [];
    function Probe() {
      kinds = useRequestKinds('daemon-1');
      return null;
    }
    const files = ['voice.yaml', 'logins/a.yaml', 'logins/b.yaml', 'usage.yaml'];
    const view = await mount(
      <>
        <HeldChangeSource daemon="daemon-1" client={w.client} />
        <Probe />
        {files.map(file => (
          <WaitsForYourOk key={file} daemon="daemon-1" file={file} />
        ))}
      </>,
    );
    const opened = async (): Promise<readonly (string | undefined)[]> => {
      const asks: (string | undefined)[] = [];
      for (const button of view.container.querySelectorAll('button')) {
        await interact(() => button.click());
        asks.push(requestOpens.take('daemon-1'));
      }
      return asks;
    };
    let cards: Awaited<ReturnType<RequestKind['list']>> = [];
    await interact(async () => {
      cards = (await kinds[0]?.list()) ?? [];
    });
    const asks = await opened();
    expect(asks).toEqual(['A7', 'A9', 'A9', 'config-held:usage.yaml@e3']);
    // Every name a page opens is the name of a card the window has; the key is never passed off as an ask of the machine.
    for (const ask of asks) expect(cards.flatMap(each => [each.ask, each.key])).toContain(ask);
    expect(cards.map(each => each.ask).filter(ask => ask?.startsWith('config-held') === true)).toEqual([]);
    // Decided, on this device or another: the lines go.
    held = [];
    await interact(async () => void (await kinds[0]?.list()));
    expect(view.container.innerHTML).toBe('');
    await view.unmount();
  });

  it('of two reads at once only the newest says what waits, whichever answers last', async () => {
    const answers: ((value: object) => void)[] = [];
    const client: KernelClient = {
      call: async () => await new Promise<object>(resolve => void answers.push(resolve)),
      subscribe: () => () => undefined,
    } as never;
    const line = await mount(<WaitsForYourOk daemon="daemon-3" file="voice.yaml" />);
    const kind = heldChangeKind(client, 'daemon-3');
    const both = [kind.list(), kind.list()];
    // The newer read finds it decided; the older one, from before the answer, comes last.
    await interact(async () => {
      answers[1]?.(status([]));
      await both[1];
      answers[0]?.(status([pending]));
      await both[0];
    });
    expect(line.container.textContent).toBe('');
    await line.unmount();
  });

  it('a read that fails is no answer: the line stays and no page is told; a machine that went takes the line, and is no answer either', async () => {
    let broken = false;
    const w = card(route => {
      if (broken) throw new Error('this machine did not answer');
      return route === 'GET /v1/config/status' ? status([pending]) : {};
    });
    let answered = 0;
    const line = await mount(<WaitsForYourOk daemon="daemon-2" file="voice.yaml" onAnswered={() => (answered += 1)} />);
    let kinds: readonly RequestKind[] = [];
    function Probe() {
      kinds = useRequestKinds('daemon-2');
      return null;
    }
    const view = await mount(
      <>
        <HeldChangeSource daemon="daemon-2" client={w.client} />
        <Probe />
      </>,
    );
    const read = async (): Promise<void> =>
      await interact(async () => void (await kinds[0]?.list().catch(() => undefined)));
    await read();
    expect(line.container.textContent).toContain('Waiting for your OK');
    broken = true;
    await read();
    expect(line.container.textContent).toContain('Waiting for your OK');
    await view.unmount();
    await interact(() => undefined);
    expect(line.container.textContent).toBe('');
    expect(answered).toBe(0);
    await line.unmount();
  });
});

describe('Allow from a paired device', () => {
  // The client a background view is handed never opens the passkey prompt, so the card has to ask the shell itself: this
  // drives the card the mounted source lists, with only the shell's passkey handler stood in.
  const allowThrough = async (answer: () => Promise<boolean>) => {
    const asked: unknown[] = [];
    const runtime = {
      daemons: { get: (id: string) => ({ daemonId: id }) },
      noteConfirmed: () => undefined,
      passkey: () => ({
        handler: {
          ask: async (daemon: unknown, request: unknown) => {
            asked.push([daemon, request]);
            return await answer();
          },
        },
      }),
    };
    const shell = { runtime } as unknown as ComponentProps<typeof ShellContext.Provider>['value'];
    // The machine wants the passkey for the first try of the Allow and takes the second, once the shell proved it.
    let tries = 0;
    const w = card(route => {
      if (route === 'GET /v1/config/status') return status([pending]);
      tries += 1;
      return tries === 1 ? wantsPasskey() : { path: 'voice.yaml', confirmed: true };
    });
    let kinds: readonly RequestKind[] = [];
    function Probe() {
      kinds = useRequestKinds('daemon-1');
      return null;
    }
    const view = await mount(
      <ShellContext.Provider value={shell}>
        <HeldChangeSource daemon="daemon-1" client={w.client} />
        <Probe />
      </ShellContext.Provider>,
    );
    const cards = await kinds.at(-1)?.list();
    const drawn = await mount(<>{cards?.[0]?.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
    await press(drawn.container, '[data-held-change-allow]');
    const said = drawn.container.querySelector('[data-held-change-failed]')?.textContent ?? undefined;
    await drawn.unmount();
    await view.unmount();
    return { asked, said, sent: w.calls.map(call => call.route).filter(route => route.startsWith('POST')) };
  };

  it('asks the shell for the passkey of this machine and this file, then puts the change into effect', async () => {
    const { asked, sent, said } = await allowThrough(async () => true);
    expect(asked).toEqual([
      [{ daemonId: 'daemon-1' }, { actId: 'loosen-config', act: 'put the change to voice.yaml into effect' }],
    ]);
    expect(sent).toEqual(['POST /v1/config/confirm', 'POST /v1/config/confirm']);
    expect(said).toBeUndefined();
  });

  it('sends no second Allow when the prompt is dismissed or breaks', async () => {
    for (const answer of [
      async () => false,
      async () => {
        throw new Error('the prompt broke');
      },
    ]) {
      const { sent, said } = await allowThrough(answer);
      expect(sent).toEqual(['POST /v1/config/confirm']);
      expect(said).toBe(NOT_CONFIRMED);
    }
  });
});

describe('a change whose etag looks like a removal', () => {
  it('stays "A change to" without the removal flag (the etag is never read for it)', async () => {
    const view = await mount(card(() => ({}), { path: 'limits.yaml', etag: 'absent', changes: ['lifts it'] }).element);
    expect(view.container.textContent ?? '').toContain('File: limits.yaml');
    expect(view.container.textContent ?? '').not.toContain('(to be removed)');
    await view.unmount();
  });
});
