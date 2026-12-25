import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { Instant } from '@ferretry/std';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/** A tiny job ends on ONE item, over the real Board half and the real agenda stand-in: the ferret's own, or the Board's in its words. */
const NOVA = ferretId('f1');
const TOPIC = { ferret: 'f1', id: 'A7' };

const world = async (kind = 'make', size = 'tiny') => {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: NOVA, name: 'nova', folder: '/work/f1', state: 'working' });
  const time = { now: () => '2026-11-06T09:00:00.000Z' as Instant };
  const talk = fakeConversation({ now: () => time.now() });
  /** What the real Asks reads back of an agenda item; the stand-in keeps none. */
  const agendas = new Map<string, unknown>();
  const base = await boot({
    store: new StubAsksV2Store(),
    through: view =>
      new Proxy(withAgendas(view), {
        get: (target, name) =>
          name === 'readAgenda' ? async (id: string) => agendas.get(id) : (Reflect.get(target, name) as unknown),
      }),
    uses: { conversation: talk },
    realFerrets: { plugins: [] as never, fakes: { ferrets } },
  });
  time.now = () => base.host.clock.now();
  const made = await makeTask(base.host, { title: 'Fix the typing mistake' });
  await base.store.write(made.id as never, async current => {
    const task = current as { readonly history: readonly { readonly seq: number }[] };
    const event = { seq: (task.history.at(-1)?.seq ?? 0) + 1, at: base.host.clock.now(), actor: { kind: 'daemon' } };
    const record = triage({ kind: kind as never, size: size as never, quick: true });
    const triaged = { ...event, type: 'triaged', kind, size, risk: 'low', route: 'spec', made: [], lane: 'doing' };
    return {
      task: {
        ...task,
        laneId: 'doing',
        work: { kind, stage: 'work', topic: TOPIC, triage: record },
        history: [...task.history, triaged],
      } as never,
      result: undefined,
    };
  });
  const says = (text: string) =>
    talk.setEvents(NOVA, [
      { kind: 'message', role: 'user', text: 'Fix the word.', timestamp: base.host.clock.now() } as never,
      { kind: 'message', role: 'assistant', text, timestamp: base.host.clock.now() } as never,
    ]);
  const stage = async (to: string, reason = 'the word is right now') => {
    const answer = await base.host.request('POST', `/v1/board/tasks/${made.id}/stage`, {
      body: { stage: to, reason },
      headers: as('ferret:f1'),
    });
    if (answer.status !== 200) throw new Error(answer.body);
  };
  const turnEnds = async () => {
    await base.observe('turn.ended', {
      ferret: NOVA,
      turn: 't1',
      outcome: 'completed',
      endedAt: new Date().toISOString(),
    });
    await base.host.settle();
  };
  const sweep = async () => await base.jobs.get('board-sweep')?.run(new AbortController().signal);
  /** The ferret is idle and has been quiet for the half minute the Board keeps after a turn end: the clock may now tell. */
  const quiet = async () => {
    ferrets.setState(NOVA, 'idle');
    await base.host.clock.advance(31_000);
    await sweep();
  };
  const items = () => base.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.result:'));
  /** The ferret's own item about its task, with one press. */
  const raisesItself = async () => {
    const id = await base.asks.view('f1').raise(
      {
        kind: 'choice',
        title: 'The word is right now',
        why: 'You asked for it.',
        about: { kind: 'ferret', ref: 'f1' },
        raisedBy: 'agent',
        options: [{ label: 'Got it' }, { label: 'Not yet' }],
        from: 'f1',
      } as never,
      { requestId: 'own-1' },
    );
    agendas.set(id, { agenda: { links: { tasks: [made.id] }, rounds: [{ action: { type: 'got-it' } }] } });
  };
  const read = async () => (await talk.sends(NOVA)).sends.map(sent => sent.message);
  return { ...base, id: made.id, ferrets, says, stage, turnEnds, sweep, quiet, items, read, raisesItself };
};

describe('a tiny job', () => {
  test('its ferret told the owner nothing: one plain item in its words, and never a second', async () => {
    const w = await world();
    w.says('The word is right now. I read the page again.');
    await w.stage('built');
    await w.sweep();
    expect(w.items()).toHaveLength(0);
    await w.turnEnds();
    expect(w.items()).toHaveLength(0);
    await w.quiet();
    expect(w.items()).toHaveLength(1);
    const [item] = w.items();
    expect(item?.title).toBe('Done: Fix the typing mistake');
    expect(item?.why).toBe('Finished without a loop.');
    expect(item?.context).toBe('nova says: The word is right now. I read the page again.');
    expect(JSON.stringify(item)).not.toMatch(/nobody|reviewed|looked/iu);

    await w.stage('done');
    await w.turnEnds();
    await w.sweep();
    expect(w.items()).toHaveLength(1);
    await w.host.stop();
  });

  test('its ferret stopped with the last word unsaid: the clock tells the owner', async () => {
    const w = await world('act');
    await w.stage('done', 'the old list is thrown away');
    w.ferrets.setState(NOVA, 'stopped');
    await w.sweep();
    expect(w.items()[0]?.context).toBe('nova says: the old list is thrown away');
    await w.host.stop();
  });

  test('its ferret raised the item itself: nothing more', async () => {
    const w = await world();
    await w.raisesItself();
    await w.stage('built');
    await w.turnEnds();
    await w.sweep();
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('what the owner writes on it reaches the ferret; a Got it only puts it away', async () => {
    const w = await world();
    await w.stage('built');
    await w.turnEnds();
    await w.quiet();
    const [item] = w.items();
    if (item === undefined) throw new Error('there is no item');
    const before = (await w.read()).length;
    await w.ownerAnswer(item.id, undefined, 'the other word is wrong too');
    const answer = w.asks.answers.filter(each => each.ask === item.id).at(-1);
    w.host.emit(AskAnsweredV2, { ask: item.id as never, answerId: answer?.answerId as never, raiser: 'board' });
    await w.host.settle();
    const told = (await w.read()).slice(before);
    expect(told.some(text => text.includes('which you finished: the other word is wrong too'))).toBe(true);
    await w.host.stop();
  });

  test('a bigger job is told by its ferret, as before', async () => {
    const w = await world('make', 'medium');
    await w.stage('built');
    await w.turnEnds();
    w.ferrets.setState(NOVA, 'stopped');
    await w.sweep();
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });
});
