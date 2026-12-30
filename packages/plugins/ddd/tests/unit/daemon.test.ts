import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import { fakeBoard } from '@ferretry/plugin-board/contract/testing';
import { type ContextsAnswer, type MarkAnswer, MARKS } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { as, gateStanding } from '../support/callers.ts';
import { SHOP } from '../support/shop.ts';

const OWN = 'f-own' as FerretId;
/** How the card reads when it is not as the fake makes it: done, or dropped. */
type Reads = { readonly lane?: 'done'; readonly badges?: readonly ['dropped'] };
const world = async (text: string | undefined = SHOP, reads: Reads = {}) => {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: OWN });
  ferrets.add({ id: 'f-other' as FerretId });
  const board = fakeBoard();
  const made = await board.create('owner', {
    kind: 'feature',
    title: 'Show the delivery day',
    ask: { text: 'show the delivery day', source: 'owner' },
    summary: '',
    premise: '',
    context: '',
    terms: [],
    brief: '',
    howToTest: '',
    parent: null,
    assignee: OWN,
    dependsOn: [],
    files: [],
    docs: [],
  });
  if (!made.ok) throw new Error('setup');
  const host = await testHost({
    plugins: [daemon],
    gate: gateStanding,
    fakes: { asks: new StubAsksV2Store().view('ddd'), ferrets },
    uses: {
      board: {
        ...board,
        card: async (id: Parameters<typeof board.card>[0]) => {
          const card = await board.card(id);
          return card === undefined ? card : ({ ...card, ...reads } as typeof card);
        },
      },
    },
  });
  if (text !== undefined) host.putRoot('work', 'CONTEXTS.yaml', text);
  return { host, at: `/v1/ddd/marks/${made.value.id}`, id: made.value.id };
};
const set = { contexts: ['orders'], crossings: [{ context: 'Stock', why: 'needs the free amount' }] };

describe('ddd through the real host', () => {
  test('a ferret reads its project’s contexts and marks its task; the owner reads the mark on any device', async () => {
    const { host, at, id } = await world();
    const contexts = (await host.request('GET', '/v1/ddd/contexts', as(`ferret/${OWN}`))).json<ContextsAnswer>();
    expect([contexts.file, contexts.contexts.map(each => each.name)]).toEqual([
      'CONTEXTS.yaml',
      ['Orders', 'Stock', 'Payments'],
    ]);
    const put = await host.request('PUT', at, { ...as(`ferret/${OWN}`), body: set });
    expect([put.status, put.json<MarkAnswer>().crosses]).toEqual([200, true]);
    const seen = (await host.request('GET', at, as('device/phone'))).json<MarkAnswer>();
    expect(seen.tag).toEqual({ text: 'Orders', means: 'Stands in the bounded context Orders' });
    expect(seen.lines.at(-1)).toBe('Crosses into Stock: needs the free amount');
    expect(JSON.parse(host.state('ddd').raw(MARKS, id) ?? '{}')).toMatchObject({
      format: 1,
      contexts: [{ name: 'Orders' }],
    });
    const off = await host.request('PUT', at, { ...as(`ferret/${OWN}`), body: { contexts: [] } });
    expect(off.json<MarkAnswer>()).toEqual({ lines: [], crosses: false });
    expect(host.state('ddd').raw(MARKS, id)).toBeUndefined();
    await host.stop();
  });

  test('a task of a project with no file reads one line that says what to ask; with a file and no mark, none', async () => {
    const none = await world(undefined);
    none.host.putRoot('work', 'README.md', 'A shop without a CONTEXTS file.');
    const said = (await none.host.request('GET', none.at, as('device/phone'))).json<MarkAnswer>();
    expect(said).toEqual({
      lines: ['This project has no parts yet. Ask a ferret: Name the parts of this project in CONTEXTS.yaml.'],
      crosses: false,
    });
    await none.host.stop();
    const some = await world();
    expect((await some.host.request('GET', some.at, as('device/phone'))).json<MarkAnswer>()).toEqual({
      lines: [],
      crosses: false,
    });
    await some.host.stop();
  });

  test('that line is said only to a person, only for a task that goes on, and only where the folder is there', async () => {
    const ferret = await world(undefined);
    ferret.host.putRoot('work', 'README.md', 'A shop without a CONTEXTS file.');
    const own = await ferret.host.request('GET', ferret.at, as(`ferret/${OWN}`));
    expect(own.json<MarkAnswer>()).toEqual({ lines: [], crosses: false });
    await ferret.host.stop();
    // A task that is done, or dropped, gets no line: it helps nobody.
    for (const reads of [{ lane: 'done' }, { badges: ['dropped'] }] as const) {
      const ended = await world(undefined, reads);
      ended.host.putRoot('work', 'README.md', 'A shop without a CONTEXTS file.');
      expect((await ended.host.request('GET', ended.at, as('device/phone'))).json<MarkAnswer>().lines).toEqual([]);
      await ended.host.stop();
    }
    // The folder of the ferret is gone: nothing is known of the project.
    const gone = await world(undefined);
    expect((await gone.host.request('GET', gone.at, as('device/phone'))).json<MarkAnswer>().lines).toEqual([]);
    await gone.host.stop();
  });

  test('another ferret, the owner and a thing that is not there set nothing', async () => {
    const { host, at } = await world();
    const status = async (path: string, who: string) =>
      (await host.request('PUT', path, { ...as(who), body: set })).status;
    expect(await status(at, 'ferret/f-other')).toBe(404);
    expect(await status(at, 'device/phone')).toBe(403);
    expect(await status('/v1/ddd/marks/F99', `ferret/${OWN}`)).toBe(404);
    expect(await status('/v1/ddd/marks/twelve', `ferret/${OWN}`)).toBe(400);
    expect((await host.request('GET', '/v1/ddd/contexts')).status).toBe(403);
    expect((await host.request('GET', at)).json<MarkAnswer>().lines).toEqual([]);
    await host.stop();
  });

  test('a name the project does not have, and a project with no file, are refused in one sentence', async () => {
    const shop = await world();
    const wrong = await shop.host.request('PUT', shop.at, { ...as(`ferret/${OWN}`), body: { contexts: ['Ship'] } });
    expect([wrong.status, wrong.body]).toEqual([422, expect.stringContaining('It has: Orders, Stock, Payments.')]);
    await shop.host.stop();
    const empty = await world('contexts: 7');
    const none = await empty.host.request('PUT', empty.at, { ...as(`ferret/${OWN}`), body: set });
    expect([none.status, none.body]).toEqual([409, expect.stringContaining('no context is known here')]);
    await empty.host.stop();
  });
});
