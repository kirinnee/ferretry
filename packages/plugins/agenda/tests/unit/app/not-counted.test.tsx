/**
 * AN ANSWER THAT LOST TO ANOTHER DEVICE'S is said wherever the person is, once, until they close it: the notice at the frame root. Every name is invented.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { NotCountedNotices } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { MemoryAgendaOutboxBackend } from '../../../app/features/outbox/agenda-outbox.ts';
import { AgendaAnswers } from '../../../app/lib/ask-answers.ts';
import { AGENDA_QUERY } from '../../../app/lib/ask-find.ts';
import { AskStore } from '../../../app/lib/ask-store.ts';
import { daemonId } from '../../../app/lib/machine.ts';
import { askWorld, page, row } from '../../support/app/ask-world.ts';

ensureDom();
const D = daemonId('daemon-a');
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const OPTIONS = [
  { id: 'red', label: 'Red' },
  { id: 'blue', label: 'Blue' },
];
/** The round as the machine holds it once another device answered `choice`. */
const answeredBy = (by: string, answer: { readonly type: string; readonly choice?: string }) => ({
  id: 'A1',
  etag: 'A1.v2',
  state: 'answered',
  action: { type: 'choice', options: OPTIONS },
  agenda: {
    premise: 'Which colour?',
    rounds: [{ action: { type: 'choice', options: OPTIONS }, reply: { at: '2026-12-28T10:00:00.000Z', by, answer } }],
  },
});

const setup = async () => {
  const world = askWorld({ '': page([row(1, { title: 'Roof slate' })]) });
  const store = new AskStore();
  const client = world.client();
  await store.read(D, client, AGENDA_QUERY);
  const answers = new AgendaAnswers(
    store,
    () => client,
    () => undefined,
    {
      backend: new MemoryAgendaOutboxBackend(),
      locks: null,
      setTimer: () => 0,
      clearTimer: () => undefined,
    },
  );
  world.daemon.answer = { status: 409, code: 'closed', message: 'closed' };
  return { world, answers };
};
const lines = (): string[] =>
  [...(view?.container.querySelectorAll('[data-not-counted-line]') ?? [])].map(line => line.textContent ?? '');
const press = async (t: Awaited<ReturnType<typeof setup>>, choice: string): Promise<void> => {
  const posted = await t.answers.reply(
    D,
    row(1, { title: 'Roof slate' }),
    { etag: 'A1.v1' },
    { type: 'choice', choice },
  );
  await posted.outcome.catch(() => undefined);
};

describe('an answer that did not count', () => {
  test('is told where the person is, with who answered and what, until they close it, and the Inbox line goes with it', async () => {
    view = await mount(<NotCountedNotices />);
    const t = await setup();
    t.world.daemon.agendas.A1 = answeredBy('device:pixel', { type: 'choice', choice: 'red' });
    await interact(() => press(t, 'blue'));
    expect(lines()).toEqual(['Your answer to “Roof slate” did not count: already answered on another device: Red.']);
    await interact(() =>
      must(view, 'mounted').container.querySelector<HTMLButtonElement>('[data-not-counted-line] button')?.click(),
    );
    expect(lines()).toEqual([]);
  });

  test('is not told to a person whose answer is the one that was kept: both pressed the same', async () => {
    view = await mount(<NotCountedNotices />);
    const t = await setup();
    t.world.daemon.agendas.A1 = answeredBy('device:pixel', { type: 'choice', choice: 'red' });
    await interact(() => press(t, 'red'));
    expect(lines()).toEqual([]);
  });

  test('says the machine and a ferret by name, and never what was answered for words that are not a choice', async () => {
    view = await mount(<NotCountedNotices />);
    const t = await setup();
    t.world.daemon.agendas.A1 = answeredBy('host', { type: 'choice', choice: 'blue' });
    await interact(() => press(t, 'red'));
    expect(lines()).toEqual(['Your answer to “Roof slate” did not count: already answered at the machine: Blue.']);
    t.world.daemon.agendas.A1 = answeredBy('ferret:Junie', { type: 'words' });
    await interact(() => press(t, 'red'));
    expect(lines()).toEqual(['Your answer to “Roof slate” did not count: already answered by Junie.']);
  });

  test('says that it changed when the item was rewritten', async () => {
    view = await mount(<NotCountedNotices />);
    const t = await setup();
    t.world.daemon.answer = { status: 409, code: 'ask_changed', message: 'changed' };
    await interact(() => press(t, 'blue'));
    expect(lines()).toEqual(['Your answer to “Roof slate” did not count. It changed, look again.']);
  });

  test('says the words beside it were not taken when both picked the same option and this device wrote some', async () => {
    view = await mount(<NotCountedNotices />);
    const t = await setup();
    t.world.daemon.agendas.A1 = answeredBy('device:pixel', { type: 'choice', choice: 'red' });
    const posted = await t.answers.reply(
      D,
      row(1, { title: 'Roof slate' }),
      { etag: 'A1.v1' },
      { type: 'choice', choice: 'red', text: 'Mind the frost.' },
    );
    await interact(() => posted.outcome.catch(() => undefined));
    expect(lines()).toEqual([
      'Your answer to “Roof slate” was taken, but the words you wrote beside it were not: it had already been answered the same way.',
    ]);
  });

  test('takes the old line away when the person answers again', async () => {
    view = await mount(<NotCountedNotices />);
    const t = await setup();
    t.world.daemon.agendas.A1 = answeredBy('device:pixel', { type: 'choice', choice: 'red' });
    await interact(() => press(t, 'blue'));
    expect(lines()).toHaveLength(1);
    await interact(() => t.answers.seen(D, 'A1'));
    expect(lines()).toEqual([]);
  });
});
