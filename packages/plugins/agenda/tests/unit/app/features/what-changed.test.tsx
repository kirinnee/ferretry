/**
 * "WHAT CHANGED" on a topic's or an agenda's page: the control exists only when a previous stored version does, opens the
 * current words against it through the one Work prose renderer. On a page it is asked for in "…" on top and opens under the title.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { viewerMoment } from '@ferretry/app';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { askWorld, full, page, row, type AskWorld } from '../../../support/app/ask-world.ts';
import { WhatChanged } from '../../../../app/features/changes/what-changed.tsx';
import { click, mountShell, Shell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { offersChanges, openChanges } from '../../../support/app/item-changes.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const STAMP = { etag: 'A1.v1', at: '2026-12-18T20:30:00.000Z' };
const topic = (premise: string, tabs = [{ id: 'status', title: 'Status', type: 'status', body: 'On track' }]) => ({
  title: 'Release 5',
  premise,
  context: '',
  tabs,
});
const agenda = (whereWeAre: string) => ({
  title: 'Spec ready',
  topic: 'A1',
  premise: 'The spec is done.',
  context: '',
  whereWeAre,
  rounds: [{ action: { type: 'got-it' }, after: 'Nothing happens.' }],
  links: { tasks: [], artifacts: [] },
});

const world = (type: 'topic' | 'agenda' | 'task', routes: NonNullable<AskWorld['daemon']['routes']> = {}): AskWorld => {
  const w = askWorld();
  w.daemon.asks.A1 = full(1, { type, why: 'The words' });
  w.daemon.routes = routes;
  return w;
};

const open = async (w: AskWorld): Promise<HTMLElement> => {
  const table = tableOf(w);
  mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />);
  return mounted.container;
};

const control = (root: ParentNode) => root.querySelector<HTMLButtonElement>('[data-what-changed] button');
const asked = (w: AskWorld, route: string) => w.daemon.asked.filter(each => each.route === route).length;

describe('the control', () => {
  it('is not there for an object written once, for a task, or when the machine cannot say', async () => {
    const once = world('topic', { 'GET /v1/topics/:id': () => ({ etag: 'A1.v1', topic: topic('P') }) });
    expect(await offersChanges(await open(once))).toBe(false);
    await mounted?.unmount();
    const task = world('task');
    expect(await offersChanges(await open(task))).toBe(false);
    expect(asked(task, 'GET /v1/topics/:id')).toBe(0);
    await mounted?.unmount();
    const refused = world('agenda', {
      'GET /v1/agendas/:id': () => Object.assign(new Error('no'), { status: 500 }),
    });
    expect(await offersChanges(await open(refused))).toBe(false);
  });

  it('opens a topic against its previous version over everything else, then closes, and the keyboard comes back to "…"', async () => {
    const w = world('topic', {
      'GET /v1/topics/:id': () => ({
        etag: 'A1.v2',
        previous: STAMP,
        topic: topic('We ship **5.0** on Monday.', [
          { id: 'status', title: 'Status', type: 'status', body: 'At risk' },
          { id: 'plan', title: 'Plan', type: 'plan', body: 'New plan' },
        ]),
      }),
      'GET /v1/topics/:id/previous': () => ({
        ...STAMP,
        of: 'A1.v2',
        topic: topic('We ship **5.0**.'),
      }),
    });
    const root = await open(w);
    // Nothing of it stands on the page until it is asked for.
    expect(root.querySelector('[data-what-changed]')).toBeNull();
    expect(root.querySelector('.fy-ask-parts')?.textContent).not.toContain('What changed');
    expect(asked(w, 'GET /v1/topics/:id/previous')).toBe(0);

    await openChanges(root);
    const box = root.querySelector('[data-what-changed]') as HTMLElement;
    expect(box.querySelector('h2')?.textContent).toBe('What changed');
    expect(document.activeElement).toBe(box);
    expect(root.querySelector('.fy-ask-parts')?.firstElementChild).toBe(box);
    const body = root.querySelector('.fy-changes__body') as HTMLElement;
    expect(body.hidden).toBe(false);
    expect(body.querySelector('[data-changes-since]')?.textContent).toContain(
      `How it was on ${viewerMoment(STAMP.at)}`,
    );
    expect([...body.querySelectorAll('.fy-changes__label')].map(each => each.textContent)).toEqual([
      'Premise',
      'Tab: Status',
      'Tab: Plan (new)',
    ]);
    const premise = body.querySelector('[data-change="premise"]') as HTMLElement;
    expect(premise.querySelector('[data-side="before"]')?.textContent).toContain('We ship 5.0.');
    expect(premise.querySelector('[data-side="after"] strong')?.textContent).toBe('5.0');
    const plan = body.querySelector('[data-change="tab:plan"]') as HTMLElement;
    expect(plan.querySelector('[data-side="before"]')).toBeNull();
    expect(plan.querySelector('[data-side="after"]')?.textContent).toContain('New plan');

    (root.querySelector('[data-changes-close]') as HTMLElement).focus();
    await click(root, '[data-changes-close]');
    expect(root.querySelector('[data-what-changed]')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('[data-ask-more]'));
  });

  it('opens an agenda, counting the blocks that did not change', async () => {
    const w = world('agenda', {
      'GET /v1/agendas/:id': () => ({
        etag: 'A1.v3',
        previous: STAMP,
        agenda: agenda('First.\n\nSecond.\n\nThird, rewritten.'),
      }),
      'GET /v1/agendas/:id/previous': () => ({
        ...STAMP,
        of: 'A1.v3',
        agenda: agenda('First.\n\nSecond.\n\nThird.'),
      }),
    });
    const root = await open(w);
    await openChanges(root);
    const part = root.querySelector('[data-change="where-we-are"]') as HTMLElement;
    expect(root.querySelector('[data-changes-since]')?.textContent).toMatch(
      /^How it was (at|on) .+, and how it is now\.$/u,
    );
    expect(part.querySelector('.fy-changes__label')?.textContent).toBe('Where we are');
    expect(part.querySelector('.fy-changes__same'), 'no count of unchanged blocks is drawn').toBeNull();
    expect(part.querySelector('[data-side="before"]')?.textContent).toContain('Third.');
    expect(part.querySelector('[data-side="after"]')?.textContent).toContain('Third, rewritten.');
  });

  it('says so when only the etag moved, and the machine’s words when the read fails', async () => {
    const same = world('topic', {
      'GET /v1/topics/:id': () => ({ etag: 'A1.v2', previous: STAMP, topic: topic('P') }),
      'GET /v1/topics/:id/previous': () => ({ ...STAMP, of: 'A1.v2', topic: topic('P') }),
    });
    const root = await open(same);
    await openChanges(root);
    expect(root.querySelector('.fy-changes__empty')?.textContent).toBe('Nothing in its words differs.');
    await mounted?.unmount();

    let previous = 0;
    const failing = world('topic', {
      'GET /v1/topics/:id': () => ({ etag: 'A1.v2', previous: STAMP, topic: topic('P') }),
      'GET /v1/topics/:id/previous': () => {
        previous += 1;
        return previous === 1
          ? Object.assign(new Error('The daemon is busy'), { status: 503 })
          : { ...STAMP, of: 'A1.v2', topic: topic('Q') };
      },
    });
    const again = await open(failing);
    await openChanges(again);
    expect(again.querySelector('.fy-changes__error')?.textContent).toBe('The daemon is busy');
    await click(again, '[data-changes-close]');
    await openChanges(again);
    expect(again.querySelector('.fy-changes__error')).toBeNull();
    expect(again.querySelector('[data-change="premise"]')).not.toBeNull();
  });

  it('says what it could not read when the failure carries no words', async () => {
    const w = world('topic', {
      'GET /v1/topics/:id': () => ({ etag: 'A1.v2', previous: STAMP, topic: topic('P') }),
      'GET /v1/topics/:id/previous': () => new Error(''),
    });
    const root = await open(w);
    await openChanges(root);
    expect(root.querySelector('.fy-changes__error')?.textContent).toBe('Couldn’t read what changed.');
  });

  it('closes again when the previous version vanished before it was opened', async () => {
    let calls = 0;
    const w = world('topic', {
      'GET /v1/topics/:id': () => {
        calls += 1;
        return calls === 1
          ? { etag: 'A1.v2', previous: STAMP, topic: topic('P') }
          : { etag: 'A1.v2', topic: topic('P') };
      },
    });
    const root = await open(w);
    await openChanges(root);
    expect(root.querySelector('[data-what-changed]')).toBeNull();
  });
});

describe('one object at a time', () => {
  it('moving between ask pages closes the control and reads the new ask, never the old ask’s diff', async () => {
    const w = askWorld();
    w.daemon.asks.A1 = full(1, { type: 'topic', why: 'The words' });
    w.daemon.asks.A2 = full(2, { type: 'agenda', why: 'The words' });
    w.daemon.routes = {
      'GET /v1/topics/:id': () => ({ etag: 'A1.v2', previous: STAMP, topic: topic('Topic premise NEW') }),
      'GET /v1/topics/:id/previous': () => ({ ...STAMP, of: 'A1.v2', topic: topic('Topic premise OLD') }),
      'GET /v1/agendas/:id': () => ({
        etag: 'A2.v2',
        previous: STAMP,
        agenda: agenda('Agenda where we are NEW'),
      }),
      'GET /v1/agendas/:id/previous': () => ({
        ...STAMP,
        of: 'A2.v2',
        agenda: agenda('Agenda where we are OLD'),
      }),
    };
    const table = tableOf(w);
    mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />);
    const root = mounted.container;
    await openChanges(root);
    expect(root.querySelector('[data-change="premise"]')?.textContent).toContain('Topic premise OLD');

    await mounted.render(
      <Shell>
        <AskPage ask="A2" onBack={() => {}} runtime={table.runtime} />
      </Shell>,
    );
    await spin();
    expect(root.querySelector('[data-what-changed]')).toBeNull();
    expect(asked(w, 'GET /v1/agendas/:id/previous')).toBe(0);

    await openChanges(root);
    expect(asked(w, 'GET /v1/agendas/:id/previous')).toBe(1);
    expect(root.querySelector('[data-change="where-we-are"]')?.textContent).toContain('Agenda where we are OLD');
    expect(root.textContent).not.toContain('Topic premise');
  });

  it('a rewrite while the control stays mounted closes the open diff and looks for the new previous version', async () => {
    let etag = 'A1.v2';
    let premise = 'Premise v2';
    let before = 'Premise v1';
    const w = askWorld();
    w.daemon.routes = {
      'GET /v1/topics/:id': () => ({ etag, previous: STAMP, topic: topic(premise) }),
      'GET /v1/topics/:id/previous': () => ({ ...STAMP, of: etag, topic: topic(before) }),
    };
    const table = tableOf(w);
    // Re-rendered under the same Shell that `mountShell` put it in: the SAME element tree, so nothing remounts.
    const view = (version: string) => <WhatChanged id="A1" kind="topic" runtime={table.runtime} version={version} />;
    mounted = await mountShell(view('1'));
    const root = mounted.container;
    await click(root, '[data-what-changed] button');
    expect(root.querySelector('[data-change="premise"]')?.textContent).toContain('Premise v1');
    expect(asked(w, 'GET /v1/topics/:id')).toBe(2);

    etag = 'A1.v3';
    premise = 'Premise v3';
    before = 'Premise v2';
    await mounted.render(<Shell>{view('2')}</Shell>);
    await spin();
    // The diff that was open was of the version before: it is closed, and the stamp was read again.
    expect(control(root)?.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('[data-change]')).toBeNull();
    expect(asked(w, 'GET /v1/topics/:id')).toBe(3);
    await click(root, '[data-what-changed] button');
    expect(root.querySelector('[data-change="premise"]')?.textContent).toContain('Premise v2');
    expect(root.querySelector('[data-change="premise"]')?.textContent).not.toContain('Premise v1');
  });

  it('a rewrite while it is open on a page closes it, and the keyboard stays in the field he types in', async () => {
    let etag = 'A1.v2';
    const w = askWorld({ '': page([]) });
    w.daemon.asks.A1 = full(1, { type: 'topic', why: 'Premise', version: 2 });
    w.daemon.routes = {
      'GET /v1/topics/:id': () => ({ etag, previous: STAMP, topic: topic(`Premise of ${etag}`) }),
      'GET /v1/topics/:id/previous': () => ({ ...STAMP, of: etag, topic: topic('Premise before') }),
    };
    const table = tableOf(w);
    mounted = await mountShell(
      <>
        <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
        <textarea data-typing="" />
      </>,
    );
    const root = mounted.container;
    await openChanges(root);
    expect(root.querySelector('[data-change="premise"]')).not.toBeNull();
    expect(asked(w, 'GET /v1/topics/:id/previous')).toBe(1);
    const typing = root.querySelector('[data-typing]') as HTMLTextAreaElement;
    typing.focus();

    etag = 'A1.v3';
    w.daemon.asks.A1 = full(1, { type: 'topic', why: 'Premise', version: 3 });
    w.changed();
    await spin();
    expect(root.querySelector('[data-what-changed]')).toBeNull();
    expect(document.activeElement).toBe(typing);
    // Nothing was compared again by itself; the next press compares the new version.
    expect(asked(w, 'GET /v1/topics/:id/previous')).toBe(1);
    await openChanges(root);
    expect(root.querySelector('[data-change="premise"]')?.textContent).toContain('A1.v3');
  });

  /** One page held open on a topic written once, rewritten while it stays mounted; `rows` is what the open list holds meanwhile. */
  const keptOpen = async (rows: ReturnType<typeof row>[], why: readonly [string, string] = ['Premise', 'Premise']) => {
    let rewritten = false;
    const w = askWorld({ '': page(rows) });
    w.daemon.asks.A1 = full(1, { type: 'topic', why: why[0], version: 1 });
    w.daemon.routes = {
      'GET /v1/topics/:id': () =>
        rewritten
          ? { etag: 'A1.v2', previous: STAMP, topic: topic('Premise v2') }
          : { etag: 'A1.v1', topic: topic('Premise') },
      'GET /v1/topics/:id/previous': () => ({ ...STAMP, of: 'A1.v2', topic: topic('Premise') }),
    };
    const table = tableOf(w);
    mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />);
    const root = mounted.container;
    expect(await offersChanges(root)).toBe(false);
    rewritten = true;
    w.daemon.asks.A1 = full(1, { type: 'topic', why: why[1], version: 2 });
    w.changed();
    await spin();
    return root;
  };

  it('a first rewrite whose list summary is identical (a premise past the clip) shows the control', async () => {
    const lead = 'a'.repeat(170);
    const root = await keptOpen(
      [row(1, { type: 'topic', summary: lead.slice(0, 160) })],
      [`${lead} old ending`, `${lead} new ending`],
    );
    expect(await offersChanges(root)).toBe(true);
  });

  it('a first rewrite of the tabs or context alone, with the row untouched, shows the control', async () => {
    const root = await keptOpen([row(1, { type: 'topic', summary: 'Premise' })]);
    expect(await offersChanges(root)).toBe(true);
  });

  it('a first rewrite of a page whose ask is absent from the open list shows the control', async () => {
    const root = await keptOpen([]);
    expect(await offersChanges(root)).toBe(true);
  });

  it('a client with no event stream reads the ask again when the window gets focus', async () => {
    let rewritten = false;
    const w = askWorld({ '': page([]) });
    w.daemon.asks.A1 = full(1, { type: 'topic', why: 'Premise', version: 1 });
    w.daemon.routes = {
      'GET /v1/topics/:id': () =>
        rewritten
          ? { etag: 'A1.v2', previous: STAMP, topic: topic('Premise v2') }
          : { etag: 'A1.v1', topic: topic('Premise') },
      'GET /v1/topics/:id/previous': () => ({ ...STAMP, of: 'A1.v2', topic: topic('Premise') }),
    };
    const table = tableOf(w);
    delete (table.runtime.client as { subscribe?: unknown }).subscribe;
    mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />);
    const root = mounted.container;
    expect(await offersChanges(root)).toBe(false);
    rewritten = true;
    w.daemon.asks.A1 = full(1, { type: 'topic', why: 'Premise', version: 2 });
    globalThis.dispatchEvent(new Event('focus'));
    await spin();
    expect(await offersChanges(root)).toBe(true);
  });

  it('moving to an ask with no previous version takes the control away', async () => {
    const w = askWorld();
    w.daemon.asks.A1 = full(1, { type: 'topic', why: 'The words' });
    w.daemon.asks.A2 = full(2, { type: 'topic', why: 'The words' });
    let release: (value: unknown) => void = () => {};
    const slow = new Promise(resolve => {
      release = resolve;
    });
    w.daemon.routes = {
      'GET /v1/topics/:id': (init: { params?: Record<string, string> }) =>
        init.params?.id === 'A2' ? slow : { etag: 'A1.v2', previous: STAMP, topic: topic('Topic premise NEW') },
      'GET /v1/topics/:id/previous': () => ({ ...STAMP, of: 'A1.v2', topic: topic('Topic premise OLD') }),
    };
    const table = tableOf(w);
    mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />);
    const root = mounted.container;
    await openChanges(root);
    expect(root.querySelector('[data-change="premise"]')).not.toBeNull();
    await mounted.render(
      <Shell>
        <AskPage ask="A2" onBack={() => {}} runtime={table.runtime} />
      </Shell>,
    );
    await spin();
    // While the new ask's own read is on its way, the old ask's diff is not drawn.
    expect(await offersChanges(root)).toBe(false);
    expect(root.textContent).not.toContain('Topic premise');
    release({ etag: 'A2.v1', topic: topic('Once') });
    await spin();
    expect(await offersChanges(root)).toBe(false);
  });

  it('the control itself leaves nothing of the last object behind, and drops a late answer for it', async () => {
    const answers: { release: (value: unknown) => void; fail: (reason: Error) => void }[] = [];
    const late = (): Promise<unknown> =>
      new Promise((release, reject) => {
        answers.push({ release, fail: reject });
      });
    const w = askWorld();
    w.daemon.routes = {
      'GET /v1/topics/:id': () => ({ etag: 'A1.v2', previous: STAMP, topic: topic('Topic premise NEW') }),
      'GET /v1/topics/:id/previous': () => late(),
      'GET /v1/agendas/:id': () => ({ etag: 'A2.v2', previous: STAMP, agenda: agenda('Agenda NEW') }),
    };
    const table = tableOf(w);
    const view = (id: string, kind: 'topic' | 'agenda') => (
      <Shell>
        <WhatChanged id={id} kind={kind} runtime={table.runtime} />
      </Shell>
    );
    mounted = await mountShell(view('A1', 'topic'));
    const root = mounted.container;
    await click(root, '[data-what-changed] button');
    expect(control(root)?.getAttribute('aria-expanded')).toBe('true');

    await mounted.render(view('A2', 'agenda'));
    await spin();
    expect(control(root)?.getAttribute('aria-expanded')).toBe('false');

    // The first object's read lands after the page moved: it is not drawn on the second.
    answers[0]?.release({ ...STAMP, of: 'A1.v2', topic: topic('Topic premise OLD') });
    await spin();
    expect(control(root)?.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('[data-change]')).toBeNull();

    // And neither is its failure.
    await mounted.render(view('A1', 'topic'));
    await spin();
    await click(root, '[data-what-changed] button');
    await mounted.render(view('A2', 'agenda'));
    await spin();
    answers[1]?.fail(new Error('The daemon is busy'));
    await spin();
    expect(root.querySelector('.fy-changes__error')).toBeNull();
    expect(control(root)?.getAttribute('aria-expanded')).toBe('false');
  });
});
