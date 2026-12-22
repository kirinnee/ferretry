import { describe, expect, test } from 'bun:test';
import { definePlugin, route } from '@ferretry/kernel/manifest';
import { runFy } from '../../src/lib/run.ts';
import { fakeWorld, inventoryOf, registryOf, skeletonEntry } from './fakes.ts';

const descriptor = {
  minimum: 'authenticated',
  caller: 'any',
  audit: { skip: 'test' },
  guard: { none: 'test' },
} as const;
const manifest = definePlugin({
  id: 'plugin-host',
  title: 'Plugins',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command'],
  actions: {
    routes: [route('GET /v1/plugins/commands', descriptor), route('POST /v1/plugins/added/:id/command', descriptor)],
  },
});
const listing = {
  plugins: [
    {
      id: 'standup',
      commands: [
        {
          verb: 'x-standup today',
          summary: 'Read today',
          args: [],
          options: [
            { flag: '--json', help: 'JSON' },
            { flag: '--scope <name>', help: 'Scope', required: true },
          ],
        },
      ],
    },
  ],
};
function fixture() {
  const f = fakeWorld({
    registry: registryOf(skeletonEntry(manifest, 'h-plugin-host')),
    inventory: inventoryOf({ id: 'plugin-host', contract: 'h-plugin-host' }),
  });
  f.transport.replies.push({ status: 200, body: listing });
  return f;
}

describe('fy x-<plugin> daemon command bridge', () => {
  test('discovers declarations and passes parsed args/options through the guarded client', async () => {
    const f = fixture();
    f.transport.replies.push({ status: 200, body: { code: 7, out: 'today\n', err: 'note\n' } });
    expect(await runFy(['--as-owner', 'x-standup', 'today', '--scope', 'work', '--json'], f.world)).toBe(7);
    expect(f.io.stdout()).toBe('today\n');
    expect(f.io.stderr()).toBe('note\n');
    expect(f.connects).toEqual([{ asOwner: true }]);
    expect(f.transport.sent[1]).toMatchObject({
      body: { name: 'x-standup today', args: [], options: { scope: 'work', json: true } },
    });
  });

  test('sends one fresh x-fy-request-id with the command, because the daemon refuses an act without it', async () => {
    const ids: (string | undefined)[] = [];
    for (let run = 0; run < 2; run += 1) {
      const f = fixture();
      f.transport.replies.push({ status: 200, body: { code: 0, out: '', err: '' } });
      expect(await runFy(['x-standup', 'today', '--scope', 'work'], f.world)).toBe(0);
      ids.push(f.transport.sent[1]?.headers?.['x-fy-request-id']);
    }
    for (const id of ids) expect(id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(ids[0]).not.toBe(ids[1]);
  });

  test('answers help without invoking a command and refuses unknown words/options or a missing required option', async () => {
    const help = fixture();
    expect(await runFy(['x-standup', 'today', '--help'], help.world)).toBe(0);
    expect(help.io.stdout()).toContain('Read today');
    expect(help.transport.sent).toHaveLength(1);
    for (const args of [
      ['x-standup', 'missing'],
      ['x-standup', 'today'],
      ['x-standup', 'today', '--scope', 'work', '--bogus'],
    ]) {
      const f = fixture();
      expect(await runFy(args, f.world)).toBe(2);
      expect(f.transport.sent).toHaveLength(1);
    }
  });

  test('a command removed after discovery is refused by the daemon, never run from a cached half', async () => {
    const f = fixture();
    f.transport.replies.push({ status: 404, body: { error: 'there is no running added command' } });
    expect(await runFy(['x-standup', 'today', '--scope', 'work'], f.world)).not.toBe(0);
    expect(f.io.stderr()).toContain('no running added command');
  });
});
