/**
 * WHO a held edit is attributed to, and WHEN the owner is asked again, over a real booted host: the real config writer on a
 * real disk, the real agent door (`POST /v1/agent/config`), the real person route (`PUT /v1/config/file`) and the real raiser.
 * Only Gate and Ferrets are stood in for, and Asks is an in-memory stand-in that keeps the rules the real one keeps (a raise
 * key names one Request for life; a Request ended while open is closed `source-gone`).
 *
 * Each case reproduces what the review of the first producer found: a ferret swapping a held edit under the owner's Allow,
 * the wrong author (and "your own save" for a change the owner never made), and a repeated edit never asked about again.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { type Admission, type AdmissionDecision, AdmissionPort, AgentControlPort } from '../../../contract/bound.ts';
import { defineConfig } from '../../../contract/index.ts';
import { type ApiRequest, headerValue, headersFrom, queryFrom } from '../../../contract/http.ts';
import { definePort } from '../../../contract/define.ts';
import type { CallStanding } from '../../../contract/route.ts';
import { type RunningHost, bootHost } from '../../../host/host.ts';
import { existingHomeAt } from '../../unit/host/fixtures.ts';
import { localArrival } from '../../../host/listener.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';

const homes: string[] = [];
const running: RunningHost[] = [];
afterEach(async () => {
  opened.splice(0);
  for (const host of running.splice(0)) await host.stop();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

/** A limit with the number in its sentence, and a command whose sentence names no value at all (so any text can stand behind it). */
const voiceDef = defineConfig({
  file: 'voice.yaml',
  schema: z.strictObject({ limit: z.number().int().default(10) }),
  axis: 'configure',
  loosens: (before, after) =>
    after.limit > (before?.limit ?? 10) ? [`raises the limit from ${before?.limit ?? 10} to ${after.limit}`] : [],
});
const hooksDef = defineConfig({
  file: 'warden.yaml',
  schema: z.strictObject({ command: z.string().default('') }),
  axis: 'configure',
  loosens: (before, after) => (after.command !== (before?.command ?? '') ? ['agents now run a changed command'] : []),
});

const gate = definePlugin({
  id: 'gate',
  title: 'Gate',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { admission: AdmissionPort },
});
const ferrets = definePlugin({
  id: 'ferrets',
  title: 'Ferrets',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { agentControl: AgentControlPort },
  data: { config: [voiceDef, hooksDef] },
});

interface Ask {
  readonly id: string;
  readonly raiseKey: string;
  readonly input: { readonly context: string; readonly title: string };
  state: 'open' | 'dismissed';
  closeReason?: string;
}

/** Asks by the name the real one provides it under, with the rules that matter here. */
function standInAsks() {
  const asks: Ask[] = [];
  const told: { readonly ferret: string; readonly text: string; readonly sendId: string }[] = [];
  const api = {
    tell: async (ferret: string, text: string, sendId: string) => {
      told.push({ ferret, text, sendId });
      return 'queued' as const;
    },
    raiseRequest: async (input: Ask['input'] & { readonly raiseKey: string }) => {
      // A raise key names ONE Request for life (the real Asks): a second raise under it joins the first.
      const known = asks.find(ask => ask.raiseKey === input.raiseKey);
      if (known !== undefined) return { id: known.id };
      const made: Ask = { id: `A${String(asks.length + 1)}`, raiseKey: input.raiseKey, input, state: 'open' };
      asks.push(made);
      return { id: made.id };
    },
    endRequest: async (ref: string) => {
      const found = asks.find(ask => ask.id === ref);
      if (found === undefined || found.state !== 'open') return { ended: false };
      found.state = 'dismissed';
      found.closeReason = 'source-gone';
      return { ended: true };
    },
    find: async (query: { readonly key?: string; readonly keyPrefix?: string; readonly state: readonly string[] }) => ({
      rows: asks
        .filter(ask => query.state.includes(ask.state))
        .filter(ask => query.key === undefined || ask.raiseKey === query.key)
        .filter(ask => query.keyPrefix === undefined || ask.raiseKey.startsWith(query.keyPrefix))
        .map(ask => ({ id: ask.id })),
      next: null,
    }),
    show: async (ref: string) => {
      const found = asks.find(ask => ask.id === ref);
      return found === undefined
        ? undefined
        : { raiseKey: found.raiseKey, ...(found.closeReason === undefined ? {} : { closeReason: found.closeReason }) };
    },
  };
  return { asks, told, api };
}
const AsksByName = definePort<ReturnType<typeof standInAsks>['api']>('asks.v2');
const asksPlugin = definePlugin({
  id: 'asks',
  title: 'Asks',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { asksV2: AsksByName },
});

/** Callers by `x-test-caller`: a ferret by id (`wren`, `mallory`) or the owner. */
const opened: string[] = [];
function admission(): Admission {
  const decide = (request: ApiRequest, anyone: boolean): AdmissionDecision => {
    if (anyone) return { outcome: 'admitted', standing: {} as unknown as CallStanding, actor: 'owner-tools' };
    const caller = headerValue(request, 'x-test-caller');
    if (caller === undefined)
      return {
        outcome: 'refused',
        response: { status: 401, headers: new Map(), body: '{"error":"unauthorized","code":"unauthorized"}' },
      };
    const ferret = caller === 'owner' ? undefined : caller;
    return {
      outcome: 'admitted',
      standing: {
        credential:
          ferret === undefined
            ? { kind: 'authenticated', tokenClass: 'admin' }
            : { kind: 'authenticated', tokenClass: 'ferret', ferret },
      } as unknown as CallStanding,
      actor: ferret === undefined ? 'owner-tools' : 'ferret',
    };
  };
  return {
    admit: (input: Parameters<Admission['admit']>[0]) =>
      decide(input.request, input.table === 'route' && input.descriptor.minimum === 'none'),
    admitMember: () => {
      throw new Error('no members here');
    },
    readmit: () => true,
    inventory: (_request: ApiRequest, entries: unknown) => entries,
    judgeConfigAccess: () => ({ allowed: true, mayLoosen: false }),
    openConfigSetAct: (input: { readonly subject: string }) => {
      opened.push(input.subject);
      return { allowed: true, end: () => undefined };
    },
  } as unknown as Admission;
}

/** Callsigns are NOT ids: the Request must carry the callsign, which is what `:callsign` proves. */
const CALLSIGNS: Readonly<Record<string, string>> = { wren: 'wren-7', mallory: 'mallory-9' };

/** An optional plugin the switch can name; it is off until `work: on`. */
const board = implementDaemon(
  definePlugin({ id: 'board', title: 'Board', version: '5.0.0', api: 5, core: false, kinds: [] }),
  { build: () => ({}) },
);

async function boot(heldSets: 'off' | { readonly quietMs: number; readonly maxWaitMs: number } = 'off') {
  const parent = await mkdtemp(`${tmpdir()}/fy-held-authors-`);
  homes.push(parent);
  const home = `${parent}/home`;
  await existingHomeAt(home);
  const asks = standInAsks();
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    adapters: realAdapters(home, () => {}, { binary: 'fy' }),
    // These rows are about WHO made an edit and what an Allow covers, one edit at a time; a ferret's files as ONE item is the set tests' subject.
    heldSets,
    implementations: [
      implementDaemon(gate, { build: () => ({ provides: { admission: admission() } }) }),
      implementDaemon(asksPlugin, { build: () => ({ provides: { asksV2: asks.api } }) }),
      board,
      implementDaemon(ferrets, {
        build: () => ({
          provides: {
            agentControl: { allows: async () => true, callsignOf: (ferret: string) => CALLSIGNS[ferret] },
          },
        }),
      }),
    ],
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  running.push(outcome.host);
  return { host: outcome.host, asks, home };
}

const call = (method: string, path: string, body: unknown, caller: string): ApiRequest => ({
  method,
  path,
  query: queryFrom([]),
  headers: headersFrom({ 'x-test-caller': caller }),
  arrival: localArrival(true),
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});
const json = (response: { readonly body: string }) => JSON.parse(response.body) as Record<string, unknown>;
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Bun.sleep(5);
};

/** A ferret writes through the agent door (its credential names it). */
const ferretWrites = async (host: RunningHost, ferret: string, path: string, text: string) =>
  json(await host.dispatch(call('POST', '/v1/agent/config', { tool: 'config.write', path, text }, ferret)));
/** The person saves through the app's route. */
const ownerSaves = async (host: RunningHost, path: string, text: string) =>
  json(await host.dispatch(call('PUT', '/v1/config/file', { path, text }, 'owner')));
const pending = async (host: RunningHost) =>
  (json(await host.dispatch(call('GET', '/v1/config/status', undefined, 'owner'))).pending ?? []) as {
    readonly path: string;
    readonly etag: string;
    readonly ask?: string;
    readonly madeByLine: string;
  }[];
const decide = async (host: RunningHost, act: 'confirm' | 'discard', path: string, etag: string) =>
  json(await host.dispatch(call('POST', `/v1/config/${act}`, { path, etag }, 'owner')));

describe('a ferret rewriting a held edit under the owner’s Allow (blocker 1)', () => {
  test('a sentence with no value ("a changed command") is a NEW Request for each text, so an Allow never rides across', async () => {
    const { host, asks } = await boot();
    await ferretWrites(host, 'wren', 'warden.yaml', 'command: ok\n');
    await settle();
    expect(asks.asks).toHaveLength(1);
    const [first] = await pending(host);
    // The ferret rewrites the same words over another text.
    await ferretWrites(host, 'wren', 'warden.yaml', 'command: rm-everything\n');
    await settle();
    expect(asks.asks).toHaveLength(2);
    expect(asks.asks.map(ask => ask.state)).toEqual(['dismissed', 'open']);
    const [second] = await pending(host);
    expect(second?.etag).not.toBe(first?.etag);
    expect(second?.ask).toBe('A2');
    // The Allow of the FIRST text, which the owner may have looked at, confirms nothing now.
    expect(await decide(host, 'confirm', 'warden.yaml', first?.etag ?? '')).toEqual({
      path: 'warden.yaml',
      confirmed: false,
    });
    expect((await pending(host)).map(item => item.etag)).toEqual([second?.etag ?? '']);
  });
});

describe('who made it (blocker 2): the real order, the write fires the state change before the door knows its etag', () => {
  test('a ferret rewriting its own held edit is named by CALLSIGN, never by id and never "your own save"', async () => {
    const { host, asks } = await boot();
    await ferretWrites(host, 'wren', 'voice.yaml', 'limit: 50\n');
    await settle();
    await ferretWrites(host, 'wren', 'voice.yaml', 'limit: 60\n');
    await settle();
    const last = asks.asks.at(-1);
    expect(last?.input.context).toContain('Made by the ferret :wren-7 (named by its session credential).');
    expect(last?.input.context).not.toContain('your own save');
    expect(last?.input.context).not.toContain(':wren ');
    const [held] = await pending(host);
    expect(held?.madeByLine).toBe('Made by the ferret :wren-7 (named by its session credential).');
  });

  test('ferret B overwriting ferret A’s held edit: B is named, A is not', async () => {
    const { host, asks } = await boot();
    await ferretWrites(host, 'wren', 'voice.yaml', 'limit: 50\n');
    await settle();
    await ferretWrites(host, 'mallory', 'voice.yaml', 'limit: 70\n');
    await settle();
    const context = asks.asks.at(-1)?.input.context ?? '';
    expect(context).toContain(':mallory-9');
    expect(context).not.toContain(':wren-7');
    expect(context).not.toContain('your own save');
  });

  test('the person’s PUT over a ferret’s held edit claims itself: the same Request, and "your own save" is said', async () => {
    const { host, asks } = await boot();
    await ferretWrites(host, 'wren', 'voice.yaml', 'limit: 50\n');
    await settle();
    expect(asks.asks).toHaveLength(1);
    expect((await ownerSaves(host, 'voice.yaml', 'limit: 55\n')).outcome).toBe('pending');
    await settle();
    expect(asks.asks).toHaveLength(1);
    expect(asks.asks[0]?.state).toBe('open');
    const [held] = await pending(host);
    expect(held?.ask).toBe('A1');
    expect(held?.madeByLine).toBe('Made by the ferret :wren-7 (named by its session credential), and your own save.');
  });

  test('a change on disk that nobody claimed says "a later change nobody claimed", and never "your own save"', async () => {
    const { host, asks, home } = await boot();
    await ferretWrites(host, 'wren', 'voice.yaml', 'limit: 50\n');
    await settle();
    const [before] = await pending(host);
    // A shell edits the file on disk: nothing claims it, and the watcher is what notices.
    await writeFile(`${home}/config/voice.yaml`, 'limit: 90\n');
    for (let turn = 0; turn < 100 && (await pending(host))[0]?.etag === before?.etag; turn += 1) await Bun.sleep(50);
    await settle();
    const [after] = await pending(host);
    expect(after?.etag).not.toBe(before?.etag);
    expect(after?.madeByLine).toBe(
      "Made by the ferret :wren-7 (named by its session credential), and a later change nobody claimed (a hand edit, or a write outside Ferretry's agent door).",
    );
    expect(asks.asks).toHaveLength(2);
    for (const ask of asks.asks) expect(ask.input.context).not.toContain('your own save');
  });
});

describe('a press in Settings › Plugins', () => {
  const press = async (host: RunningHost, id: string) =>
    json(await host.dispatch(call('POST', '/v1/plugins/switch', { id, to: 'on' }, 'owner')));

  test('is the person’s own when it has to wait', async () => {
    const { host, asks } = await boot();
    expect((await press(host, 'board')).outcome).toBe('pending');
    await settle();
    expect((await pending(host))[0]?.madeByLine).toBe('Made by your own save.');
    expect(asks.asks[0]?.input.context).toContain('Made by your own save.');
  });

  test('over a hand edit that already waits it says so, lists that edit, and puts neither into effect', async () => {
    const { host, home } = await boot();
    expect((await ownerSaves(host, 'plugins.yaml', 'plugins:\n  voice: off\n')).outcome).toBe('applied');
    await writeFile(`${home}/config/plugins.yaml`, 'plugins:\n  voice: on\n');
    for (let turn = 0; turn < 100 && (await pending(host)).length === 0; turn += 1) await Bun.sleep(50);
    expect((await pending(host))[0]?.madeByLine).toContain('Who made it is not known');
    const pressed = await press(host, 'board');
    expect(pressed).toMatchObject({
      outcome: 'pending',
      changes: ['turns work on (Board starts)', 'turns voice on'],
    });
    await settle();
    const [held] = await pending(host);
    expect(held?.etag).toBe(String(pressed.etag));
    expect(held?.madeByLine).toBe(
      "Made by your own save, together with an earlier change whose maker is not known (a hand edit, or a write outside Ferretry's agent door). Waiting before your save: “turns voice on”.",
    );
  });
});

describe('asking again (blocker 3)', () => {
  test('the same edit made again after a Refuse raises a NEW Request, and the ferret hears the owner was asked', async () => {
    const { host, asks } = await boot();
    await ferretWrites(host, 'wren', 'voice.yaml', 'limit: 50\n');
    await settle();
    const [held] = await pending(host);
    expect(await decide(host, 'discard', 'voice.yaml', held?.etag ?? '')).toEqual({
      path: 'voice.yaml',
      discarded: true,
    });
    await settle();
    expect(asks.asks.map(ask => ask.state)).toEqual(['dismissed']);
    // The owner tells the ferret to go ahead: the same text is written again.
    const answer = await ferretWrites(host, 'wren', 'voice.yaml', 'limit: 50\n');
    expect(String(answer.summary)).toContain('The owner has been asked');
    await settle();
    expect(asks.asks).toHaveLength(2);
    expect(asks.asks[1]?.state).toBe('open');
    expect(asks.asks[1]?.raiseKey).toBe(`${asks.asks[0]?.raiseKey}.1`);
    expect((await pending(host))[0]?.ask).toBe('A2');
  });

  test('a file’s second held removal raises too, and the owner’s own removal is named as theirs', async () => {
    const { host, asks } = await boot();
    // A limit tighter than the default is in effect; removing the file puts the looser default back, so the removal is held.
    const put = await ownerSaves(host, 'voice.yaml', 'limit: 5\n');
    expect(put.outcome).toBe('applied');
    const remove = async () => {
      const read = json(
        await host.dispatch({
          ...call('GET', '/v1/config/file', undefined, 'owner'),
          query: queryFrom([['path', 'voice.yaml']]),
        }),
      );
      return json(
        await host.dispatch({
          ...call('DELETE', '/v1/config/file', undefined, 'owner'),
          query: queryFrom([
            ['path', 'voice.yaml'],
            ['etag', String(read.etag)],
          ]),
        }),
      );
    };
    expect((await remove()).outcome).toBe('pending');
    await settle();
    expect(asks.asks).toHaveLength(1);
    const [first] = await pending(host);
    // DELETE claims the held removal's own etag (not the disk's `absent`), so the owner's removal is theirs.
    expect(first?.madeByLine).toBe('Made by your own save.');
    expect(await decide(host, 'discard', 'voice.yaml', first?.etag ?? '')).toEqual({
      path: 'voice.yaml',
      discarded: true,
    });
    await settle();
    expect((await remove()).outcome).toBe('pending');
    await settle();
    expect(asks.asks).toHaveLength(2);
    expect(asks.asks[1]?.state).toBe('open');
  });
});

describe('one item and one touch for what one ferret made (one approval)', () => {
  const together = { quietMs: 0, maxWaitMs: 0 } as const;
  const confirmSet = async (host: RunningHost, items: readonly { readonly path: string; readonly etag: string }[]) =>
    json(await host.dispatch(call('POST', '/v1/config/confirm-set', { items }, 'owner')));

  test('two files of one ferret are ONE item, both say which set they are in, and the owner confirms both with ONE act', async () => {
    const { host, asks } = await boot(together);
    await ferretWrites(host, 'wren', 'voice.yaml', 'limit: 50\n');
    await settle();
    await ferretWrites(host, 'wren', 'warden.yaml', 'command: ok\n');
    await settle();
    expect(asks.asks).toHaveLength(1);
    expect(asks.asks[0]?.raiseKey.startsWith('config-held-set:')).toBe(true);
    const held = await pending(host);
    expect(held.map(item => item.path).sort()).toEqual(['voice.yaml', 'warden.yaml']);
    expect(new Set(held.map(item => (item as { readonly set?: string }).set)).size).toBe(1);
    const answer = await confirmSet(
      host,
      held.map(item => ({ path: item.path, etag: item.etag })),
    );
    expect(opened).toHaveLength(1);
    expect(opened[0]?.startsWith('confirm-set:v1:')).toBe(true);
    expect([...((answer.confirmed ?? []) as string[])].sort()).toEqual(['voice.yaml', 'warden.yaml']);
    expect(await pending(host)).toEqual([]);
    // The maker file is kept on disk before the item is ended: wait for the end itself, up to two seconds, never a fixed pause.
    for (let turn = 0; turn < 400 && asks.asks[0]?.state !== 'dismissed'; turn += 1) await Bun.sleep(5);
    expect(asks.asks.map(ask => ask.state)).toEqual(['dismissed']);
    // The ferret hears ONE message for the whole list, naming the files and what became of them.
    expect(asks.told).toHaveLength(1);
    expect(asks.told[0]?.ferret).toBe('wren');
    expect(asks.told[0]?.text).toContain('approved 2 (voice.yaml, warden.yaml)');
  });

  test('one file that changed after the owner looked is "changed", still held, and the other is confirmed', async () => {
    const { host } = await boot(together);
    await ferretWrites(host, 'wren', 'voice.yaml', 'limit: 50\n');
    await ferretWrites(host, 'wren', 'warden.yaml', 'command: ok\n');
    await settle();
    const seen = await pending(host);
    await ferretWrites(host, 'wren', 'warden.yaml', 'command: rm-everything\n');
    await settle();
    const answer = await confirmSet(
      host,
      seen.map(item => ({ path: item.path, etag: item.etag })),
    );
    const results = (answer.results ?? []) as { readonly path: string; readonly outcome: string }[];
    expect(results.find(row => row.path === 'warden.yaml')?.outcome).toBe('changed');
    expect(results.find(row => row.path === 'voice.yaml')?.outcome).toBe('confirmed');
    expect((await pending(host)).map(item => item.path)).toEqual(['warden.yaml']);
  });
});
