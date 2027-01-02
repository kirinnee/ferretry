/**
 * `fy agenda <item verb>` through the shell's REAL verb table and the REAL agenda half, over a fake daemon: the
 * sweep found `agenda add`, `done`, `dismiss`, `snooze`, `show`, `ls` and `history` printing the grouped agenda and
 * exiting 0 with nothing raised or closed, because the shell ran the longest known verb (`agenda`) with the rest as
 * arguments. An unknown sub-verb is a usage error that names the verb's real sub-verbs (exit 2), for every verb.
 */
import { describe, it } from 'bun:test';
import { TRACK_ASK_COMMAND } from '@ferretry/plugin-board/contract';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import type { DaemonReply, SendOptions } from '../../src/lib/client.ts';
import type { DaemonRequest } from '../../src/lib/request.ts';
import { runFy } from '../../src/lib/run.ts';
import { fakeWorld, RecordingTransport } from './fakes.ts';

/** A daemon answering by method and path; every board it serves is empty, as the board of a ferret with nothing open. */
class RoutedTransport extends RecordingTransport {
  constructor(private readonly answers: Record<string, DaemonReply>) {
    super();
  }
  override async send(request: DaemonRequest, options?: SendOptions): Promise<DaemonReply> {
    this.sent.push(request);
    this.options.push(options);
    return this.answers[`${request.method} ${request.path}`] ?? { status: 404, body: { error: 'nothing here' } };
  }
}

const EMPTY = {
  v: 1,
  sessionId: 'f1',
  items: [],
  resolved: [],
  count: 0,
  parseErrors: 0,
  updatedAt: '2026-11-13T00:00:00.000Z',
};

const world = (environment: Record<string, string> = { FY_SESSION_ID: 'f1' }) => {
  const transport = new RoutedTransport({
    'GET /v1/ferrets/f1/agenda': { status: 200, body: EMPTY },
    'POST /v1/ferrets/f1/agenda': { status: 200, body: EMPTY },
    'GET /v1/agenda/open': { status: 200, body: { sessions: [] } },
  });
  const made = fakeWorld({
    registry,
    inventory: {
      protocol: 'x' as never,
      plugins: [
        { id: 'kernel', on: true, contract: registry.kernel.contract },
        ...registry.plugins.map(plugin => ({ id: plugin.id, on: true, contract: plugin.contract })),
      ],
    },
    transport,
    environment,
  });
  const posted = () =>
    transport.sent
      .filter(request => request.method === 'POST' && request.path === '/v1/ferrets/f1/agenda')
      .map(request => request.body as Record<string, unknown>);
  return { ...made, transport, posted };
};

describe('fy agenda item verbs', () => {
  it('a command another plugin tells a ferret to run (the board off-board hint) is read by the real agenda add, as the whole item it carries', async () => {
    const [first, ...rest] = TRACK_ASK_COMMAND.split('\n');
    should(first).equal("fy agenda add --file - <<'E'");
    should(rest.at(-1)).equal('E');
    const item = rest.slice(0, -1).join('\n');
    // Pasted unread it is refused by its first gap: the owner never reads a hole.
    const unread = world();
    unread.world.host.readText = async () => item;
    should(await runFy(['agenda', 'add', '--file', '-'], unread.world)).equal(1);
    should(unread.io.stderr()).containEql('write overview, now, why first: "FILL IN:" still stands there');
    should(unread.transport.sent.filter(request => request.method === 'POST')).deepEqual([]);
    const { world: w, io, transport } = world();
    w.host.readText = async () => item.replaceAll('FILL IN: ', '');
    await runFy(['agenda', 'add', '--file', '-'], w);
    // Nothing of it is refused on the way: it is sent as an item (what this stand-in answers does not count).
    should(io.stderr()).not.match(/unknown option|does not parse|is not|missing/u);
    should(transport.sent.map(request => `${request.method} ${request.path}`)).containEql('POST /v1/agendas');
  });

  it('agenda add with the flags it had before writes nothing and answers with the whole new command', async () => {
    const { world: w, io, transport } = world();
    const code = await runFy(
      [
        'agenda',
        'add',
        'Which colour?',
        '--title',
        'Pick a colour',
        '--premise',
        'The badge is plain',
        '-c',
        'It ships Friday',
      ],
      w,
    );
    should(code).equal(2);
    should(io.stderr()).containEql('title: "Pick a colour"');
    should(io.stderr()).containEql('now: "The badge is plain. It ships Friday.\\n\\nWhich colour?"');
    should(transport.sent.filter(request => request.method === 'POST')).deepEqual([]);
  });

  it('agenda done closes the item, and answers with the flags v4 had', async () => {
    const { world: w, io, posted } = world();
    should(await runFy(['agenda', 'done', 'A3', '--note', 'shipped'], w)).equal(0);
    should(posted()[0]).containEql({ action: 'resolve', id: 'A3', note: 'shipped' });
    should(io.stderr()).equal('');
    const other = world();
    should(await runFy(['agenda', 'done', '^A4', '--choice', 'Blue'], other.world)).equal(0);
    should(other.posted()[0]).containEql({ action: 'resolve', id: 'A4' });
    should((other.posted()[0] as { response: unknown }).response).containEql({
      kind: 'multiple-choice',
      choice: 'Blue',
    });
  });

  it('agenda dismiss, snooze and unsnooze each reach their route', async () => {
    const run = async (words: string[]) => {
      const w = world();
      const code = await runFy(words, w.world);
      should(w.io.stderr()).equal('');
      should(code).equal(0);
      return w;
    };
    should((await run(['agenda', 'dismiss', 'A3', '--note', 'no longer needed'])).posted()[0]).containEql({
      action: 'dismiss',
      id: 'A3',
    });
    should((await run(['agenda', 'snooze', 'A3', '--for', '4h'])).posted()[0]).containEql({
      action: 'snooze',
      id: 'A3',
    });
    should((await run(['agenda', 'unsnooze', 'A3'])).posted()[0]).containEql({ action: 'unsnooze', id: 'A3' });
    // The v4 verbs that 5.0 removed are no sub-verb at all: the shell refuses them (exit 2) and sends nothing.
    for (const gone of ['edit', 'rest', 'log', 'split', 'step', 'needs-info', 'discuss', 'surface', 'send-now']) {
      const refused = world();
      should(await runFy(['agenda', gone, 'A3'], refused.world)).equal(2);
      should(refused.io.stderr()).containEql(`"${gone}" is not a sub-verb of agenda`);
      should(refused.transport.sent).deepEqual([]);
    }
  });

  it('agenda ls and history read this ferret’s board, not the owner’s roll-up', async () => {
    // The list asks for the rows of the Agenda beside it; this stand-in has none, and the command says so and ends well.
    for (const [verb, beside] of [
      ['ls', ['GET /v1/ferrets/f1/agenda?list=open']],
      ['history', []],
    ] as const) {
      const { world: w, transport, io } = world();
      should(await runFy(['agenda', verb], w)).equal(0);
      should(io.stderr()).equal('');
      should(transport.sent.map(request => `${request.method} ${request.path}`)).deepEqual([
        'GET /v1/ferrets/f1/agenda',
        ...beside,
      ]);
    }
  });

  it('refuses an item verb with no id by saying how it is written, exit 1 as v4 did, before any daemon call', async () => {
    const { world: w, io, transport } = world();
    should(await runFy(['agenda', 'done'], w)).equal(1);
    should(io.stderr()).containEql('usage: fy agenda done <id>');
    should(transport.sent).deepEqual([]);
  });

  it('acts on the board --session names when this is not a ferret’s pane', async () => {
    const { world: w, posted } = world({});
    should(await runFy(['agenda', 'dismiss', 'A3', '--session', 'f1'], w)).equal(0);
    should(posted()[0]).containEql({ action: 'dismiss', id: 'A3' });
    const none = world({});
    should(await runFy(['agenda', 'dismiss', 'A3'], none.world)).equal(1);
    should(none.io.stderr()).containEql('no session id');
  });
});

describe('an unknown sub-verb under a known verb', () => {
  it('V-0030 is a usage error that names the real sub-verbs, never the parent run with the word as an argument', async () => {
    const { world: w, io, transport } = world();
    should(await runFy(['agenda', 'frobnicate', 'A3'], w)).equal(2);
    should(io.stderr()).containEql('"frobnicate" is not a sub-verb of agenda');
    for (const real of ['agenda add', 'agenda done', 'agenda open', 'agenda clear'])
      should(io.stderr()).containEql(`fy ${real}`);
    should(io.stdout()).equal('');
    should(transport.sent).deepEqual([]);
  });

  it('V-0086 holds for board import (removed by design: the converter’s job), which fell through to the board the same way, and board lanes (retired with lane sets, E18)', async () => {
    const imported = world();
    should(await runFy(['board', 'import'], imported.world)).equal(2);
    should(imported.io.stderr()).containEql('"import" is not a sub-verb of board');
    should(imported.io.stderr()).containEql('fy board status');
    const lanes = world();
    should(await runFy(['board', 'lanes'], lanes.world)).equal(2);
    should(lanes.io.stderr()).containEql('"lanes" is not a sub-verb of board');
    should(lanes.io.stderr()).containEql('fy board status');
  });

  it('still runs a parent bare, with only options, and the parents that take their own first word', async () => {
    const { world: w, io } = world({});
    const bare = await runFy(['agenda'], w);
    should(io.stderr()).equal('');
    should(bare).equal(0);
    const flagged = world({});
    const json = await runFy(['agenda', '--json'], flagged.world);
    should(flagged.io.stderr()).equal('');
    should(json).equal(0);
  });
});
