/**
 * "WHAT CHANGED" on a topic's or an agenda's page: the control exists only when a previous stored version does, opens the
 * current words against it through the one Work prose renderer, and never takes the keyboard off itself.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { askWorld, full, type AskWorld } from '../../../support/app/ask-world.ts';
import { click, mountShell, tableOf } from '../../../support/app/agenda-mount.tsx';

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
    expect(control(await open(once))).toBeNull();
    await mounted?.unmount();
    const task = world('task');
    expect(control(await open(task))).toBeNull();
    expect(asked(task, 'GET /v1/topics/:id')).toBe(0);
    await mounted?.unmount();
    const refused = world('agenda', {
      'GET /v1/agendas/:id': () => Object.assign(new Error('no'), { status: 500 }),
    });
    expect(control(await open(refused))).toBeNull();
  });

  it('opens a topic against its previous version, then closes, and the keyboard stays on the control', async () => {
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
    const button = control(root) as HTMLButtonElement;
    expect(button.textContent).toBe('What changed');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector<HTMLElement>('.fy-changes__body')?.hidden).toBe(true);
    expect(asked(w, 'GET /v1/topics/:id/previous')).toBe(0);

    button.focus();
    await click(root, '[data-what-changed] button');
    expect(control(root)?.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(control(root));
    const body = root.querySelector('.fy-changes__body') as HTMLElement;
    expect(body.hidden).toBe(false);
    expect(body.querySelector('[data-changes-since]')?.textContent).toContain('Dec 18');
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

    await click(root, '[data-what-changed] button');
    expect(control(root)?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(control(root));
    expect((root.querySelector('.fy-changes__body') as HTMLElement).hidden).toBe(true);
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
    await click(root, '[data-what-changed] button');
    const part = root.querySelector('[data-change="where-we-are"]') as HTMLElement;
    expect(part.querySelector('.fy-changes__label')?.textContent).toBe('Where we are');
    expect(part.querySelector('.fy-changes__same')?.textContent).toBe('2 unchanged blocks');
    expect(part.querySelector('[data-side="before"]')?.textContent).toContain('Third.');
    expect(part.querySelector('[data-side="after"]')?.textContent).toContain('Third, rewritten.');
  });

  it('says so when only the etag moved, and the machine’s words when the read fails', async () => {
    const same = world('topic', {
      'GET /v1/topics/:id': () => ({ etag: 'A1.v2', previous: STAMP, topic: topic('P') }),
      'GET /v1/topics/:id/previous': () => ({ ...STAMP, of: 'A1.v2', topic: topic('P') }),
    });
    const root = await open(same);
    await click(root, '[data-what-changed] button');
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
    await click(again, '[data-what-changed] button');
    expect(again.querySelector('.fy-changes__error')?.textContent).toBe('The daemon is busy');
    await click(again, '[data-what-changed] button');
    await click(again, '[data-what-changed] button');
    expect(again.querySelector('.fy-changes__error')).toBeNull();
    expect(again.querySelector('[data-change="premise"]')).not.toBeNull();
  });

  it('says what it could not read when the failure carries no words', async () => {
    const w = world('topic', {
      'GET /v1/topics/:id': () => ({ etag: 'A1.v2', previous: STAMP, topic: topic('P') }),
      'GET /v1/topics/:id/previous': () => new Error(''),
    });
    const root = await open(w);
    await click(root, '[data-what-changed] button');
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
    await click(root, '[data-what-changed] button');
    expect(control(root)?.getAttribute('aria-expanded')).toBe('false');
  });
});
