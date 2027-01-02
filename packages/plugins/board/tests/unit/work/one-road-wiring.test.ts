import { describe, it } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import type { RoadWord } from '../../../daemon/lib/work/one-road.ts';
import { roadWiring } from '../../../daemon/one-road-wiring.ts';

/** The road over the ports of the Board: who hears (one ferret, by the rule), who can hear, and since when a ferret can have read what it was sent. */
const NOVA = ferretId('f-nova');
const LUMEN = ferretId('f-lumen');
const SINCE = '2026-12-24T10:00:00.000Z';
const MINUTE = 60_000;

const world = (
  nova: object | undefined,
  over: { readonly complete?: boolean; readonly deaf?: readonly string[] } = {},
) => {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: LUMEN, name: 'lumen', state: 'idle', stateAt: SINCE as never });
  if (nova !== undefined) ferrets.add({ id: NOVA, name: 'nova', stateAt: SINCE as never, ...nova });
  const state = { now: Date.parse(SINCE) + MINUTE };
  const sent: string[] = [];
  const texts: string[] = [];
  const story: { text: string; at: number; key: string }[] = [];
  const warned: string[] = [];
  const road = roadWiring({
    ferrets: new Proxy(ferrets, {
      get: (target, name) => {
        if (name === 'rosterComplete') return async () => over.complete ?? true;
        const member = Reflect.get(target, name) as unknown;
        return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
      },
    }),
    helpers: { leadOf: async (ferret: string) => (ferret === 'f-mote' ? NOVA : undefined) } as never,
    story: {
      at: async (_task, text) => story.find(each => each.text === text)?.at,
      has: async (_task, { begins, ends }) => story.some(({ text }) => text.startsWith(begins) && text.endsWith(ends)),
    },
    note: async (_task, text, key) => void story.push({ text, at: state.now, key }),
    send: async (ferret, text, key, about) => {
      sent.push(`${ferret} ${key} ${String(about.start)}`);
      texts.push(text);
      return undefined;
    },
    deaf: async ferret => (over.deaf?.includes(ferret) === true ? ferret : undefined),
    nowMs: () => state.now,
    warn: message => void warned.push(message),
  });
  const word = (ferret: string = NOVA): RoadWord => ({
    ...{ task: 'F1' as TaskId, key: 'result:F1:1', since: SINCE, ferret, what: 'nobody told', line: 'tell it' },
    leadLine: async name => `tell it for ${name}`,
    settled: async () => false,
    leave: async () => undefined,
  });
  const look = async (ferret?: string) => (await road.look([word(ferret)])).get('result:F1:1');
  return { ferrets, state, sent, texts, story, warned, look, road, word };
};

describe('the one road over the board', () => {
  it('should send to a ferret that runs, with leave to start it, and say in the story whom', async () => {
    const w = world({ state: 'idle' });
    should(await w.road.begun(w.word())).be.false();
    should(await w.look()).equal('waiting');
    should(w.sent).eql(['f-nova road.result:F1:1 true']);
    should(w.story.map(each => each.text)).eql(['told nova: nobody told']);
    should(w.story[0]?.key).match(/^board\.road\.result:F1:1\.f-nova\.[0-9a-f]{24}$/u);
    should(await w.road.begun(w.word())).be.true();
  });

  it('should send a helper’s to its lead, in the words for another', async () => {
    const w = world({ state: 'idle' });
    await w.look('f-mote');
    should([w.sent, w.texts]).eql([['f-nova road.result:F1:1 true'], ['tell it for f-mote']]);
  });

  it('should leave it on the task when its ferret is gone, or the Board may not start it, and tell nobody above it in its place', async () => {
    const gone = world(undefined);
    should(await gone.look()).equal('left');
    should(gone.sent).eql([]);
    const stopped = { state: 'stopped', cause: { kind: 'completed' } };
    const refused = world(stopped, { deaf: [NOVA] });
    should(await refused.look()).equal('left');
    should(refused.sent).eql([]);
    const may = world(stopped);
    await may.look();
    should(may.sent).eql(['f-nova road.result:F1:1 true']);
    // For a mere line it is not started, and it stands on the task: no other ferret hears it instead.
    const line = world(stopped);
    await line.road.look([{ ...line.word(), startsNobody: true }]);
    should(line.sent).eql([]);
  });

  it('should ask nobody, and tell nobody, while not all ferrets are read', async () => {
    for (const w of [
      world(undefined, { complete: false }),
      world({ state: 'stopped', cause: { kind: 'completed' } }, { complete: false, deaf: [NOVA] }),
    ]) {
      should(await w.look()).equal('waiting');
      should([w.sent, w.warned.length]).eql([[], 1]);
    }
  });

  it('should count the ten minutes from the end of the turn it was in, and at once for one at rest or gone meanwhile', async () => {
    const long = world({ state: 'working' });
    await long.look();
    long.state.now += 15 * MINUTE;
    await long.look();
    should(long.sent).have.length(1);
    // That turn ends now.
    long.ferrets.add({
      id: NOVA,
      name: 'nova',
      state: 'idle',
      stateAt: new Date(long.state.now).toISOString() as never,
    });
    await long.look();
    long.state.now += 9 * MINUTE;
    await long.look();
    should(long.sent).have.length(1);
    long.state.now += MINUTE;
    should(await long.look()).equal('left');
    should(long.sent).have.length(1);
    // A clock that was put back keeps nobody waiting for as long as that.
    const back = world({ state: 'idle', stateAt: '2027-01-01T00:00:00.000Z' });
    await back.look();
    back.state.now += 10 * MINUTE;
    should(await back.look()).equal('left');
    should(back.sent).have.length(1);
    const rest = world({ state: 'idle' });
    await rest.look();
    rest.state.now += 10 * MINUTE;
    should(await rest.look()).equal('left');
    should(rest.sent).have.length(1);
  });
});
