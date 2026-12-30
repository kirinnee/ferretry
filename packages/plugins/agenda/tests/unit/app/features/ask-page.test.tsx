/**
 * ONE ASK'S PAGE (G1): the answer buttons its kind offers, an answer sent through `runtime.answers.post` (it says Sent, or the
 * machine's own refusal, or that the machine may already have had it), and the owner's own part drawn by RAISER.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { holdRequestOnScreen, isRequestOnScreen, requestOpens, settleRequestComing, viewerMoment } from '@ferretry/app';
import {
  ensureDom,
  interact,
  type Mounted,
  mount,
  ShellContext,
  WithAppHooks,
  WithViewPlace,
} from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { RouterProvider } from '@ferretry/app/testing/router';
import {
  INPUT_LIST_SUBJECT,
  INPUT_LIST_WHY,
  NOTICE_ONLY_TO_READ,
  NOTICE_READ_THEN_GOT_IT,
} from '@ferretry/core-asks/contract/v2';
import { answeredNotice } from '../../../../app/lib/answered-notice.ts';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { ReferenceSurfaceProvider } from '../../../../app/shell.ts';
import { descriptionTextTarget } from '../../../../app/lib/ask-answer.ts';
import { AGENDA_QUERY } from '../../../../app/lib/ask-find.ts';
import { askWorld, full, page, row } from '../../../support/app/ask-world.ts';
import { click, mountShell, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/**
 * A shell in which Vault owns the renderer key `ask:input` and draws a probe: what `RendererView` finds when Vault is installed.
 * `drawn` collects the value each draw was handed.
 */
const shellWithInputOwner = (drawn: Record<string, unknown>[], plugin = 'vault', key = 'ask:input') =>
  ({
    runtime: {
      surfaces: [{ id: plugin, manifest: { ui: { renderers: [{ key }] } } }],
      uiHidden: () => false,
      appHook: (): unknown => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      pluginOff: () => false,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: () => ({
        kind: 'ready',
        renderers: {
          [key]: (props: Record<string, unknown>): ReactNode => {
            const value = props.value as Record<string, unknown>;
            drawn.push(value);
            return <div data-probe-input-form="" data-ferret={String(value.ferret)} />;
          },
        },
      }),
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: { panels: () => [] },
  }) as never;

const posts = (table: ReturnType<typeof tableOf>) =>
  table.world.daemon.asked.filter(each => each.route.startsWith('POST '));

const open = async (table: ReturnType<typeof tableOf>, id = 'A1', onBack: () => void = () => {}) => {
  mounted = await mountShell(<AskPage ask={id} onBack={onBack} runtime={table.runtime} />);
  return mounted.container;
};

/** Opens the "…" menu on top of the page and presses one of its items. */
const fromMenu = async (root: ParentNode, text: string): Promise<void> => {
  await click(root, '[data-ask-more]');
  await click(document.body, { text });
};

const labels = (root: ParentNode): string[] =>
  [...root.querySelectorAll('.fy-ask-page__answers button, .fy-dock-answers button')].map(b => b.textContent ?? '');
/** The name of a recommended answer at the bottom, with its mark. */
const PICK = 'My pick, my pick';

describe('which asks plugins may change the description of', () => {
  const TYPES = [
    'notice',
    'yesno',
    'permission',
    'choice',
    'review',
    'input',
    'reply',
    'form',
    'plan',
    'something-new',
  ];
  it('only a notice, whether it is open or closed, and no other kind', () => {
    for (const state of ['open', 'closed'] as const)
      for (const type of TYPES)
        expect(descriptionTextTarget(type), `${type} ${state}`).toBe(type === 'notice' ? 'agenda-text' : undefined);
  });
});

describe('reading an ask', () => {
  it('says it is reading, then draws the whole ask: its title and its why', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, { why: 'Because **the build** broke', from: 'ferret-1' });
    const table = tableOf(world);
    table.ferrets = [{ id: 'ferret-1', name: 'ms-98' }];
    const call = table.runtime.client.call;
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    (table.runtime.client as { call: unknown }).call = async (...args: unknown[]) => {
      await held;
      return await (call as (...a: unknown[]) => Promise<unknown>)(...args);
    };
    mounted = await mount(
      <RouterProvider>
        <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
      </RouterProvider>,
    );
    expect(mounted.container.querySelector('[role="status"]')?.textContent).toBe('Reading…');
    release();
    await spin();
    const root = mounted.container;
    expect(root.querySelector('h1')?.textContent).toBe('Ask 1');
    // Nothing under the title: who asks and since when are not what the owner reads (2026-12-23). The item's number stands small and pale
    // BESIDE the title, outside the heading (the owner, 2026-12-27: a small number everywhere).
    expect(root.querySelector('.fy-ask-head')?.textContent).toBe(
      'Ask 1^A1An agenda item. Needs you: Yes, it waits for you.',
    );
    expect(root.querySelector('.fy-ask-head [data-item-number]')?.textContent).toBe('^A1');
    expect(root.querySelector('[data-ask-why] strong')?.textContent).toBe('the build');
    // One read of the whole ask, nothing else asked of it.
    expect(world.daemon.asked.filter(each => each.route === 'GET /v1/agenda/asks/:ask')).toHaveLength(1);
  });

  it('says the ask is gone when the machine has no such ask', async () => {
    const root = await open(tableOf(askWorld()), 'A9');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('That ask isn’t on this machine any more.');
    expect(root.querySelector('h1')?.textContent).toBe('Not here any more');
  });

  it('says it could not read the ask for any other failure, and the X still closes it', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = { not: 'an ask' } as never;
    const went: string[] = [];
    const root = await open(tableOf(world), 'A1', () => void went.push('back'));
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Couldn’t read that ask.');
    await click(root, '[data-ask-close]');
    expect(went).toEqual(['back']);
  });

  it('draws the row this device holds while the whole ask fails, and says it shows the summary only', async () => {
    const world = askWorld({ '': page([row(1, { title: 'Held title' })]) });
    world.daemon.asks.A1 = { not: 'an ask' } as never;
    const table = tableOf(world);
    await table.store.read(table.runtime.connection.daemonId, table.runtime.client, AGENDA_QUERY);
    const root = await open(table);
    expect(root.querySelector('h1')?.textContent).toBe('Held title');
    expect(root.textContent).toContain('Couldn’t read the whole ask: showing its summary.');
    // The title never poses as the need while the ask is not read whole: no "What I need from you", no "What I needed".
    expect(root.querySelector('[data-ask-part="needed"]')).toBeNull();
    expect(root.textContent).not.toContain('What I need from you');
    // Nothing to answer with until the whole ask is read: no buttons, no why.
    expect(root.querySelector('[data-ask-answer]')).toBeNull();
    expect(root.querySelector('[data-ask-why]')).toBeNull();
  });

  it('says when a snoozed ask comes back', async () => {
    const until = '2026-12-09T23:42:00.000Z';
    const world = askWorld();
    world.daemon.asks.A1 = full(1, { from: undefined, waiting: 'snoozed', snoozedUntil: until });
    const root = await open(tableOf(world));
    expect(root.querySelector('.fy-ask-page__meta')?.textContent).toBe(`snoozed until ${viewerMoment(until)}`);
  });

  describe('one that sleeps can be brought back on its page, as from the menu of its row', () => {
    const sleeping = (over: Record<string, unknown> = {}) => {
      const world = askWorld();
      world.daemon.asks.A1 = full(1, {
        from: undefined,
        waiting: 'snoozed',
        snoozedUntil: '2026-12-09T23:42:00.000Z',
        ...over,
      } as never);
      return tableOf(world);
    };
    const reads = (table: ReturnType<typeof tableOf>) =>
      table.world.daemon.asked.filter(each => each.route === 'GET /v1/agenda/asks/:ask').length;

    it('sends it once and reads the item again', async () => {
      const table = sleeping();
      const root = await open(table);
      const before = reads(table);
      await click(root, '[data-ask-bring-back]');
      await spin();
      expect(posts(table).map(each => each.body)).toEqual([{ action: 'unsnooze', id: 'A1' }]);
      expect(reads(table)).toBeGreaterThan(before);
    });

    it('sends an item of the agenda by the machine’s own road', async () => {
      const table = sleeping({ type: 'agenda', from: 'ferret-1' });
      const root = await open(table);
      await click(root, '[data-ask-bring-back]');
      await spin();
      expect(posts(table).map(each => each.route)).toEqual(['POST /v1/machine/agenda']);
    });

    it('takes a Request back by its own door', async () => {
      const table = sleeping({ type: 'permission', raiser: 'accounts', request: 'own' });
      table.world.daemon.routes = { 'POST /v1/requests/:id/later': () => ({}) };
      const root = await open(table);
      await click(root, '[data-ask-bring-back]');
      await spin();
      expect(posts(table).map(each => [each.route, each.body])).toEqual([
        ['POST /v1/requests/:id/later', { until: null }],
      ]);
    });

    it('says why when the machine refuses, and when nobody knows whether it arrived', async () => {
      const table = sleeping();
      const root = await open(table);
      table.world.daemon.answer = { status: 403, code: 'forbidden', message: 'This device may not answer.' };
      await click(root, '[data-ask-bring-back]');
      await spin();
      expect(root.querySelector('[data-ask-sleeps]')?.textContent).toContain('This device may not answer.');
      table.world.daemon.answer = { status: 409, code: 'outcome_unknown', message: 'maybe' };
      await click(root, '[data-ask-bring-back]');
      await spin();
      expect(root.querySelector('[data-ask-sleeps]')?.textContent).toContain('Not sure this arrived.');
    });

    it('has no such button on a device that may not answer', async () => {
      const place = { authorityOf: () => ({ kind: 'refused', refusal: 'device-not-granted' }) };
      mounted = await mountShell(
        <WithViewPlace place={place as never}>
          <AskPage ask="A1" onBack={() => {}} runtime={sleeping().runtime} />
        </WithViewPlace>,
      );
      expect(mounted.container.querySelector('[data-ask-sleeps]')?.textContent).toContain('snoozed until');
      expect(mounted.container.querySelector('[data-ask-bring-back]')).toBeNull();
    });

    it('has no such button where the row has none: a card its own plugin answers', async () => {
      const root = await open(sleeping({ type: 'permission', raiser: 'accounts' }));
      expect(root.querySelector('[data-ask-sleeps]')?.textContent).toContain('snoozed until');
      expect(root.querySelector('[data-ask-bring-back]')).toBeNull();
    });
  });

  it('draws a closed ask with its state and nothing to answer', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, { state: 'answered' });
    const root = await open(tableOf(world));
    expect(root.querySelector('[data-ask-closed]')?.textContent).toBe('Answered');
    expect(root.querySelector('[data-ask-answer]')).toBeNull();
  });

  it('draws the line about the answer’s delivery under "Answered", and nothing when the ask has none', async () => {
    const line = 'wren is stopped, so your answer waits. Start it and your answer arrives.';
    const world = askWorld();
    world.daemon.asks.A1 = full(1, { state: 'answered', delivery: line });
    const root = await open(tableOf(world));
    expect(root.querySelector('[data-ask-closed]')?.textContent).toBe('Answered');
    expect(root.querySelector('[data-ask-delivery]')?.textContent).toBe(line);
    const plain = askWorld();
    plain.daemon.asks.A1 = full(1, { state: 'answered' });
    expect((await open(tableOf(plain))).querySelector('[data-ask-delivery]')).toBeNull();
  });

  it('draws no delivery line on an open ask', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, { delivery: 'wren has your answer now.' });
    const root = await open(tableOf(world));
    expect(root.querySelector('[data-ask-delivery]')).toBeNull();
  });

  it('says Approved for an ask its writer closed with the owner’s yes, never Dismissed', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, { state: 'dismissed', closeReason: 'approved' });
    const root = await open(tableOf(world));
    // The card at the top of a closed item says it, in its own name: never "Closed without an answer", never Dismissed.
    expect(root.querySelector('[data-ask-part="yours"] h2')?.textContent).toBe('Approved');
    expect(root.textContent).not.toContain('Closed without an answer');
  });

  it('says only "Closed" for an ask its writer withdrew (he may have answered in the ferret’s own chat)', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, { state: 'dismissed', closeReason: 'withdrawn' });
    const root = await open(tableOf(world));
    expect(root.querySelector('[data-ask-part="yours"] h2')?.textContent).toBe('Closed');
  });
});

describe('an item that closes while it is open', () => {
  const sentence = 'This watch changed (another command, lead or folder), so a new item asks about the new one.';
  const watch = (n: number, over: Parameters<typeof full>[1] = {}) =>
    full(n, { raiser: 'loops', about: { kind: 'task', ref: 'F12' }, from: undefined, ...over } as never);
  const openWith = async (
    closed: ReturnType<typeof full>,
    seen: ReturnType<typeof row>[],
    onItem: (r: unknown) => void,
  ) => {
    const world = askWorld({ '': page(seen) });
    world.daemon.asks.A1 = closed;
    const table = tableOf(world);
    mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} onItem={onItem} runtime={table.runtime} />);
    await spin();
    return mounted.container;
  };
  const newer = row(2, { raiser: 'loops', about: { kind: 'task', ref: 'F12' }, from: undefined });

  it('says why in one sentence and presses to the new item that took its place, handing that very item on', async () => {
    const handed: unknown[] = [];
    const root = await openWith(
      watch(1, { state: 'dismissed', closeReason: 'superseded', closeNote: sentence }),
      [newer],
      each => handed.push(each),
    );
    // The item has its own card, which says "Closed" in its own name: the sentence stands once, under it, and never as a second "Closed".
    expect(root.querySelector('[data-ask-part="yours"] h2')?.textContent).toBe('Closed');
    expect(root.querySelector('[data-ask-closed]')?.textContent).toBe(sentence);
    expect(root.textContent?.split(sentence).length).toBe(2);
    await click(root, '[data-ask-successor]');
    expect((handed[0] as { id: string }).id).toBe('A2');
  });

  it('draws no such press for an item that closed any other way, and keeps the program’s word beside a ferret’s own reason', async () => {
    const root = await openWith(
      watch(1, { state: 'dismissed', closeReason: 'withdrawn', closeNote: 'Approved, go on with the merge' }),
      [newer],
      () => {},
    );
    expect(root.querySelector('[data-ask-successor]')).toBeNull();
    // Its card says "Closed" once and nothing of the ferret's own reason is drawn beside it.
    expect(root.querySelector('[data-ask-part="yours"] h2')?.textContent).toBe('Closed');
    expect(root.querySelector('[data-ask-closed]')).toBeNull();
    expect(root.textContent).not.toContain('go on with the merge');
  });

  it('draws no press when no newer open item is there', async () => {
    const root = await openWith(
      watch(1, { state: 'dismissed', closeReason: 'superseded', closeNote: sentence }),
      [],
      () => {},
    );
    expect(root.querySelector('[data-ask-closed]')?.textContent).toBe(sentence);
    expect(root.querySelector('[data-ask-successor]')).toBeNull();
  });

  it('says the sentence at once when the item closes under an open page, with no reload', async () => {
    const world = askWorld({ '': page([newer]) });
    world.daemon.asks.A1 = watch(1);
    const table = tableOf(world);
    const handed: unknown[] = [];
    mounted = await mountShell(
      <AskPage ask="A1" onBack={() => {}} onItem={each => handed.push(each)} runtime={table.runtime} />,
    );
    await spin();
    expect(mounted.container.querySelector('[data-ask-closed]')).toBeNull();
    expect(mounted.container.querySelector('[data-ask-successor]')).toBeNull();
    world.daemon.asks.A1 = watch(1, { state: 'dismissed', closeReason: 'superseded', closeNote: sentence });
    // Asks says the item changed: the page reads it again and says why, with no reload.
    await interact(() => world.changed());
    await spin(30);
    expect(mounted.container.querySelector('[data-ask-closed]')?.textContent).toBe(sentence);
  });
});

describe('answering an ask', () => {
  const setup = (over: Parameters<typeof full>[1] = {}) => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, over);
    return tableOf(world);
  };

  it('offers the answers its kind offers, all the same, with the clock and "…" on top and no row under them', async () => {
    const root = await open(setup({ type: 'yesno' }));
    expect(labels(root)).toEqual(['Yes', 'No']);
    expect(root.querySelector('[data-primary]')).toBeNull();
    expect(root.querySelector('.fy-ask-page__tools')).toBeNull();
    expect(root.querySelector('.fy-ask-head [data-ask-later]')).not.toBeNull();
    expect(root.querySelector('.fy-ask-head [data-ask-more]')).not.toBeNull();
    await click(root, '[data-ask-more]');
    expect([...document.body.querySelectorAll('[role="menu"] button')].map(b => b.textContent)).toEqual([
      'Skip',
      'Later: 1 hour',
      'Later: 4 hours',
      'Later: Tomorrow 9 AM',
      'Later: my own time…',
      'Copy link',
      'Not needed',
    ]);
  });

  it('offers no words box for an ask with no answers of its own, only Skip, Later and Not needed', async () => {
    const root = await open(setup({ type: 'choice' }));
    expect(labels(root)).toEqual([]);
    expect(root.querySelector('textarea')).toBeNull();
    expect(root.querySelector('[data-ask-more]')).not.toBeNull();
  });

  it('offers one button per option for a choice', async () => {
    const root = await open(setup({ type: 'choice', options: [{ label: 'Red' }, { label: 'Blue' }] }));
    expect(labels(root)).toEqual(['Red', 'Blue']);
  });

  it('offers a held change only Decide, which opens its Request over the page, never Allow or Refuse, and keeps Skip, Later and Not needed', async () => {
    const options = [{ label: 'Allow' }, { label: 'Refuse' }];
    const table = setup({ type: 'choice', options, raiser: 'kernel', raiseKey: 'config-held:0a1b2c' } as never);
    const held = await open(table);
    expect(labels(held)).toEqual(['Decide']);
    const at = window.location.href;
    await click(held, { text: 'Decide' });
    expect(requestOpens.take(table.runtime.connection.daemonId)).toBe('A1');
    expect(window.location.href).toBe(at);
    await click(held, '[data-ask-more]');
    const menu = [...document.body.querySelectorAll('[role="menu"] button')].map(b => b.textContent);
    expect(menu).toEqual(expect.arrayContaining(['Skip', 'Later: 1 hour', 'Not needed']));
  });

  it('keeps Allow and Refuse on a choice that only looks like a held change', async () => {
    const options = [{ label: 'Allow' }, { label: 'Refuse' }];
    const other = await open(setup({ type: 'choice', options, title: 'Held change to x.yaml' } as never));
    expect(labels(other)).toEqual(['Allow', 'Refuse']);
  });

  it('sends an answer once through the machine’s answer route, and says Sent', async () => {
    const table = setup({ from: 'ferret-1' });
    let left = 0;
    const root = await open(table, 'A1', () => {
      left += 1;
    });
    await click(root, { text: 'Done' });
    // The machine has it: the page leaves by itself, and what it says goes to the place it returns to.
    expect(left).toBe(1);
    expect(posts(table)).toHaveLength(1);
    expect(posts(table)[0]?.params).toEqual({ ferretId: 'ferret-1' });
    expect(posts(table)[0]?.body).toEqual({ action: 'resolve', id: 'A1', askVersion: 1 });
    expect(root.querySelector('[data-ask-sent]')?.textContent).toBe('Sent');
    expect(root.querySelector('[data-ask-refused]')).toBeNull();
    // Once sent, the buttons are held so it cannot be sent twice.
    expect(posts(table)).toHaveLength(1);
    const able = [...root.querySelectorAll<HTMLButtonElement>('[data-ask-answer] button')].filter(b => !b.disabled);
    expect(able.map(b => b.textContent)).toEqual([]);
  });

  it('sends a machine’s own ask to the machine’s route', async () => {
    const table = setup({ from: undefined, about: { kind: 'machine' } });
    const root = await open(table);
    await click(root, { text: 'Done' });
    expect(posts(table)[0]?.route).toBe('POST /v1/machine/agenda');
    expect(root.querySelector('[data-ask-sent]')?.textContent).toBe('Sent');
  });

  it('says the machine’s own words when it refuses, and offers the answers again', async () => {
    const table = setup({ from: 'ferret-1' });
    table.world.daemon.answer = { status: 409, code: 'stale', message: 'That ask has changed.' };
    const root = await open(table);
    await click(root, { text: 'Done' });
    expect(root.querySelector('[data-ask-refused]')?.textContent).toBe('That ask has changed.');
    expect(root.querySelector('[data-ask-sent]')).toBeNull();
    expect(
      [...root.querySelectorAll('.fy-ask-page__answers button')].every(b => !(b as HTMLButtonElement).disabled),
    ).toBe(true);
  });

  it('says so in plain words when a refusal has no words of its own', async () => {
    const table = setup();
    (table.runtime.answers as { post: unknown }).post = async () => {
      throw 'nope';
    };
    const root = await open(table);
    await click(root, { text: 'Done' });
    expect(root.querySelector('[data-ask-refused]')?.textContent).toBe('The machine did not take that answer.');
  });

  it('says the machine may already have had it when it settled the answer elsewhere', async () => {
    const table = setup();
    (table.runtime.answers as { post: unknown }).post = async () => ({
      kept: false,
      outcome: Promise.resolve('maybe'),
    });
    const root = await open(table);
    await click(root, { text: 'Done' });
    expect(root.querySelector('[data-ask-sent]')?.textContent).toBe('Sent — the machine may already have had it.');
  });

  it('shows Sending… while the answer is on its way', async () => {
    const table = setup();
    (table.runtime.answers as { post: unknown }).post = () => new Promise(() => undefined);
    const root = await open(table);
    await click(root, { text: 'Done' });
    expect(root.textContent).toContain('Sending…');
  });

  it('spins only the pressed button while the answer is on its way, sends once, and stops spinning on a refusal', async () => {
    const table = setup({ from: 'ferret-1' });
    const gives: { reject: (failure: unknown) => void }[] = [];
    (table.runtime.answers as { post: unknown }).post = () =>
      new Promise((_resolve, reject) => void gives.push({ reject }));
    const root = await open(table);
    const buttons = () => [
      ...root.querySelectorAll<HTMLButtonElement>('.fy-ask-page__answers button, .fy-ask-page__tools button'),
    ];
    expect(buttons().some(b => b.getAttribute('aria-busy') === 'true')).toBe(false);
    await click(root, { text: 'Done' });
    const busy = buttons().filter(b => b.getAttribute('aria-busy') === 'true');
    // An answer's label is the ferret's own words and may be long: it keeps its words (and its wrapped width) while busy.
    expect(busy.map(b => b.textContent)).toEqual(['Done']);
    expect(busy[0]?.querySelector('.kt-btn__lead')).not.toBeNull();
    // A second press on the working button, or on a neighbour, sends nothing more.
    await interact(() => root.querySelector<HTMLButtonElement>('[data-ask-not-needed]')?.click());
    expect(gives).toHaveLength(1);
    // Two presses in the same frame, before the page redraws, send nothing extra either.
    await interact(() => {
      const again = buttons().find(b => b.textContent === 'Sending…');
      again?.click();
      again?.click();
    });
    expect(gives).toHaveLength(1);
    await interact(() => gives[0]?.reject(new Error('That ask has changed.')));
    await spin();
    expect(buttons().some(b => b.getAttribute('aria-busy') === 'true')).toBe(false);
    expect(buttons().every(b => !b.disabled)).toBe(true);
    expect(root.querySelector('[data-ask-refused]')?.textContent).toBe('That ask has changed.');
  });

  it('asks for the owner’s words before an answer that needs them, in a box of its own where no composer can be drawn', async () => {
    const table = setup({ type: 'review', from: 'ferret-1' });
    const root = await open(table);
    expect(labels(root)).toEqual(['Good', 'Not good']);
    await click(root, { text: 'Not good' });
    expect(posts(table)).toHaveLength(0);
    expect(root.querySelector('[data-ask-hint]')?.textContent).toContain('press Not good');
    await typeInto(root.querySelector('textarea') as HTMLTextAreaElement, 'too long');
    await click(root, { text: 'Not good' });
    expect(posts(table)[0]?.body).toEqual({
      action: 'resolve',
      id: 'A1',
      response: { kind: 'answer-review', verdict: 'clarify', clarification: 'too long' },
      askVersion: 1,
    });
  });

  it('snoozes until a time ahead from Later in the "…" menu', async () => {
    const snoozed = setup({ from: 'ferret-1' });
    const root = await open(snoozed);
    const before = Date.now();
    await fromMenu(root, 'Later: 4 hours');
    const body = posts(snoozed)[0]?.body as { action: string; id: string; until: string };
    expect([body.action, body.id]).toEqual(['snooze', 'A1']);
    expect(Date.parse(body.until) - before).toBeGreaterThanOrEqual(4 * 3_600_000 - 1_000);
    expect(Date.parse(body.until) - before).toBeLessThan(4 * 3_600_000 + 60_000);
  });

  it('the clock is one press: Later at 9 AM tomorrow, sent at once, with Change and Undo that go on the page', async () => {
    const table = setup({ from: 'ferret-1' });
    let left = 0;
    const root = await open(table, 'A1', () => {
      left += 1;
    });
    const before = Date.now();
    await click(root, '[data-ask-later]');
    const body = posts(table)[0]?.body as { action: string; until: string };
    expect(body.action).toBe('snooze');
    const until = new Date(body.until);
    expect(until.getHours()).toBe(9);
    expect(until.getTime()).toBeGreaterThan(before);
    expect(until.getTime() - before).toBeLessThan(48 * 3_600_000);
    // The page stays, and says when it is back.
    expect(left).toBe(0);
    expect(root.querySelector('[data-ask-later-bar]')?.textContent).toMatch(
      /^Back at 9:00 AM (tomorrow|today).*Change.*Undo/u,
    );
    await click(root, '[data-ask-undo]');
    expect(posts(table).map(each => (each.body as { action: string }).action)[1]).toBe('unsnooze');
    expect(root.querySelector('[data-ask-later-bar]')).toBeNull();
    // Change is one more snooze.
    await click(root, '[data-ask-later]');
    await click(root, '[data-ask-change]');
    await click(root, { text: '1 hour' });
    expect(posts(table).map(each => (each.body as { action: string }).action)[3]).toBe('snooze');
    expect(posts(table)).toHaveLength(4);
  });

  it('says "Back at" only after a definite yes: a Later nobody knows about says so, and so does an answer', async () => {
    const table = setup({ from: 'ferret-1' });
    table.world.daemon.answer = { status: 409, code: 'outcome_unknown', message: 'maybe' };
    const root = await open(table, 'A1');
    await click(root, '[data-ask-later]');
    expect(root.querySelector('[data-ask-later-bar]')).toBeNull();
    expect(root.querySelector('[data-ask-later-note]')?.textContent).toContain('Not sure');
    await click(root, { text: 'Done' });
    expect(root.querySelector('[data-ask-refused]')?.textContent).toContain('Not sure this arrived.');
  });

  it('"Why" stands under the pick: directly under a short row, naming it, and inside its button in a list', async () => {
    const row = await open(setup({ type: 'yesno', recommendation: 'Yes — it is cheaper.' }));
    expect(row.querySelector('[data-ask-recommend]')?.textContent).toBe('Yes, because it is cheaper');
    expect(row.querySelector('.fy-ask-page__answers [data-ask-recommend]')).toBeNull();
    const list = await open(
      setup({
        type: 'choice',
        options: [{ label: 'Blue', description: 'A calm colour.' }, { label: 'Red' }],
        recommendation: 'Blue — it reads best.',
      }),
    );
    expect(list.querySelector('.fy-ask-page__answers button[data-recommended] [data-ask-recommend]')?.textContent).toBe(
      'Because it reads best.',
    );
  });

  it('reads the ask again after an answer is given', async () => {
    const table = setup({ from: 'ferret-1' });
    const root = await open(table);
    await click(root, { text: 'Done' });
    expect(table.world.daemon.asked.filter(each => each.route === 'GET /v1/agenda/asks/:ask')).toHaveLength(2);
  });
});

it('mounts MCP’s before-bed rows on a machine ask without inventing a ferret sender', async () => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, {
    type: 'task',
    raiser: 'mcp',
    from: undefined,
    about: { kind: 'machine' },
    raiseKey: 'mcp.evening:2026-12-17',
    context: 'the expiry snapshot',
  } as never);
  const table = tableOf(world);
  const drawn: Record<string, unknown>[] = [];
  mounted = await mount(
    <ShellContext.Provider value={shellWithInputOwner(drawn, 'mcp', 'ask:overnight-sign-ins')}>
      <RouterProvider>
        <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
      </RouterProvider>
    </ShellContext.Provider>,
  );
  await spin();
  expect(mounted.container.querySelector('[data-probe-input-form]')).not.toBeNull();
  expect(labels(mounted.container)).toContain('Done');
  expect(drawn.at(-1)).toMatchObject({
    daemon: table.runtime.connection.daemonId,
    context: 'the expiry snapshot',
    ferret: '',
  });
  expect(mounted.container.querySelector('.fy-ask-page__meta')).toBeNull();
});

it('never folds what a permission allows, while Approve is in sight', async () => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, {
    type: 'permission',
    raiser: 'agent',
    why: `${'He may open the shed. '.repeat(30)}He may sell the bench.`,
    howToResolve: 'Approve or reject the list.',
  } as never);
  mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={tableOf(world).runtime} />);
  expect(labels(mounted.container)).toEqual(['Approve', 'Reject']);
  expect(mounted.container.querySelector('[data-ask-part="about"]')?.textContent).toContain('He may sell the bench.');
  // A permission is no ferret's wish: what the program wrote stands in the need's card over Approve, word for word, and "What you wanted" is nowhere.
  const facts = mounted.container.querySelector('[data-ask-part="about"]') as HTMLElement;
  expect(facts.closest('[data-ask-need-card]')).not.toBeNull();
  expect(
    facts.compareDocumentPosition(mounted.container.querySelector('[data-answer]') as HTMLElement) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(mounted.container.textContent).not.toContain('What you wanted');
  expect(mounted.container.querySelector('[data-ask-more-words], [data-brief]')).toBeNull();
});

it('keeps the ordinary Approve and Reject beside Accounts’ informational link-again card', async () => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, {
    type: 'permission',
    raiser: 'accounts',
    raiseKey: 'accounts.identity-relink:s1:id1:2026-12-23T00:00:00.000Z',
  } as never);
  const table = tableOf(world);
  const drawn: Record<string, unknown>[] = [];
  mounted = await mount(
    <ShellContext.Provider value={shellWithInputOwner(drawn, 'accounts', 'ask:sign-in-approval')}>
      <RouterProvider>
        <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
      </RouterProvider>
    </ShellContext.Provider>,
  );
  await spin();
  expect(mounted.container.querySelector('[data-probe-input-form]')).not.toBeNull();
  expect(labels(mounted.container)).toEqual(['Approve', 'Reject']);
});

it('Ferrets’ item of what is due to be deleted, which names no ferret, has its list and no ordinary Done, also when it is closed', async () => {
  for (const state of ['open', 'answered'] as const) {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, {
      type: 'task',
      raiser: 'ferrets',
      from: undefined,
      about: { kind: 'machine' },
      raiseKey: 'ferrets.delete-warning:1',
      state,
    } as never);
    const table = tableOf(world);
    const drawn: Record<string, unknown>[] = [];
    mounted = await mount(
      <ShellContext.Provider value={shellWithInputOwner(drawn, 'ferrets', 'ask:due-ferrets')}>
        <RouterProvider>
          <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
        </RouterProvider>
      </ShellContext.Provider>,
    );
    await spin();
    expect(mounted.container.querySelector('[data-probe-input-form]')).not.toBeNull();
    expect(drawn.at(-1)).toMatchObject({ raiseKey: 'ferrets.delete-warning:1', ferret: '' });
    expect(labels(mounted.container)).toEqual([]);
    await mounted.unmount();
    mounted = null;
  }
});

describe('Loops’ cards on the page', () => {
  const loopsAsk = (over: Record<string, unknown> = {}) =>
    full(1, {
      type: 'task',
      raiser: 'loops',
      from: undefined,
      about: { kind: 'task', ref: 'F12' },
      raiseKey: 'loops.held:F12:g1:3',
      ...over,
    } as never);

  const drawLoops = async (ask: ReturnType<typeof loopsAsk>) => {
    const world = askWorld();
    world.daemon.asks.A1 = ask;
    const table = tableOf(world);
    const drawn: Record<string, unknown>[] = [];
    mounted = await mount(
      <ShellContext.Provider value={shellWithInputOwner(drawn, 'loops', 'ask:loops')}>
        <RouterProvider>
          <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
        </RouterProvider>
      </ShellContext.Provider>,
    );
    await spin();
    return { root: mounted.container, drawn };
  };

  it('draws the card for an item that names no ferret (Loops raises as the daemon), with the raise key', async () => {
    const { root, drawn } = await drawLoops(loopsAsk());
    expect(root.querySelector('[data-probe-input-form]')).not.toBeNull();
    expect(drawn.at(-1)).toMatchObject({ raiseKey: 'loops.held:F12:g1:3', ferret: '' });
  });

  it('can be put off on its page, and has no second Not needed beside the card’s own', async () => {
    const { root } = await drawLoops(loopsAsk({ type: 'reply', raiseKey: `loops.watch:F12:${'a'.repeat(64)}` }));
    await click(root, '[aria-label="More"]');
    await spin();
    expect(document.body.textContent).toContain('Copy link');
    expect(document.body.textContent).not.toContain('Not needed');
    await click(root, '[aria-label="More"]');
    await click(root, '[data-ask-later]');
    await spin();
    expect(root.querySelector('[data-ask-later-bar]')?.textContent).toContain('Back at');
  });

  it('says what a watch is for BEFORE what is asked, whole; a stopped loop keeps its context to its card, and a closed item its place', async () => {
    const words = 'It is for the task “The oak stands”. What for, in the ferret’s words: “It fell twice.”';
    const watch = {
      raiseKey: `loops.watch:F12:${'a'.repeat(64)}`,
      why: 'A ferret asks to run a check.',
      context: words,
    };
    const parts = (root: ParentNode) =>
      [...root.querySelectorAll('[data-ask-part="background"], [data-ask-part="about"]')].map(each => [
        each.getAttribute('data-ask-part'),
        each.textContent?.includes(words),
      ]);
    const open = await drawLoops(loopsAsk(watch));
    expect(parts(open.root)).toEqual([
      ['background', true],
      ['about', false],
    ]);
    expect(open.root.querySelector('[data-ask-more-words]')).toBeNull();
    await mounted?.unmount();
    const held = await drawLoops(loopsAsk({ why: watch.why, context: words }));
    expect(parts(held.root).map(([part]) => part)).toEqual(['about']);
  });

  it('with the renderer hidden or missing, the stored words and commands stay on the page, and the generic buttons cannot answer', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = loopsAsk({
      raiseKey: 'loops.watch:F12:' + 'a'.repeat(64),
      why: 'A ferret asks to run a check on this machine. Nothing runs until you approve it.',
      context: 'Use the buttons on the item.\nWithout them, type `fy watch approve F12 --digest abc`',
    });
    const table = tableOf(world);
    // a shell where nobody owns `ask:loops`
    mounted = await mount(
      <ShellContext.Provider value={shellWithInputOwner([], 'vault', 'ask:input')}>
        <RouterProvider>
          <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
        </RouterProvider>
      </ShellContext.Provider>,
    );
    await spin();
    const fallback = mounted.container.querySelector('[data-ask-fallback="loops"]');
    expect(fallback?.textContent).toContain('Nothing runs until you approve it.');
    expect(fallback?.textContent).toContain('fy watch approve F12 --digest abc');
    const buttons = [...mounted.container.querySelectorAll('button')].map(b => b.textContent);
    expect(buttons).not.toContain('Approve');
    expect(buttons).not.toContain('Reject');
  });

  it('draws no live card on a CLOSED item: a closed approval is a record', async () => {
    const { root } = await drawLoops(loopsAsk({ state: 'answered' }));
    expect(root.querySelector('[data-probe-input-form]')).toBeNull();
  });

  it('an old Loops item (another key) keeps its ordinary buttons and no card', async () => {
    const { root } = await drawLoops(loopsAsk({ raiseKey: 'loops.trip:F12:g1:3', type: 'permission' }));
    expect(root.querySelector('[data-probe-input-form]')).toBeNull();
  });
});

describe('MCP’s repository-files approval on the page', () => {
  const repoAsk = (over: Record<string, unknown> = {}) =>
    full(1, {
      type: 'permission',
      raiser: 'mcp',
      from: 'ferret-1',
      about: { kind: 'ferret', ref: 'ferret-1' },
      raiseKey: `mcp.repo-files:${'a'.repeat(24)}`,
      context: '- .claude/settings.json › hooks.Stop[0].hooks[0]: echo saved',
      ...over,
    } as never);

  const draw = async (ask: ReturnType<typeof repoAsk>) => {
    const world = askWorld();
    world.daemon.asks.A1 = ask;
    const table = tableOf(world);
    const drawn: Record<string, unknown>[] = [];
    mounted = await mount(
      <ShellContext.Provider value={shellWithInputOwner(drawn, 'mcp', 'ask:overnight-sign-ins')}>
        <RouterProvider>
          <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
        </RouterProvider>
      </ShellContext.Provider>,
    );
    await spin();
    return { root: mounted.container, drawn, table };
  };

  it('draws MCP’s approval IN PLACE of the generic Approve/Reject, and keeps Skip and the snoozes', async () => {
    const { root, drawn } = await draw(repoAsk());
    expect(root.querySelector('[data-probe-input-form]')).not.toBeNull();
    expect(drawn.at(-1)).toMatchObject({ raiseKey: expect.stringMatching(/^mcp\.repo-files:/u), ferret: 'ferret-1' });
    // No generic answer buttons (they would approve nothing) and no text box for them.
    expect(root.querySelector('.fy-ask-page__answers')?.children.length ?? 0).toBe(0);
    expect(root.querySelector('textarea')).toBeNull();
    const buttons = [...root.querySelectorAll('button')].map(b => b.textContent);
    expect(root.querySelector('[data-ask-more]')).not.toBeNull();
    expect(buttons).not.toContain('Approve');
    expect(buttons).not.toContain('Reject');
  });

  it('a request with two waiting ferrets is one ask, drawn once, about the ferret it was raised for', async () => {
    const { drawn } = await draw(repoAsk({ context: '- a: x\n- b: y' }));
    expect(drawn.filter(each => each.ask === 'A1')).not.toHaveLength(0);
    expect(new Set(drawn.map(each => each.ferret))).toEqual(new Set(['ferret-1']));
  });

  it('a closed request keeps its reading but offers no Skip', async () => {
    const { root } = await draw(repoAsk({ state: 'answered' }));
    // The list that was asked about, as text: the live card could approve what the files say NOW.
    expect(root.querySelector('[data-probe-input-form]')).toBeNull();
    expect(root.querySelector('[data-ask-part="background"]')?.textContent).toContain('echo saved');
    expect(root.querySelector('[data-ask-more]')).toBeNull();
  });
});

describe('an input ask', () => {
  const VAULT_ASK = {
    type: 'input' as const,
    raiser: 'vault',
    from: undefined,
    about: { kind: 'ferret' as const, ref: 'f1' },
    raiseKey: `vault.input:${'a'.repeat(32)}`,
    title: 'Enter the value',
  };

  it('is listed with the machine’s fixed sentences only', async () => {
    const world = askWorld({
      '': page([row(1, { type: 'input', title: INPUT_LIST_SUBJECT, summary: INPUT_LIST_WHY, from: 'ferret-1' })]),
    });
    const table = tableOf(world);
    await table.store.read(table.runtime.connection.daemonId, table.runtime.client, AGENDA_QUERY);
    const held = table.store.list(table.runtime.connection.daemonId, AGENDA_QUERY).rows[0];
    expect([held?.title, held?.summary]).toEqual([INPUT_LIST_SUBJECT, INPUT_LIST_WHY]);
  });

  it('says only what is true once a secure entry is closed, and keeps the waiting words while it is open', async () => {
    const asEntry = (state: 'open' | 'dismissed') => {
      const world = askWorld();
      world.daemon.asks.A1 = full(1, {
        type: 'input',
        title: INPUT_LIST_SUBJECT,
        why: INPUT_LIST_WHY,
        state,
        raiser: 'vault',
        from: undefined,
        about: { kind: 'ferret', ref: 'f1' },
        raiseKey: `vault.input:${'a'.repeat(32)}`,
      } as never);
      return tableOf(world);
    };
    const closed = await open(asEntry('dismissed'));
    expect(closed.querySelector('h1')?.textContent).toBe('Secure entry');
    expect(closed.textContent).not.toContain('is waiting');
    expect(closed.textContent).not.toContain('open it to fill it in');
    expect(closed.textContent).not.toContain('What it is for');
    const stillOpen = await open(asEntry('open'));
    expect(stillOpen.querySelector('h1')?.textContent).toBe(INPUT_LIST_SUBJECT);
  });

  it('with Vault absent offers no text box and no Send, only Skip and where to answer, and stores nothing', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, VAULT_ASK as never);
    const table = tableOf(world);
    const root = await open(table);
    expect(root.querySelector('h1')?.textContent).toBe('Enter the value');
    expect(root.querySelector('textarea')).toBeNull();
    expect(labels(root)).toEqual([]);
    expect(root.textContent).toContain('Answer it in its input form');
    expect([...root.querySelectorAll('button')].some(b => b.textContent === 'Send')).toBe(false);
    expect(root.querySelector('[data-ask-more]')).not.toBeNull();
    expect(await table.backend.all()).toEqual([]);
  });

  it('says its card is coming from the first frame, for as long as the page stands, so the Requests window never stands over it', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, VAULT_ASK as never);
    const table = tableOf(world);
    const daemon = table.runtime.connection.daemonId;
    expect(isRequestOnScreen(daemon, 'A1')).toBe(false);
    await open(table);
    // No card is drawn here (Vault is absent), yet the page has said which ask it is about to draw.
    expect(isRequestOnScreen(daemon, 'A1')).toBe(true);
    expect(isRequestOnScreen(daemon, 'A2')).toBe(false);
    await mounted?.unmount();
    mounted = null;
    expect(isRequestOnScreen(daemon, 'A1')).toBe(false);
  });

  it('does not say it for an ask that is no input: the window may show anything else at once', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, { type: 'task' } as never);
    const table = tableOf(world);
    await open(table);
    expect(isRequestOnScreen(table.runtime.connection.daemonId, 'A1')).toBe(false);
  });

  it('with its own card on the page, takes the card’s words for the title and leaves the list’s sentences out', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, VAULT_ASK as never);
    const table = tableOf(world);
    const release = holdRequestOnScreen(table.runtime.connection.daemonId, 'A1', undefined, 'Hadi needs a password');
    try {
      mounted = await mount(
        <ShellContext.Provider value={shellWithInputOwner([])}>
          <RouterProvider>
            <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
          </RouterProvider>
        </ShellContext.Provider>,
      );
      await spin();
      const root = mounted.container;
      expect(root.querySelector('[data-probe-input-form]')).not.toBeNull();
      expect(root.querySelector('h1')?.textContent).toBe('Hadi needs a password');
      // With the card on the page its sentence stands ONCE in the whole page (never again as "What I need from you").
      expect(root.textContent?.split('Hadi needs a password').length).toBe(2);
      expect(root.textContent).not.toContain('Answer it in its input form');
      expect(root.textContent).not.toContain('Why 1');
    } finally {
      release();
    }
  });

  it('with its card on the page but no words from it, keeps the ask’s own title and still leaves the sentences out', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, VAULT_ASK as never);
    const table = tableOf(world);
    const release = holdRequestOnScreen(table.runtime.connection.daemonId, 'A1');
    try {
      mounted = await mount(
        <ShellContext.Provider value={shellWithInputOwner([])}>
          <RouterProvider>
            <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
          </RouterProvider>
        </ShellContext.Provider>,
      );
      await spin();
      const root = mounted.container;
      expect(root.querySelector('h1')?.textContent).toBe('Enter the value');
      expect(root.textContent).not.toContain('Answer it in its input form');
    } finally {
      release();
    }
  });

  it('with its card on ANOTHER machine, keeps the sentences: nothing is drawn here to say them', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, VAULT_ASK as never);
    const table = tableOf(world);
    const release = holdRequestOnScreen('some-other-machine', 'A1', undefined, 'Hadi needs a password');
    try {
      const root = await open(table);
      expect(root.querySelector('h1')?.textContent).toBe('Enter the value');
      expect(root.textContent).toContain('Answer it in its input form');
    } finally {
      release();
    }
  });

  it('with Vault present, the PAGE mounts Vault’s input form for the ferret the ask is ABOUT (a real Vault ask has no `from`)', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, VAULT_ASK as never);
    const table = tableOf(world);
    const drawn: Record<string, unknown>[] = [];
    mounted = await mount(
      <ShellContext.Provider value={shellWithInputOwner(drawn)}>
        <RouterProvider>
          <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
        </RouterProvider>
      </ShellContext.Provider>,
    );
    await spin();
    const form = mounted.container.querySelector('[data-probe-input-form]');
    expect(form?.getAttribute('data-ferret')).toBe('f1');
    expect(drawn.at(-1)).toMatchObject({
      ask: 'A1',
      ferret: 'f1',
      raiseKey: `vault.input:${'a'.repeat(32)}`,
      ref: { kind: 'input', request: 'a'.repeat(32) },
    });
    // The form is the answer: still no text box and no Send on the Agenda's own part.
    expect(mounted.container.querySelector('textarea')).toBeNull();
    expect(labels(mounted.container)).toEqual([]);
  });

  it('never puts words into an input ask’s answer, even asked to: nothing is sent or stored', async () => {
    const table = tableOf(askWorld());
    const subject = full(1, VAULT_ASK as never);
    for (const body of [
      { action: 'resolve', id: 'A1', response: { kind: 'open-question', answer: 'hunter2' } },
      { action: 'resolve', id: 'A1', note: 'hunter2' },
      { action: 'dismiss', id: 'A1', note: 'hunter2' },
    ] as const)
      await expect(table.answers.give(table.runtime.connection.daemonId, subject, body)).rejects.toThrow(/input form/u);
    expect(posts(table)).toEqual([]);
    expect(await table.backend.all()).toEqual([]);
  });
});

describe('an agenda ask (an E7a object, whoever raised it)', () => {
  const SPEC_ROUND = {
    id: 'A9',
    etag: 'etag-1',
    state: 'open',
    waiting: 'owner',
    topic: 'A7',
    agenda: {
      title: 'Approve the spec of Badge colour',
      topic: 'A7',
      premise: '&F1 has a spec (version 1) that needs your yes: the owner’s own idea.',
      context: 'Intent: a clearer badge.',
      whereWeAre: '&F1 waits at spec version 1: nothing starts until you say yes.',
      links: { tasks: ['F1'], artifacts: [] },
      rounds: [
        {
          action: {
            type: 'choice',
            options: [
              { id: 'approve', label: 'Approve', detail: 'The spec is right: start the work.' },
              { id: 'change', label: 'Change', detail: 'It needs changes.' },
              { id: 'not-now', label: 'Not now' },
            ],
            recommended: 'approve',
            why: 'Approve starts the work when you say yes.',
          },
          after: 'Approve starts the work, Change sends it back, Not now parks it.',
        },
      ],
    },
    action: {
      type: 'choice',
      options: [
        { id: 'approve', label: 'Approve', detail: 'The spec is right: start the work.' },
        { id: 'change', label: 'Change', detail: 'It needs changes.' },
        { id: 'not-now', label: 'Not now' },
      ],
      recommended: 'approve',
      why: 'Approve starts the work when you say yes.',
    },
  };

  /** The ask the board raised on its own: no ferret, about the machine, raised by a plugin. */
  const setup = (agenda: unknown = SPEC_ROUND) => {
    const world = askWorld();
    world.daemon.asks.A9 = full(9, { type: 'agenda', from: undefined, about: { kind: 'machine' }, raiser: 'board' });
    world.daemon.agendas.A9 = agenda;
    return tableOf(world);
  };
  const answers = (table: ReturnType<typeof tableOf>) =>
    table.world.daemon.asked.filter(each => each.route === 'POST /v1/agendas/:id/answer');

  it('counts the papers it is about under the content, and one press shows them by name and with their address', async () => {
    const papers = {
      ...SPEC_ROUND,
      agenda: {
        ...SPEC_ROUND.agenda,
        links: { tasks: [], artifacts: [{ kind: 'plan', title: 'The badge plan', ref: 'https://example.test/badge' }] },
      },
    };
    const root = await open(setup(papers), 'A9');
    const part = root.querySelector('[data-item-below-fold="links"]') as HTMLElement;
    expect(part.textContent).toBe('Links1');
    await click(root, '[data-item-below-fold="links"] button');
    expect(part.querySelector('a')?.getAttribute('href')).toBe('https://example.test/badge');
    expect(part.querySelector('a')?.textContent).toBe('The badge plan');
    expect(part.textContent).toContain('the plan');
    const none = await open(setup(), 'A9');
    expect(none.querySelector('[data-item-below-fold="links"]')).toBeNull();
  });

  it('says "Where we are" only when its words differ from the context', async () => {
    const same = {
      ...SPEC_ROUND,
      agenda: { ...SPEC_ROUND.agenda, whereWeAre: ' ' + SPEC_ROUND.agenda.premise.toUpperCase() + ' ' },
    };
    const root = await open(setup(same), 'A9');
    expect(root.textContent).toContain('Context');
    expect(root.textContent).not.toContain('Where we are');
    const other = await open(setup(), 'A9');
    expect(other.textContent).toContain('Where we are');
  });

  it('draws a held change with no line of what follows, since nothing is replied', async () => {
    const world = askWorld();
    world.daemon.asks.A9 = full(9, {
      type: 'agenda',
      from: undefined,
      about: { kind: 'machine' },
      raiser: 'kernel',
      raiseKey: 'config-held:0a1b2c',
    } as never);
    world.daemon.agendas.A9 = SPEC_ROUND;
    const root = await open(tableOf(world), 'A9');
    expect(root.querySelector('[data-agenda-after]')).toBeNull();
    expect(labels(root)).toEqual(['Decide']);
    const board = await open(setup(), 'A9');
    expect(board.querySelector('[data-now-part="after"] h2')?.textContent).toBe('After your answer');
    expect(board.querySelector('[data-agenda-after]')?.textContent?.length).toBeGreaterThan(0);
  });

  it('puts a notice’s Got it UNDER the cards, never inside one, and its words once', async () => {
    const world = askWorld();
    world.daemon.asks.A5 = full(5, { type: 'notice', raisedBy: 'daemon', why: 'The garden gate was painted green.' });
    const root = await open(tableOf(world), 'A5');
    const about = root.querySelector('[data-ask-part="about"]') as HTMLElement;
    expect(about?.textContent).toContain('The garden gate was painted green.');
    expect(about.querySelector('[data-got-it]'), 'no button inside the first card').toBeNull();
    const button = root.querySelector('[data-got-it]') as HTMLElement;
    expect(button?.textContent).toContain('Got it');
    expect(
      Boolean(about.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING),
      'the button stands after the card',
    ).toBe(true);
    expect(root.querySelectorAll('[data-got-it]'), 'one Got it on the page').toHaveLength(1);
    expect((root.textContent ?? '').split('The garden gate was painted green.').length - 1, 'the words once').toBe(1);
  });

  it('a notice that says what to do draws those words once, in the need’s box, and its Got it under the cards', async () => {
    const world = askWorld();
    world.daemon.asks.A5 = full(5, {
      type: 'notice',
      raisedBy: 'daemon',
      why: 'The garden gate was painted green.',
      howToResolve: 'Sign in again on Settings, then press Got it.',
    });
    const root = await open(tableOf(world), 'A5');
    const text = root.textContent ?? '';
    expect(text.split('Sign in again on Settings, then press Got it.').length - 1, 'what to do, once').toBe(1);
    expect(text.split('The garden gate was painted green.').length - 1, 'what happened, once').toBe(1);
    expect(root.querySelector('[data-ask-need-card]')?.textContent).toContain('Sign in again on Settings');
    expect(root.querySelector('[data-ask-need-card] [data-got-it]'), 'no button inside a card').toBeNull();
    expect(root.querySelector('[data-ask-part="about"] [data-got-it]'), 'no button inside a card').toBeNull();
    expect(root.querySelectorAll('[data-got-it]')).toHaveLength(1);
  });

  describe('a notice: every word stands exactly once', () => {
    const asks: readonly (readonly [string, string | undefined])[] = [
      ['with words of what to do', 'Sign in again on Settings, then press Got it.'],
      ['that only tells (no words)', undefined],
      ['that only tells (the stock line)', NOTICE_ONLY_TO_READ],
      ['that only tells (the stock Got it line)', NOTICE_READ_THEN_GOT_IT],
    ];
    for (const raisedBy of ['agent', 'daemon'] as const)
      for (const [name, howToResolve] of asks)
        it(`raised by ${raisedBy === 'agent' ? 'a ferret' : 'a program'}, ${name}`, async () => {
          const world = askWorld();
          world.daemon.asks.A5 = full(5, {
            type: 'notice',
            raisedBy,
            why: 'The garden gate was painted green.',
            howToResolve,
          });
          const root = await open(tableOf(world), 'A5');
          const text = root.textContent ?? '';
          const times = (words: string): number => text.split(words).length - 1;
          expect(times('The garden gate was painted green.'), 'what happened').toBe(1);
          if (howToResolve !== undefined)
            expect(times(howToResolve), 'what to do: its own words once, the stock lines not at all').toBe(
              howToResolve === NOTICE_ONLY_TO_READ || howToResolve === NOTICE_READ_THEN_GOT_IT ? 0 : 1,
            );
          expect(root.querySelectorAll('[data-got-it]'), 'one Got it').toHaveLength(1);
          expect(root.querySelector('[data-ask-part] [data-got-it]'), 'never inside a box').toBeNull();
          expect(root.querySelector('[data-ask-know]'), 'no line "For you to know" over nothing').toBeNull();
        });
  });

  it('says nothing of what follows when nothing does', async () => {
    const world = askWorld();
    world.daemon.asks.A9 = full(9, { type: 'agenda' });
    world.daemon.agendas.A9 = {
      ...SPEC_ROUND,
      agenda: { ...SPEC_ROUND.agenda, rounds: [{ action: { type: 'got-it' }, after: 'Nothing more.' }] },
      action: { type: 'got-it' },
    } as never;
    const root = await open(tableOf(world), 'A9');
    expect(labels(root)).toEqual(['Got it']);
    expect(root.textContent).not.toContain('Nothing more');
    expect(root.querySelector('[data-agenda-after]')).toBeNull();
  });

  it('says what follows also where nothing but words answers', async () => {
    const world = askWorld();
    world.daemon.asks.A9 = full(9, { type: 'agenda', howToResolve: undefined } as never);
    world.daemon.agendas.A9 = {
      ...SPEC_ROUND,
      agenda: { ...SPEC_ROUND.agenda, rounds: [{ action: { type: 'words' }, after: 'I start the work.' }] },
      action: { type: 'words' },
    } as never;
    const root = await open(tableOf(world), 'A9');
    expect(labels(root)).toEqual([]);
    expect(root.querySelector('[data-agenda-after]')?.textContent).toBe('I start the work.');
  });

  describe('what a yes does', () => {
    const asking = (options: readonly object[], after: string) => ({
      ...SPEC_ROUND,
      agenda: {
        ...SPEC_ROUND.agenda,
        rounds: [{ action: { type: 'choice', options }, after }],
      },
      action: { type: 'choice', options },
    });
    const DELETE = [
      { id: 'yes', label: 'Delete it' },
      { id: 'no', label: 'Keep it' },
    ];

    it('is marked in what follows the answer where a yes deletes, over the buttons, and stands nowhere else', async () => {
      const root = await open(
        setup(asking(DELETE, 'I delete the old branch for good. Keep it leaves it as it is.')),
        'A9',
      );
      const yes = root.querySelector('[data-ask-yes]') as HTMLElement;
      expect(yes.textContent).toBe('I delete the old branch for good. Keep it leaves it as it is.');
      expect(
        yes.compareDocumentPosition(root.querySelector('[data-answer]') as HTMLElement) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(root.textContent?.split('I delete the old branch for good.')).toHaveLength(2);
    });

    it('stands before what is pressed where the answers stand in the item: four of them, and one that ALLOWS, whatever it says', async () => {
      const four = [...DELETE, { id: 'half', label: 'Delete half' }, { id: 'ask', label: 'Ask me later' }];
      const allows = {
        ...asking(DELETE, 'The tidy-up goes on.'),
        agenda: {
          ...asking(DELETE, 'The tidy-up goes on.').agenda,
          whereWeAre: '> tidy it up\nThe branch is three weeks old.',
        },
        request: { yes: ['yes'], match: { yes: 'yes', text: 'garden-plan' } },
      };
      for (const round of [asking(four, 'I delete the old branch for good.'), allows]) {
        const root = await open(setup(round as never), 'A9');
        const button = root.querySelector('[data-answer]') as HTMLElement;
        expect(button.closest('[data-ask-answers]')).not.toBeNull();
        expect(button.compareDocumentPosition(root.querySelector('[data-agenda-after]') as HTMLElement)).toBe(
          Node.DOCUMENT_POSITION_PRECEDING,
        );
        if (round === allows) {
          // And nothing it rests on waits behind "More": the person's words on the card stand open.
          expect(root.querySelector('[data-item-card="Where we are"]')?.textContent).toContain('tidy it up');
          expect(root.querySelector('[data-item-card-more]')).toBeNull();
        }
        await mounted?.unmount();
        mounted = null;
      }
    });

    it('is not added by a heavy word in an answer’s own small print: that stands on its button, and what happens after is no heavier', async () => {
      const root = await open(
        setup(
          asking(
            [
              { id: 'yes', label: 'Pay it', detail: 'It costs 40 dollars.' },
              { id: 'no', label: 'Not now' },
            ],
            'I draw it on the plan.',
          ),
        ),
        'A9',
      );
      expect(root.querySelector('[data-ask-yes]')).toBeNull();
      expect(root.textContent).toContain('It costs 40 dollars.');
    });

    it('is not drawn for an item that deletes, costs and publishes nothing: with no page of its own what follows stands over the answers', async () => {
      const root = await open(setup(), 'A9');
      expect(root.querySelector('[data-ask-yes]')).toBeNull();
      const answered = root.querySelector('[data-answer]') as HTMLElement;
      expect(answered.compareDocumentPosition(root.querySelector('[data-agenda-after]') as HTMLElement)).toBe(
        Node.DOCUMENT_POSITION_PRECEDING,
      );
    });
  });

  it('draws the spec approval’s words, its choices with the recommended one marked, why and the linked task', async () => {
    const root = await open(setup(), 'A9');

    // At the bottom only the names; what each of them does is said in "Now".
    expect(labels(root)).toEqual([`Approve${PICK}`, 'Change', 'Not now']);
    expect(root.querySelector('button[data-recommended]')?.getAttribute('data-answer')).toBe('approve');
    expect(root.querySelector('[data-now-part="answers"]')?.textContent?.replace(/\s+/gu, ' ')).toBe(
      'What each answer doesApprove: The spec is right: start the work. My pickBecause approve starts the work when you say yes.Change: It needs changes. ',
    );
    expect(root.querySelector('[data-ask-recommend]')?.textContent).toContain(
      'Because approve starts the work when you say yes.',
    );
    const then = root.querySelector('[data-agenda-after]') as HTMLElement;
    expect(then.textContent).toContain('Not now parks it');
    // The item lies flat on its sheet: no card in it (only Sort quickly has one).
    expect(root.querySelector('.fy-ask-sheet')?.classList.contains('kt-panel')).toBe(false);
    expect(root.querySelector('[data-item-card="Where we are"]')?.textContent).toContain(
      'nothing starts until you say yes',
    );
    expect(root.querySelector('[data-item-below-fold="tasks"]')?.textContent).toBe('Tasks1');
    const context = root.querySelector('[data-now-part="update"]') as HTMLElement;
    expect(context.textContent).toContain('Intent: a clearer badge.');
    expect(
      context.compareDocumentPosition(root.querySelector('[data-answer]') as HTMLElement) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The generic Done row does not stand in for the round.
    expect([...root.querySelectorAll('button')].some(button => button.textContent === 'Done')).toBe(false);
  });

  it('links a +project in the ask’s words when the machine proves it, and leaves an unknown one as text', async () => {
    const proof = {
      scope: 'machine',
      subscribe: () => () => undefined,
      watch: () => () => undefined,
      prove: (key: string) => (key.toLowerCase() === 'ferretry' ? { key: 'ferretry', state: 'open' } : undefined),
      href: (key: string) => (key.toLowerCase() === 'ferretry' ? '/d/x/projects/id-ferretry' : undefined),
    };
    const table = setup({
      ...SPEC_ROUND,
      agenda: { ...SPEC_ROUND.agenda, premise: 'For +ferretry and +ghost: the spec needs your yes.' },
    });
    mounted = await mountShell(
      <WithAppHooks provided={{ 'conversation.reference-proof.project': proof }}>
        <AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />
      </WithAppHooks>,
    );
    const root = mounted.container;
    const links = [...root.querySelectorAll('a[data-fy-reference]')].filter(link => link.textContent?.startsWith('+'));
    expect(links.map(link => link.textContent)).toEqual(['+ferretry']);
    expect(links[0]?.getAttribute('href')).toBe('/d/x/projects/id-ferretry');
    expect(root.textContent).toContain('+ghost');
  });

  describe('a file, a terminal and a project in the words of an item from a ferret', () => {
    const FILE = 'att_ab12cd34ef/clip.mov';
    const WORDS = `See %terminal:dev, %attachment:${FILE} and +ferretry.`;
    const surfaceProof = (key: string, title: string | undefined, opened: string[]) => ({
      scope: 'ferret',
      subscribe: () => () => undefined,
      watch: () => () => undefined,
      prove: (asked: string, scope: { readonly ferret?: string | undefined }) =>
        asked === key && scope.ferret === 'f1'
          ? { key, state: 'open', ...(title === undefined ? {} : { title }) }
          : undefined,
      open: (asked: string) => {
        opened.push(asked);
      },
    });
    const provided = (opened: string[]) => ({
      'conversation.reference-proof.terminal': surfaceProof('dev', undefined, opened),
      'conversation.reference-proof.attachment': surfaceProof(FILE, 'My clip.mov', opened),
      'conversation.reference-proof.project': {
        scope: 'machine',
        subscribe: () => () => undefined,
        watch: () => () => undefined,
        prove: (key: string) => (key === 'ferretry' ? { key, state: 'open' } : undefined),
        href: () => '/d/x/projects/id-ferretry',
        here: (key: string) => {
          opened.push(key);
          return true;
        },
      },
    });
    const fromFerret = () => {
      const world = askWorld();
      world.daemon.asks.A9 = full(9, { type: 'agenda', from: 'f1', about: { kind: 'machine' }, raiser: 'board' });
      world.daemon.agendas.A9 = { ...SPEC_ROUND, agenda: { ...SPEC_ROUND.agenda, premise: WORDS } };
      return tableOf(world);
    };
    const linksOf = (root: ParentNode) => [...root.querySelectorAll<HTMLAnchorElement>('a[data-fy-reference]')];
    const named = (root: ParentNode, text: string) => {
      const link = linksOf(root).find(each => each.textContent === text);
      if (link === undefined) throw new Error(`no link says ${text}`);
      return link;
    };

    it('are all three links on the Agenda page, where no chat is under the item; the file and the project open when pressed', async () => {
      const opened: string[] = [];
      mounted = await mountShell(
        <WithAppHooks provided={provided(opened)}>
          <AskPage ask="A9" onBack={() => {}} runtime={fromFerret().runtime} />
        </WithAppHooks>,
      );
      const root = mounted.container;
      expect(linksOf(root).map(link => link.textContent)).toEqual(['%terminal:dev', 'My clip.mov', '+ferretry']);
      await interact(() => named(root, 'My clip.mov').click());
      await interact(() => named(root, '+ferretry').click());
      expect(opened).toEqual([FILE, 'ferretry']);
    });

    it('over the chat of ANOTHER ferret the file is the item’s own ferret’s, and the terminal stays the chat’s to answer', async () => {
      const opened: string[] = [];
      const asked: string[] = [];
      const chat = {
        surfaceReferenceResolver: (lookup: { readonly surface: string; readonly key: string }) => {
          asked.push(`${lookup.surface}:${lookup.key}`);
          return lookup.surface === 'attachment'
            ? { state: 'closed' as const }
            : { state: 'open' as const, daemonId: 'x', sessionId: 'f2', surface: lookup.surface, key: lookup.key };
        },
        onSurfaceOpen: (target: { readonly sessionId: string; readonly key: string }) => {
          opened.push(`${target.sessionId} ${target.key}`);
        },
      } as never;
      mounted = await mountShell(
        <WithAppHooks provided={provided(opened)}>
          <ReferenceSurfaceProvider surface={chat}>
            <AskPage ask="A9" onBack={() => {}} runtime={fromFerret().runtime} />
          </ReferenceSurfaceProvider>
        </WithAppHooks>,
      );
      const root = mounted.container;
      await interact(() => named(root, 'My clip.mov').click());
      await interact(() => named(root, '%terminal:dev').click());
      expect(opened).toEqual([FILE, 'f2 dev']);
      expect(asked.filter(each => each.startsWith('attachment:'))).toEqual([]);
    });
  });

  it('answers the round with Approve through the agenda’s own route, under the etag it read, once', async () => {
    const table = setup();
    const root = await open(table, 'A9');

    await click(root, '[data-answer="approve"]');

    expect(answers(table)).toHaveLength(1);
    expect(answers(table)[0]?.params).toEqual({ id: 'A9' });
    expect(answers(table)[0]?.body).toEqual({ etag: 'etag-1', reply: { type: 'choice', choice: 'approve' } });
    expect(table.world.daemon.asked.some(each => each.route === 'POST /v1/machine/agenda')).toBe(false);
    expect(root.querySelector('[data-ask-sent]')?.textContent).toBe('Sent');
  });

  describe('a risky yes that needs a typed word', () => {
    const RISKY = {
      ...SPEC_ROUND,
      action: {
        type: 'choice',
        options: [
          { id: 'allow', label: 'Overwrite' },
          { id: 'deny', label: 'Keep' },
        ],
        recommended: 'deny',
        why: 'It is safer.',
      },
      request: { yes: ['allow'], match: { yes: 'allow', text: 'garden-plan' } },
    };
    const field = (root: ParentNode) =>
      root.querySelector<HTMLInputElement>('[data-ask-confirm-word]') as HTMLInputElement;
    const button = (root: ParentNode, key: string) =>
      root.querySelector<HTMLButtonElement>(`[data-answer="${key}"]`) as HTMLButtonElement;

    it('shows the word and its field right above that option; the button is off until the word is typed in full', async () => {
      const table = setup(RISKY);
      const root = await open(table, 'A9');
      expect(root.querySelectorAll('[data-ask-confirm]')).toHaveLength(1);
      expect(root.querySelector('[data-ask-confirm]')?.textContent).toBe('To pick “Overwrite”, type: garden-plan');
      expect(root.querySelector('[data-ask-confirm]')?.nextElementSibling).toBe(button(root, 'allow'));
      expect(button(root, 'allow').disabled).toBe(true);
      expect(button(root, 'deny').disabled).toBe(false);
      for (const wrong of ['garden', 'Garden-plan', 'garden-plan now']) {
        await typeInto(field(root), wrong);
        expect([wrong, button(root, 'allow').disabled]).toEqual([wrong, true]);
      }
      await click(root, '[data-answer="allow"]');
      expect(answers(table)).toHaveLength(0);

      // A phone's keyboard adds a space after a word it completes.
      await typeInto(field(root), 'garden-plan ');
      expect(button(root, 'allow').disabled).toBe(false);
      await click(root, '[data-answer="allow"]');
      expect(answers(table).map(each => each.body)).toEqual([
        { etag: 'etag-1', reply: { type: 'choice', choice: 'allow', match: 'garden-plan' } },
      ]);
      expect(root.querySelector('[data-ask-sent]')?.textContent).toBe('Sent');
    });

    it('leaves the other options free, and never sends the word with them', async () => {
      const table = setup(RISKY);
      const root = await open(table, 'A9');
      await typeInto(field(root), 'garden-plan');
      await click(root, '[data-answer="deny"]');
      expect(answers(table).map(each => each.body)).toEqual([
        { etag: 'etag-1', reply: { type: 'choice', choice: 'deny' } },
      ]);
    });

    it('forgets the word when the round was rewritten: it is typed again for what is on screen now', async () => {
      const table = setup(RISKY);
      table.world.daemon.answer = { status: 409, code: 'stale', message: 'That round was rewritten.' };
      const root = await open(table, 'A9');
      await typeInto(field(root), 'garden-plan');
      table.world.daemon.agendas.A9 = { ...RISKY, etag: 'etag-2' };
      await click(root, '[data-answer="allow"]');
      await spin();
      expect(field(root).value).toBe('');
      expect(button(root, 'allow').disabled).toBe(true);
    });

    it('draws no field where no option needs a word, or the word guards an option that is not offered', async () => {
      expect((await open(setup(), 'A9')).querySelector('[data-ask-confirm]')).toBeNull();
      const other = await open(setup({ ...RISKY, request: { match: { yes: 'gone', text: 'x' } } }), 'A9');
      expect(other.querySelector('[data-ask-confirm]')).toBeNull();
      expect(button(other, 'allow').disabled).toBe(false);
    });
  });

  it('draws the autonomy question the same way, and says the daemon’s words when it refuses the answer', async () => {
    const autonomy = {
      ...SPEC_ROUND,
      id: 'A10',
      agenda: {
        ...SPEC_ROUND.agenda,
        title: 'How should this topic run?',
        links: { tasks: [], artifacts: [] },
        rounds: [
          {
            action: {
              type: 'choice',
              options: [
                { id: 'own', label: 'Keep going on its own' },
                { id: 'ask', label: 'Ask me every time' },
              ],
              recommended: 'ask',
              why: 'Asking costs a tap; running on cannot be called back.',
            },
            after: 'Your word is kept for the whole topic.',
          },
        ],
      },
      action: {
        type: 'choice',
        options: [
          { id: 'own', label: 'Keep going on its own' },
          { id: 'ask', label: 'Ask me every time' },
        ],
        recommended: 'ask',
        why: 'Asking costs a tap; running on cannot be called back.',
      },
    };
    const table = setup(autonomy);
    table.world.daemon.answer = { status: 409, code: 'closed', message: 'That round was already answered.' };
    const root = await open(table, 'A9');

    expect(labels(root)).toEqual(['Keep going on its own', `Ask me every time${PICK}`]);
    expect(root.querySelector('[data-now-part="answers"]')?.textContent).toContain(
      'because asking costs a tap; running on cannot be called back',
    );
    expect(root.querySelector('[data-item-below-fold="tasks"]')).toBeNull();
    await click(root, '[data-answer="ask"]');

    expect(root.querySelector('[data-ask-refused]')?.textContent).toBe(
      'This question was closed before your answer arrived.',
    );
    expect(root.querySelector('[data-ask-sent]')).toBeNull();
  });

  it('hands each linked task to Board’s own reference renderer, so it is proved before it links', async () => {
    const table = setup();
    const drawn: Record<string, unknown>[] = [];
    mounted = await mount(
      <ShellContext.Provider value={shellWithInputOwner(drawn, 'board', 'reference:&')}>
        <RouterProvider>
          <AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />
        </RouterProvider>
      </ShellContext.Provider>,
    );
    await spin();
    expect(drawn).toEqual([]);
    await click(mounted.container, '[data-item-below-fold="tasks"] button');

    expect(drawn.map(value => value.id)).toContain('F1');
    // As a row: its name, type and status, never its code alone.
    expect(drawn.every(value => value.as === 'row')).toBe(true);
    expect(mounted.container.querySelector('[data-item-below-task="F1"] [data-probe-input-form]')).not.toBeNull();
  });

  it('lets the owner press the same button again after a refused answer: held is in flight only', async () => {
    const table = setup();
    table.world.daemon.answer = { status: 403, code: 'refused', message: 'Not from this device.' };
    const root = await open(table, 'A9');

    await click(root, '[data-answer="approve"]');
    expect(root.querySelector('[data-ask-refused]')?.textContent).toBe('Not from this device.');
    expect(answers(table)).toHaveLength(1);

    table.world.daemon.answer = { status: 200 };
    await click(root, '[data-answer="approve"]');

    expect(answers(table)).toHaveLength(2);
    expect(root.querySelector('[data-ask-sent]')?.textContent).toBe('Sent');
    expect(root.querySelector('[data-ask-refused]')).toBeNull();
    // The round was read again after the refusal: a stale etag is the usual reason a reply is turned away.
    expect(table.world.daemon.asked.filter(each => each.route === 'GET /v1/agendas/:id').length).toBeGreaterThan(1);
  });

  it('reads a rewritten round again after a stale refusal, answers under its new etag and clears the old press', async () => {
    const table = setup();
    table.world.daemon.answer = { status: 409, code: 'stale', message: 'That round was rewritten.' };
    const root = await open(table, 'A9');

    // The writer rewrote the round while the page stayed open: the reply under the etag the page holds is turned away.
    table.world.daemon.agendas.A9 = { ...SPEC_ROUND, etag: 'etag-2' };
    await click(root, '[data-answer="approve"]');
    await spin();
    // The round was read again under its new etag, and the refusal's words stay so the owner can see why.
    expect(root.querySelector('[data-ask-refused]')?.textContent).toBe('That round was rewritten.');

    table.world.daemon.answer = { status: 200 };
    await click(root, { text: 'Not now' });
    await spin();

    expect(answers(table).map(each => (each.body as { etag: string }).etag)).toEqual(['etag-1', 'etag-2']);
    expect(answers(table)[1]?.body).toEqual({ etag: 'etag-2', reply: { type: 'choice', choice: 'not-now' } });
    expect(root.querySelector('[data-ask-sent]')?.textContent).toBe('Sent');
    expect(root.querySelector('[data-ask-refused]')).toBeNull();
  });

  it('draws a Later round as its own reply, and the clock parks an agenda round with its own reply', async () => {
    const later = {
      ...SPEC_ROUND,
      action: { type: 'later' },
      agenda: { ...SPEC_ROUND.agenda, rounds: [{ action: { type: 'later' }, after: 'It comes back in 14 days.' }] },
    };
    const table = setup(later);
    const root = await open(table, 'A9');

    // ONE Later per item: the round's own Later button is not drawn beside the clock, and the clock sends a time.
    expect([...root.querySelectorAll('button')].map(button => button.textContent)).not.toContain('Later');
    expect(root.querySelector('[data-ask-later]')).not.toBeNull();
    await click(root, '[data-ask-later]');

    expect(answers(table)).toHaveLength(1);
    expect(answers(table)[0]?.body).toMatchObject({
      etag: 'etag-1',
      reply: { type: 'later', until: expect.any(String) },
    });
    expect(table.world.daemon.asked.some(each => each.route === 'POST /v1/machine/agenda')).toBe(false);
    expect(root.querySelector('[data-ask-later-bar]')?.textContent).toContain('Back at');
  });

  it('keeps an OPTION whose id is "later": only a round that asks for a Later leaves its button to the clock', async () => {
    const root = await open(
      setup({
        ...SPEC_ROUND,
        action: {
          type: 'choice',
          options: [
            { id: 'now', label: 'Now' },
            { id: 'later', label: 'In spring' },
          ],
          recommended: 'now',
          why: 'It is ready.',
        },
      }),
      'A9',
    );
    expect(root.querySelector('[data-answer="later"]')?.textContent).toContain('In spring');
    expect(root.querySelector('[data-ask-later]')).not.toBeNull();
  });

  it('sends one act at a time: while a Later is on its way an answer is held, and no time is said yet', async () => {
    const table = setup();
    const root = await open(table, 'A9');
    const call = table.runtime.client.call;
    const gate: { open: () => void } = { open: () => undefined };
    const waiting = new Promise<void>(resolve => {
      gate.open = resolve;
    });
    table.runtime.client.call = (async (route: string, init: never) => {
      if (route === 'POST /v1/agendas/:id/answer') await waiting;
      return await call.call(table.runtime.client, route, init);
    }) as never;
    await click(root, '[data-ask-later]');
    expect(root.querySelector('[data-ask-later-bar]')?.textContent).toContain('Sending…');
    expect(root.querySelector('[data-ask-later-bar]')?.textContent).not.toContain('Back at');
    expect(root.querySelector<HTMLButtonElement>('[data-answer="approve"]')?.disabled).toBe(true);
    await interact(async () => {
      gate.open();
      await waiting;
    });
    await spin();
    expect(root.querySelector('[data-ask-later-bar]')?.textContent).toContain('Back at');
    expect(answers(table)).toHaveLength(1);
  });

  it('draws no Later button of a round in a deck either: the deck’s one Later sends it, with a time', async () => {
    const table = setup({
      ...SPEC_ROUND,
      action: { type: 'later' },
      agenda: { ...SPEC_ROUND.agenda, rounds: [{ action: { type: 'later' }, after: 'It comes back.' }] },
    });
    const held: { later: ((until: string | null) => Promise<unknown>) | null } = { later: null };
    const seam = {
      facts: (fact: { later: typeof held.later } | null) => {
        held.later = fact?.later ?? null;
      },
      onSending: () => true,
      onSent: () => undefined,
      onRefused: () => undefined,
      onUnknown: () => undefined,
    };
    mounted = await mountShell(<AskPage ask="A9" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();

    expect(mounted.container.querySelector('[data-answer="later"]')).toBeNull();
    expect(mounted.container.querySelector('[data-ask-later]')).toBeNull();
    await held.later?.('2099-01-01T09:00:00.000Z');
    expect(answers(table)[0]?.body).toMatchObject({ reply: { type: 'later', until: '2099-01-01T09:00:00.000Z' } });
  });

  it('the clock parks a choice round with the round’s etag and a time, says Back at, and Undo unsnoozes', async () => {
    const table = setup();
    let left = 0;
    const root = await open(table, 'A9', () => {
      left += 1;
    });
    await click(root, '[data-ask-later]');
    const sent = answers(table)[0]?.body as { etag: string; reply: { type: string; until: string } };
    expect([sent.etag, sent.reply.type]).toEqual(['etag-1', 'later']);
    expect(new Date(sent.reply.until).getHours()).toBe(9);
    expect(left).toBe(0);
    expect(root.querySelector('[data-ask-later-bar]')?.textContent).toContain('Back at 9:00 AM');
    // Undo of an agenda object goes by the owner's own machine route: the ferret's route refuses the generic snooze verb on an agenda.
    await click(root, '[data-ask-undo]');
    const machine = table.world.daemon.asked.filter(each => each.route === 'POST /v1/machine/agenda');
    expect(machine.map(each => each.body)).toEqual([{ action: 'unsnooze', id: 'A9' }]);
    expect(root.querySelector('[data-ask-later-bar]')).toBeNull();
  });

  it('answers a got-it round, draws a form in the page, and says when the round cannot be read', async () => {
    const gotIt = {
      ...SPEC_ROUND,
      action: { type: 'got-it' },
      agenda: { ...SPEC_ROUND.agenda, rounds: [{ action: { type: 'got-it' }, after: 'Nothing more.' }] },
    };
    const table = setup(gotIt);
    const root = await open(table, 'A9');
    await click(root, { text: 'Got it' });
    expect(answers(table)[0]?.body).toEqual({ etag: 'etag-1', reply: { type: 'got-it' } });

    const form = await open(setup({ ...SPEC_ROUND, action: { type: 'form', fields: [] } }), 'A9');
    expect(form.querySelector('[data-agenda-form]')).not.toBeNull();
    expect(form.textContent).not.toContain('fy topic agenda answer');
    expect(form.querySelector('[data-ask-more]')).not.toBeNull();

    const broken = await open(setup({ not: 'an agenda' }), 'A9');
    expect(broken.textContent).toContain('Couldn’t read this agenda’s round.');
    // What is asked was never read, so it cannot be closed from here; going on is always possible.
    await click(broken, '[data-ask-more]');
    const items = [...document.body.querySelectorAll('[role="menu"] button')].map(b => b.textContent);
    expect(items).toContain('Skip');
    expect(items).not.toContain('Not needed');
  });
});

describe('an ask closed with the owner’s yes while its page is open', () => {
  it('leaves by itself and says Approved, but a closed ask opened from the Log stays', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, { state: 'open' });
    let left = 0;
    const root = await open(tableOf(world), 'A1', () => {
      left += 1;
    });
    expect(left).toBe(0);
    world.daemon.asks.A1 = full(1, { state: 'dismissed', closeReason: 'approved' });
    await interact(() => world.changed());
    await spin();
    expect(left).toBe(1);
    expect(answeredNotice.snapshot()).toMatch(/^Approved: /u);
    expect(root).toBeDefined();
    // The same closed ask opened fresh (from the Log) is only read, never left.
    await mounted?.unmount();
    mounted = null;
    let again = 0;
    await open(tableOf(world), 'A1', () => {
      again += 1;
    });
    await spin();
    expect(again).toBe(0);
  });

  it('stays on a value that was given: that is no yes to a document, and its own card says what came of it', async () => {
    const world = askWorld();
    const entry = { type: 'input', raiser: 'vault', raiseKey: `vault.input:${'a'.repeat(32)}` };
    world.daemon.asks.A1 = full(1, { ...entry, state: 'open' } as never);
    let left = 0;
    await open(tableOf(world), 'A1', () => {
      left += 1;
    });
    world.daemon.asks.A1 = full(1, { ...entry, state: 'dismissed', closeReason: 'approved' } as never);
    await interact(() => world.changed());
    await spin();
    expect(left).toBe(0);
  });

  it('stays on the old ferrets: their card says the day the first ones go, and until when one can be kept', async () => {
    const world = askWorld();
    const due = { type: 'task', raiser: 'ferrets', from: undefined, about: { kind: 'machine' } };
    let left = 0;
    for (const [raiseKey, leaves] of [
      ['ferrets.delete-warning:1', 0],
      ['ferrets.other:1', 1],
    ] as const) {
      world.daemon.asks.A1 = full(1, { ...due, raiseKey, state: 'open' } as never);
      left = 0;
      await open(tableOf(world), 'A1', () => {
        left += 1;
      });
      world.daemon.asks.A1 = full(1, { ...due, raiseKey, state: 'dismissed', closeReason: 'approved' } as never);
      await interact(() => world.changed());
      await spin();
      expect(left).toBe(leaves);
      await mounted?.unmount();
      mounted = null;
    }
  });
});

describe('a program\u2019s question on its own page and the Requests window', () => {
  const Real = globalThis.IntersectionObserver;
  afterEach(() => {
    globalThis.IntersectionObserver = Real;
  });
  /** The page lies in front of the person, or out of their sight. */
  const sight = (inFront: boolean): void => {
    globalThis.IntersectionObserver = class {
      constructor(private readonly hear: (seen: readonly object[]) => void) {}
      observe(): void {
        const box = { height: inFront ? 600 : 0 };
        queueMicrotask(() =>
          this.hear([
            {
              isIntersecting: inFront,
              intersectionRatio: inFront ? 1 : 0,
              intersectionRect: box,
              rootBounds: { height: 800 },
            },
          ]),
        );
      }
      disconnect(): void {}
    } as unknown as typeof IntersectionObserver;
  };
  const COMMAND = {
    type: 'choice',
    raiser: 'git-accounts',
    raiseKey: 'gh-ask:ab12:1',
    request: 'own',
    options: [{ label: 'Allow once' }, { label: 'No' }],
  };
  /** Opened, and the first moments in which the page only says "it is coming" are over. */
  const onScreen = async (over: object): Promise<{ readonly atFirst: boolean; readonly held: () => boolean }> => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, over as never);
    const table = tableOf(world);
    const { daemonId } = table.runtime.connection;
    await open(table);
    await spin();
    const atFirst = isRequestOnScreen(daemonId, 'A1');
    await interact(() => settleRequestComing(daemonId, 'A1'));
    return { atFirst, held: () => isRequestOnScreen(daemonId, 'A1') };
  };

  it('in front of the person it keeps the window away, from its first moment until it goes', async () => {
    sight(true);
    const { atFirst, held } = await onScreen(COMMAND);
    expect(mounted?.container.textContent).toContain('Allow this command');
    expect([atFirst, held()]).toEqual([true, true]);
    await mounted?.unmount();
    mounted = null;
    expect(held()).toBe(false);
  });

  it('the page of a watch that waits for a yes is its card too', async () => {
    sight(true);
    const watch = { type: 'yesno', raiser: 'loops', raiseKey: 'loops.watch:F12:ab12', request: 'own' };
    const { atFirst, held } = await onScreen(watch);
    expect([atFirst, held()]).toEqual([true, true]);
  });

  it('out of sight it does not, and an ordinary question never does', async () => {
    sight(false);
    expect((await onScreen(COMMAND)).held()).toBe(false);
    await mounted?.unmount();
    sight(true);
    const plain = await onScreen({ type: 'yesno' });
    expect([plain.atFirst, plain.held()]).toEqual([false, false]);
  });
});
