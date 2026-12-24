/**
 * `fy purge` (CORE-20): a dry run until `--yes`, through the shell's REAL verb table over a fake daemon that answers the
 * kernel's two retention routes. The dry run sends nothing but a GET; `--yes` is the only thing that posts.
 */
import { describe, it } from 'bun:test';
import { state } from '@ferretry/kernel/host';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import { createPluginHost } from '../../src/adapters/plugin-host.ts';
import type { DaemonReply, SendOptions } from '../../src/lib/client.ts';
import type { DaemonRequest } from '../../src/lib/request.ts';
import { ageText } from '../../src/lib/commands/purge.ts';
import { runFy } from '../../src/lib/run.ts';
import { fakeWorld, RecordingTransport } from './fakes.ts';

class RoutedTransport extends RecordingTransport {
  constructor(private readonly answers: Record<string, DaemonReply>) {
    super();
  }
  override async send(request: DaemonRequest, options?: SendOptions): Promise<DaemonReply> {
    this.sent.push(request);
    this.options.push(options);
    return (
      this.answers[`${request.method} ${request.path.split('?')[0] as string}`] ?? {
        status: 404,
        body: { error: 'nothing here' },
      }
    );
  }
}

const world = (answers: Record<string, DaemonReply>) => {
  const transport = new RoutedTransport(answers);
  const host = createPluginHost({
    home: '/fake-home',
    fs: state.createMemoryHostFs(),
    cwd: () => '/fake-cwd',
    readFile: async path => {
      throw new Error(`no such file ${path}`);
    },
    readStdin: async () => '',
    readBytes: async () => new Uint8Array(),
    readStdinBytes: async () => new Uint8Array(),
    pathExists: async () => false,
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
    host,
  });
  return { ...made, transport };
};

const DUE: DaemonReply = {
  status: 200,
  body: {
    kinds: [
      {
        kind: 'ferret',
        items: [
          { id: 'mxg4k0aa-11', due: '2026-10-01T00:00:00.000Z' },
          { id: 'mxg4k0ab-22', due: '2026-10-02T00:00:00.000Z' },
        ],
        more: false,
      },
    ],
  },
};
const PURGED: DaemonReply = {
  status: 200,
  body: {
    kinds: [
      {
        kind: 'ferret',
        deleted: 1,
        gone: 0,
        skipped: [{ id: 'mxg4k0ab-22', why: 'in_use', sentence: 'mxg4k0ab-22 has a send that is not finished' }],
        more: false,
      },
    ],
  },
};

describe('fy purge', () => {
  it('should list what would be deleted, send only a GET, and say nothing was deleted', async () => {
    const { world: w, io, transport } = world({ 'GET /v1/retention/due': DUE });
    should(await runFy(['purge'], w)).equal(0);
    should(io.stdout()).containEql('Would delete 2 archived ferret items.');
    should(io.stdout()).containEql('mxg4k0aa-11  from 2026-10-01');
    should(io.stdout()).containEql('Dry run: nothing was deleted.');
    should(transport.sent.map(request => request.method)).deepEqual(['GET']);
  });

  it('should pass --kind and --older-than to the dry run', async () => {
    const { world: w, transport } = world({ 'GET /v1/retention/due': DUE });
    await runFy(['purge', '--kind', 'ferret', '--older-than', '30d'], w);
    const request = transport.sent.at(-1) as DaemonRequest;
    should(request.path).containEql('kind=ferret');
    should(request.path).containEql('olderThan=30d');
  });

  it('should delete only with --yes, and report what it left alone with the plugin’s own sentence', async () => {
    const { world: w, io, transport } = world({ 'POST /v1/retention/purge': PURGED });
    should(await runFy(['purge', '--yes', '--kind', 'ferret'], w)).equal(0);
    should(io.stdout()).containEql('Deleted 1 ferret item; left 1 item alone.');
    should(io.stdout()).containEql('mxg4k0ab-22: mxg4k0ab-22 has a send that is not finished');
    const posted = transport.sent.find(request => request.method === 'POST') as DaemonRequest;
    should(posted.body).deepEqual({ kind: 'ferret' });
  });

  it('should say so when nothing is due', async () => {
    const { world: w, io } = world({
      'GET /v1/retention/due': { status: 200, body: { kinds: [{ kind: 'ferret', items: [], more: false }] } },
    });
    should(await runFy(['purge'], w)).equal(0);
    should(io.stdout()).containEql('Nothing is archived and old enough to delete.');
  });

  it('should list the first ten and say how many more, and that more lie beyond the list', async () => {
    const items = Array.from({ length: 13 }, (_, at) => ({
      id: `mxg4k0${String(at).padStart(2, '0')}-11`,
      due: '2026-10-01T00:00:00.000Z',
    }));
    const { world: w, io } = world({
      'GET /v1/retention/due': { status: 200, body: { kinds: [{ kind: 'ferret', items, more: true }] } },
    });
    should(await runFy(['purge'], w)).equal(0);
    should(io.stdout()).containEql('Would delete 13+ archived ferret items.');
    should(io.stdout()).containEql('… 3 more (and more beyond the list)');
    should(io.stdout()).not.containEql('mxg4k010-11');
  });
});

describe('fy purge says how old each item is', () => {
  it('should read an age as a person says it', () => {
    const now = Date.parse('2026-10-11T12:00:00.000Z');
    should(ageText('2026-10-11T00:00:00.000Z', now)).equal('today');
    should(ageText('2026-10-10T00:00:00.000Z', now)).equal('1 day ago');
    should(ageText('2026-10-01T00:00:00.000Z', now)).equal('10 days ago');
    should(ageText('not a time', now)).equal('today');
  });

  it('should print count, each id and how long ago it was due in the dry run', async () => {
    const { world: w, io } = world({ 'GET /v1/retention/due': DUE });
    should(await runFy(['purge'], w)).equal(0);
    should(io.stdout()).containEql('Would delete 2 archived ferret items');
    should(io.stdout()).match(/mxg4k0aa-11 {2}from 2026-10-01 \(\d+ days ago\)/);
    should(io.stdout()).match(/mxg4k0ab-22 {2}from 2026-10-02 \(\d+ days ago\)/);
  });
});
