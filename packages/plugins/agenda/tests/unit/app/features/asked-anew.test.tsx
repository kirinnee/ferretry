/** An answer belongs to the question that was seen: one that changed on an open page takes no press before the person was told, however late the press comes. */
import { afterEach, beforeEach, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { click, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

const LINE = 'This changed while you had it open. Look again, then answer.';
let mounted: Mounted | null = null;
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  clock.restore();
});

/** The same two answers under other words. */
const roundOf = (now: string, etag: string, over: object = {}) => {
  const action = {
    type: 'choice',
    options: [
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' },
    ],
    recommended: 'yes',
    why: 'It is ready.',
  };
  return {
    id: 'A9',
    etag,
    state: 'open',
    waiting: 'owner',
    topic: 'A7',
    agenda: {
      title: 'The gate',
      topic: 'A7',
      premise: now,
      context: '',
      whereWeAre: now,
      links: { tasks: [], artifacts: [] },
      rounds: [{ action, after: 'Work starts.' }],
    },
    action,
    ...over,
  };
};

const open = async () => {
  const world = askWorld();
  let version = 1;
  const says = (now: string, over: object = {}): void => {
    world.daemon.asks.A9 = full(9, { type: 'agenda', title: 'The gate', version, ...over });
    world.daemon.agendas.A9 = roundOf(now, `etag-${version}`, over);
    version += 1;
  };
  says('Oil the gate?');
  const table = tableOf(world);
  mounted = await mountShell(<AskPage ask="A9" onBack={() => undefined} runtime={table.runtime} />);
  await spin();
  const root = mounted.container;
  return {
    root,
    wait: (ms: number) => interact(() => clock.advance(ms)),
    changes: async (now: string, over: object = {}): Promise<void> => {
      says(now, over);
      await interact(() => world.changed());
      await spin(30);
    },
    yes: () => click(root, '[data-answer="yes"]'),
    sent: () =>
      world.daemon.asked
        .filter(each => each.route === 'POST /v1/agendas/:id/answer')
        .map(each => (each.body as { etag: string }).etag),
    line: () => root.querySelector('[data-ask-anew]')?.textContent,
    hint: () => root.querySelector('[data-ask-hint]')?.textContent,
  };
};

it('sends nothing at the first press after the question changed, says so before and after it, and then counts', async () => {
  const page = await open();
  await page.wait(5_000);
  expect(page.line()).toBeUndefined();
  await page.changes('Sell the gate?');
  expect(page.line()).toBe(LINE);
  await page.wait(8_000);

  await page.yes();
  expect([page.sent(), page.line(), page.hint()]).toEqual([[], undefined, `Not sent. ${LINE}`]);
  await page.yes();
  expect([page.sent(), page.hint()]).toEqual([[], 'Too soon, not sent. Press again.']);

  await page.wait(600);
  await page.yes();
  expect(page.sent()).toEqual(['etag-2']);
});

it('holds nothing when the same question only has another version', async () => {
  const page = await open();
  await page.wait(5_000);
  await page.changes('Oil the gate?');
  expect(page.line()).toBeUndefined();
  await page.yes();
  expect(page.sent()).toEqual(['etag-2']);
});

it('takes the words the machine says a moment after the page opened as the first ones, and holds only the double tap', async () => {
  const page = await open();
  await page.wait(200);
  await page.changes('Sell the gate?');
  expect(page.line()).toBeUndefined();
  await page.yes();
  expect([page.sent(), page.hint()]).toEqual([[], 'Too soon, not sent. Press again.']);
  await page.wait(600);
  await page.yes();
  expect(page.sent()).toEqual(['etag-2']);
});

it('takes a question that comes after the answered one as a new one', async () => {
  const page = await open();
  await page.wait(5_000);
  await page.changes('Oil the gate?', { state: 'answered' });
  await page.wait(5_000);
  await page.changes('Paint it too?');
  expect(page.line()).toBeUndefined();
  await page.wait(600);
  await page.yes();
  expect(page.sent()).toEqual(['etag-3']);
});
