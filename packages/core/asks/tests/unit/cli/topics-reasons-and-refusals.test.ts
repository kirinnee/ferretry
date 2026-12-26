import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';

const TOPIC_FILE =
  'title: Release 5\npremise: We ship.\ntabs:\n  - { id: status, title: Status, type: status, body: ok }\n';
const AGENDA_FILE = `agenda:\n  title: A\n  topic: A1\n  premise: P\n  whereWeAre: W\n  rounds: [ { action: { type: got-it }, after: x } ]\n`;
const ITEM_FILE = `topic: A12
title: Three jobs on the frame
type: got-it
about: The frame needs three jobs.
where: The base is level.
need: not-needed
tabs: not-needed
after: Then the roof is ordered.
`;

/** The CLI half over a client that answers by route (or fails by route), and a file system of one file. */
function rig(file: string, reply: (route: string) => unknown = () => ({ id: 'A13', etag: 'A13.v1', changed: true })) {
  const calls: { route: string; body?: unknown }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client: PluginClient = {
    call: async (route, init) => {
      calls.push({ route, body: (init as { body?: unknown } | undefined)?.body });
      const answer = reply(route);
      if (answer instanceof Error) throw answer;
      return answer as never;
    },
    subscribe: () => () => {},
  };
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const half = cli.build?.({
    manifest,
    client,
    io,
    env: { FY_SESSION_ID: 'f1' },
    readText: async () => file,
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

describe('--new and --reason, on the three verbs that make a topic, an agenda or an item', () => {
  const CASES = [
    { verb: 'topic new', args: [] as string[], file: TOPIC_FILE, what: 'topic', route: 'POST /v1/topics' },
    { verb: 'topic agenda new', args: [], file: AGENDA_FILE, what: 'agenda', route: 'POST /v1/agendas' },
    { verb: 'agenda add [ask...]', args: [], file: ITEM_FILE, what: 'question', route: 'POST /v1/agendas' },
  ];
  for (const { verb, args, file, what, route } of CASES) {
    test(`${verb}: --new without a reason is refused by name, and nothing is sent`, async () => {
      const t = rig(file);
      expect(await t.verb(verb, args, { file: 'f.yaml', new: true })).toBe(1);
      expect(t.err.join('')).toContain(`--new needs --reason "<why this is a different ${what}>"`);
      expect(t.calls).toEqual([]);
    });

    test(`${verb}: --reason without --new is refused, and a blank reason is no reason`, async () => {
      const t = rig(file);
      expect(await t.verb(verb, args, { file: 'f.yaml', reason: 'because' })).toBe(1);
      expect(t.err.join('')).toContain('--reason goes with --new');
      expect(await t.verb(verb, args, { file: 'f.yaml', new: true, reason: '   ' })).toBe(1);
      expect(t.err.join('')).toContain('--new needs --reason');
      expect(t.calls).toEqual([]);
    });

    test(`${verb}: --new with a reason sends it, trimmed, as the newItem the daemon shows on the item`, async () => {
      const t = rig(file);
      expect(await t.verb(verb, args, { file: 'f.yaml', new: true, reason: '  a different release  ' })).toBe(0);
      expect(t.calls.map(call => call.route)).toEqual([route]);
      expect(t.calls[0]?.body).toMatchObject({ newItem: { reason: 'a different release' } });
    });
  }
});

describe('a put from a file made by hand, with no etag', () => {
  for (const { verb, file, show } of [
    { verb: 'agenda put <id>', file: ITEM_FILE, show: 'fy agenda show A13 --yaml > item.yaml' },
    { verb: 'topic agenda put <id>', file: AGENDA_FILE, show: 'fy topic agenda show A13 --yaml > item.yaml' },
  ])
    test(`${verb}: sends nothing and names the commands that work`, async () => {
      const t = rig(file);
      expect(await t.verb(verb, ['A13'], { file: 'f.yaml' })).toBe(1);
      const said = t.err.join('');
      expect(said).toContain('nothing was written: the file has no `etag`');
      expect(said).toContain(show);
      expect(said).toContain(`${verb.replace('<id>', 'A13')} --file item.yaml`);
      expect(said).not.toContain('expected string');
      expect(t.calls).toEqual([]);
    });
});

describe('agenda put, when the daemon refuses', () => {
  test('an item that is not there is told as a wrong number, with the way to add one', async () => {
    const t = rig(`etag: A13.v1\n${ITEM_FILE}`, () => new Error('item A13 not found'));
    expect(await t.verb('agenda put <id>', ['A13'], { file: 'f.yaml' })).toBe(1);
    expect(t.err.join('')).toContain('there is no item A13: check the number');
    expect(t.err.join('')).toContain('fy agenda add --file f');
  });

  test('"not found" from an older daemon is left as that sentence, not turned into a wrong number', async () => {
    const t = rig(`etag: A13.v1\n${ITEM_FILE}`, () => new Error('this daemon is older than this fy: route not found'));
    expect(await t.verb('agenda put <id>', ['A13'], { file: 'f.yaml' })).toBe(1);
    expect(t.err.join('')).toContain('older than this fy');
    expect(t.err.join('')).not.toContain('there is no item');
  });

  test('any other refusal is shown as the daemon wrote it', async () => {
    const t = rig(`etag: A13.v1\n${ITEM_FILE}`, () => new Error('that ask is closed: it stays as it was'));
    expect(await t.verb('agenda put <id>', ['A13'], { file: 'f.yaml' })).toBe(1);
    expect(t.err.join('')).toContain('that ask is closed: it stays as it was');
  });

  test('a daemon with no ticks route says to update it, in one plain sentence', async () => {
    const t = rig(`etag: A13.v1\n${ITEM_FILE}`, () => new Error('404 route not found: /v1/agendas/A13/ticks'));
    expect(await t.verb('agenda put <id>', ['A13'], { file: 'f.yaml' })).toBe(1);
    expect(t.err.join('')).toContain('has no ticks yet: update the daemon (`fy daemon update`)');
  });
});

describe('agenda put, what it says back about his ticks', () => {
  test('a tick that stays on a step whose detail changed is named', async () => {
    const t = rig(`etag: A13.v1\n${ITEM_FILE}`, () => ({
      etag: 'A13.v2',
      changed: true,
      detailChanged: ['Fit the braces', 'Level the base'],
    }));
    expect(await t.verb('agenda put <id>', ['A13'], { file: 'f.yaml' })).toBe(0);
    expect(t.out.join('')).toContain(
      'his tick stays on a step whose detail changed: «Fit the braces», «Level the base»',
    );
  });
});
