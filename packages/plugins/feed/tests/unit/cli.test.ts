import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { PluginClient, TerminalIo } from '@ferretry/kernel/manifest';
import cli from '../../cli/index.ts';
import type { FeedView } from '../../contract/index.ts';
import manifest from '../../manifest.ts';

const view = (outcome: 'updated' | 'refused'): FeedView => ({
  status: {
    state: 'fresh',
    sequence: 7,
    issuedAt: instantFromEpochMs(Date.parse('2026-12-11T09:00:00.000Z')),
    expires: instantFromEpochMs(Date.parse('2026-12-18T09:00:00.000Z')),
    modelCount: 2,
    last: {
      at: instantFromEpochMs(Date.parse('2026-12-11T12:00:00.000Z')),
      outcome,
      sentence: `model feed ${outcome}`,
    },
    sentence: 'model feed from 3 h ago, 2 model ids',
  },
  models: { openai: ['gpt-6.2-sol', 'gpt-6.1-sol'] },
});

function run(answer: FeedView) {
  const calls: string[] = [];
  const out: string[] = [];
  const client: PluginClient = {
    call: async route => {
      calls.push(route);
      return answer as never;
    },
    subscribe: () => () => {},
  };
  const io: TerminalIo = { out: text => void out.push(text), err: () => {}, isTty: false };
  const half = cli.build?.({ manifest, client, io });
  return { calls, out, verbs: half?.verbs };
}

test('fy feed status reads the daemon and prints the sentence, the sequence and the providers', async () => {
  const world = run(view('updated'));
  expect(await world.verbs?.['feed status']({ args: [], options: {} })).toBe(0);
  expect(world.calls).toEqual(['GET /v1/feed']);
  const text = world.out.join('');
  expect(text).toContain('model feed from 3 h ago, 2 model ids');
  expect(text).toContain('sequence  7');
  expect(text).toContain('openai (2)');
  expect(text).toContain('last read 2026-12-11T12:00:00.000Z: model feed updated');
});

test('fy feed status --json prints the view as JSON', async () => {
  const world = run(view('updated'));
  await world.verbs?.['feed status']({ args: [], options: { json: true } });
  expect(JSON.parse(world.out.join(''))).toEqual(view('updated'));
});

test('fy feed refresh asks for a read and exits 0 when it took or kept the feed, 1 when the read was refused', async () => {
  const good = run(view('updated'));
  expect(await good.verbs?.['feed refresh']({ args: [], options: {} })).toBe(0);
  expect(good.calls).toEqual(['POST /v1/feed/refresh']);
  const bad = run(view('refused'));
  expect(await bad.verbs?.['feed refresh']({ args: [], options: { json: true } })).toBe(1);
});
