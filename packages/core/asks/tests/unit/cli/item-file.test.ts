import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import { ticksComment } from '../../../cli/lib/topics.ts';
import manifest from '../../../manifest.ts';

const FILE = `topic: A12
title: Three jobs on the frame
type: todo
about: The frame needs three jobs.
where: The base is level.
need: Tick them as you finish.
tabs: not-needed
steps:
  - id: level
    text: Check the base
after: Then the roof is ordered.
`;

function rig(options: { readonly file?: string; readonly fail?: (route: string) => Error | undefined }) {
  const calls: { route: string; body?: unknown }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client: PluginClient = {
    call: async (route, init) => {
      calls.push({ route, body: (init as { body?: unknown } | undefined)?.body });
      const failure = options.fail?.(route);
      if (failure !== undefined) throw failure;
      return { id: 'A13', topic: 'A12', etag: 'A13.v1', changed: true } as never;
    },
    subscribe: () => () => {},
  };
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const half = cli.build?.({
    manifest,
    client,
    io,
    env: { FY_SESSION_ID: 'f1' },
    readText: async () => options.file ?? '',
    clock: { now: () => ({}) as never, nowMs: () => Date.parse('2026-12-23T09:00:00.000Z') },
  });
  if (half === undefined) throw new Error('missing CLI half');
  const verb = async (name: string, args: string[], flags: VerbInvocation['options']) =>
    await (half.verbs as unknown as Record<string, (invocation: VerbInvocation) => Promise<number>>)[name]?.({
      args,
      options: flags,
    });
  return { calls, out, err, verb };
}

describe('fy agenda add --file (one door)', () => {
  test('a file with type goes to POST /v1/agendas as {item}', async () => {
    const t = rig({ file: FILE });
    expect(await t.verb('agenda add [ask...]', [], { file: 'f.yaml' })).toBe(0);
    expect(t.calls.map(call => call.route)).toEqual(['POST /v1/agendas']);
    expect(t.calls[0]?.body).toMatchObject({ item: { type: 'todo', topic: 'A12' } });
    expect(t.out.join('')).toContain('A13');
  });

  test('a file without type is told what a file needs, and nothing is sent', async () => {
    const t = rig({ file: 'title: x\n' });
    expect(await t.verb('agenda add [ask...]', [], { file: 'f.yaml' })).toBe(1);
    expect(t.err.join('')).toContain('needs `type:`');
    expect(t.err.join('')).toContain('newTopic:');
    expect(t.err.join('')).toContain('under 45 characters');
    expect(t.calls).toEqual([]);
  });

  test('a daemon from before items answers a plain sentence, never a raw schema error', async () => {
    const old = new Error('invalid body — agenda: Invalid input; item: Unrecognized key: "item"');
    const t = rig({ file: FILE, fail: route => (route === 'POST /v1/agendas' ? old : undefined) });
    expect(await t.verb('agenda add [ask...]', [], { file: 'f.yaml' })).toBe(1);
    expect(t.err.join('')).toContain('update the daemon');
    expect(t.err.join('')).not.toContain('Unrecognized key');
  });
});

describe('fy agenda put with an item file', () => {
  test("type in the file: PUT /v1/agendas/:id {etag, item}; no type: today's put is untouched", async () => {
    const t = rig({ file: `etag: A13.v1\n${FILE}` });
    expect(await t.verb('agenda put <id>', ['A13'], { file: 'f.yaml' })).toBe(0);
    expect(t.calls.map(call => call.route)).toEqual(['PUT /v1/agendas/:id']);
    expect(t.calls[0]?.body).toMatchObject({ etag: 'A13.v1', item: { type: 'todo' } });
    const old = rig({
      file: 'etag: A3.v2\nkind: choice\ntitle: Relay\nwhy: Pick.\noptions:\n  - label: East\n  - label: West\ntabs: []\n',
    });
    await old.verb('agenda put <id>', ['A3'], { file: 'f.yaml' });
    expect(old.calls[0]?.route).toBe('PUT /v1/ferrets/:ferretId/agenda/:id');
  });
});

describe('ticks as a comment', () => {
  test('which steps are done and which are open', () => {
    const page = {
      v: 1,
      type: 'todo',
      leftOut: [],
      tabs: [],
      steps: [
        { id: 'a', text: 'A' },
        { id: 'b', text: 'B' },
      ],
      ticks: { round: 2, done: { a: '2026-12-23T12:00:00.000Z' } },
    } as never;
    expect(ticksComment(page)).toEqual(['His ticks, round 2: done a; open b.']);
  });
});
