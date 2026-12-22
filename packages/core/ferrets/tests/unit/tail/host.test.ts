import { describe, expect, test } from 'bun:test';
import type { BusError, BusPeer } from '@ferretry/kernel/contract/bus';
import type { LiveWire, TailsApi } from '../../../tail/lib/api.ts';
import { RETENTION_MS, SWEEP_MS } from '../../../tail/lib/host.ts';
import { instantFromEpochMs } from '@ferretry/std';
import { DELIVER_DEADLINE_MS } from '../../../tail/lib/channels.ts';
import { literalMasker } from '../daemon/tail/masking.ts';
import type { Translator } from '../../../contract/index.ts';
import { line, lineTranslator, nextId, settle, tailRig } from './support.ts';

const FILE = '/h/oak.jsonl';
const catchUp = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await settle();
};
const errorOf = (result: { ok: boolean; error?: BusError }): string =>
  result.ok ? 'ok' : result.error?.code === 'refused' ? `refused:${result.error.reason}` : String(result.error?.code);

const connected = async (rig = tailRig()) => {
  rig.host.start();
  const conn = await rig.connect();
  return { rig, peer: conn.peer, conn };
};
const attach = (peer: BusPeer<TailsApi>, ferretId = 'oak', file = FILE, harness = 'fake') =>
  peer.call(nextId(), 'tails.attach', { ferretId, harness, file });

describe('the Tail host over the bus', () => {
  const other: Translator<never> = {
    harness: 'other-v1',
    translate: ({ input }) => ({
      records:
        input.source === 'transcript' && input.bytes.length > 0
          ? [{ recordId: `other-${input.from}`, kind: 'user', text: 'read as the other format' }]
          : [],
      registers: [],
      proofs: [],
      gaps: [],
      cursor: 'other',
      consumed: input.source === 'transcript' ? input.bytes.length : 0,
    }),
  };
  const formats = () =>
    tailRig({
      translators: (name, format) => {
        if (format === undefined) return name === 'fake' ? lineTranslator : undefined;
        return format === 'other-v1' ? other : undefined;
      },
    });
  const attachAs = (peer: BusPeer<TailsApi>, file: string, format?: string) =>
    peer.call(nextId(), 'tails.attach', {
      ferretId: 'oak',
      harness: 'fake',
      file,
      ...(format === undefined ? {} : { format }),
    });
  const textsOf = async (peer: BusPeer<TailsApi>) => {
    const read = await peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: 1, after: 0 });
    return read.ok ? read.value.records.map(record => record.text) : [];
  };

  test('a file that says what it is is read by that translator, not by the harness’s', async () => {
    const { rig, peer } = await connected(formats());
    rig.files.append(FILE, line('a'));
    await attachAs(peer, FILE, 'other-v1');
    await catchUp();
    expect(await textsOf(peer)).toEqual(['read as the other format']);
    expect(errorOf(await attachAs(peer, FILE, 'nobody-v9'))).toBe('refused:unknown-harness');
  });

  test('a ferret whose file changes what it is: the old one is drained by its own translator, the new one by the new', async () => {
    const { rig, peer } = await connected(formats());
    rig.files.append(FILE, line('a'));
    await attachAs(peer, FILE);
    await catchUp();
    rig.files.append(FILE, line('b'));
    rig.files.append('/h/oak.acp.jsonl', line('c'));
    await attachAs(peer, '/h/oak.acp.jsonl', 'other-v1');
    await catchUp();
    expect(await textsOf(peer)).toEqual(['text of a', 'text of b', 'read as the other format']);
    expect(rig.host.retained().tails).toBe(1);
  });

  test('attach tails the file: rows go into the log and the answer is the newest committed version', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, line('a') + line('b'));
    const first = await attach(peer);
    expect(first).toEqual({ ok: true, value: null });
    await catchUp();
    const again = await attach(peer);
    expect(again).toEqual({ ok: true, value: { epoch: 1, seq: 2 } });
  });

  test('an unknown harness, a bad body and an unreadable log are refused as values, never thrown', async () => {
    const { peer } = await connected();
    expect(errorOf(await attach(peer, 'oak', FILE, 'nope'))).toBe('refused:unknown-harness');
    expect(errorOf(await peer.call(nextId(), 'tails.attach', { ferretId: '' } as never))).toBe('refused:bad-request');
    expect(errorOf(await peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: -1, after: 0 }))).toBe(
      'refused:bad-request',
    );

    const broken = await connected(
      tailRig({}, reader => ({
        ...reader,
        resume: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
      })),
    );
    expect(errorOf(await attach(broken.peer))).toBe('refused:log-unreadable');
    const noHead = await connected(
      tailRig({}, reader => ({
        ...reader,
        head: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
      })),
    );
    expect(errorOf(await attach(noHead.peer))).toBe('refused:log-unreadable');
    expect(errorOf(await noHead.peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: 1, after: 0 }))).toBe('ok');
  });

  test('a head that cannot be read is not an empty log: a repeat attach is refused and the resume names the ferret', async () => {
    let down = false;
    const { rig, peer } = await connected(
      tailRig({}, reader => ({
        ...reader,
        head: async ferret =>
          down ? { ok: false, error: { kind: 'failed', message: 'x' } } : await reader.head(ferret),
      })),
    );
    rig.files.append(FILE, line('a') + line('b'));
    await attach(peer);
    await catchUp();
    down = true;
    expect(errorOf(await attach(peer))).toBe('refused:log-unreadable');
    expect(await peer.call(nextId(), 'tails.resume', null)).toEqual({
      ok: true,
      value: { boot: 'boot-1', ferrets: [], unreadable: ['oak'] },
    });
    down = false;
    expect(await peer.call(nextId(), 'tails.resume', null)).toMatchObject({
      ok: true,
      value: { ferrets: [{ ferretId: 'oak', epoch: 1, seq: 2 }], unreadable: [] },
    });
  });

  test('a read that the log cannot answer is refused', async () => {
    const { peer } = await connected(
      tailRig({}, reader => ({
        ...reader,
        page: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
      })),
    );
    expect(errorOf(await peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: 1, after: 0 }))).toBe(
      'refused:log-unreadable',
    );
  });

  test('two attaches of one ferret at once make one tail; a repeat with another file follows that file', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, line('a'));
    rig.files.append('/h/new.jsonl', line('n1') + line('n2'));
    await Promise.all([attach(peer), attach(peer)]);
    await catchUp();
    await attach(peer, 'oak', '/h/new.jsonl');
    await catchUp();
    const rows = rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all() as { record_id: string }[];
    expect(rows.map(row => row.record_id)).toEqual(['a', 'n1', 'n2']);
  });

  test("a host that restarts onto a DIFFERENT transcript file reads its first record: the old file offset is not the new file's", async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, line('a1'));
    await attach(peer);
    await catchUp();
    const ids = (): string[] =>
      (rig.db.raw.query('SELECT record_id AS id FROM tail_log ORDER BY g').all() as { id: string }[]).map(
        row => row.id,
      );
    expect(ids()).toEqual(['a1']);

    // The ferret wrote a NEW session file, longer than the offset the log remembers, and the host was down meanwhile.
    const next = '/h/oak-2.jsonl';
    rig.files.append(next, line('b1') + line('b2') + line('b3'));
    const host = await rig.restart('boot-2');
    host.start();
    const again = await rig.connect(host);
    await attach(again.peer, 'oak', next);
    await catchUp();
    expect(ids()).toEqual(['a1', 'b1', 'b2', 'b3']);
  });

  test('detach stops the tail and its stream; a ferret never attached is a no-op', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, line('a'));
    await attach(peer);
    await catchUp();
    expect(await peer.call(nextId(), 'tails.detach', { ferretId: 'ghost' })).toEqual({
      ok: true,
      value: { head: null, unread: true },
    });
    expect(await peer.call(nextId(), 'tails.detach', { ferretId: 'oak' })).toEqual({
      ok: true,
      value: { head: { epoch: 1, seq: 1 } },
    });
    rig.files.append(FILE, line('b'));
    await catchUp();
    expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 1 });
    // Nothing more is published for it: the live stream holds the one row it had, and not the one written after.
    const live = rig.host.sources['tails.live'];
    const ids = (live?.read(null, 10) ?? []).map(item => {
      const body = item.body as LiveWire;
      return 'lost' in body ? 'lost' : body.record.recordId;
    });
    expect(ids).toEqual(['a']);
  });

  test('resume lists only ferrets that have a committed head, each with its registers', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, line('a', 'hi', 'working'));
    await attach(peer);
    await attach(peer, 'empty', '/h/empty.jsonl');
    await catchUp();
    const resumed = await peer.call(nextId(), 'tails.resume', null);
    expect(resumed.ok && resumed.value.boot).toBe('boot-1');
    expect(resumed.ok && resumed.value.ferrets.map(item => [item.ferretId, item.epoch, item.seq])).toEqual([
      ['oak', 1, 1],
    ]);
    expect(resumed.ok && JSON.parse(resumed.value.ferrets[0]?.registers ?? '{}').turn.value.state).toBe('working');
  });

  test('read pages the log by version, and the live stream carries each committed record once, in order', async () => {
    const { rig, peer } = await connected();
    const heard: string[] = [];
    peer.open('tails.live', 'none', event => {
      if (event.kind === 'item')
        heard.push('lost' in event.body ? 'lost' : `${event.body.ferretId}:${event.body.record.recordId}`);
    });
    await catchUp();
    rig.files.append(FILE, line('a') + line('b'));
    await attach(peer);
    await catchUp();
    rig.files.append(FILE, line('c'));
    await catchUp();
    expect(heard).toEqual(['oak:a', 'oak:b', 'oak:c']);
    const read = await peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: 1, after: 1 });
    expect(read.ok && read.value.records.map(record => record.recordId)).toEqual(['b', 'c']);
  });

  test('words are masked once on their way in: the secret never reaches the log or the window', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, line('a', 'the key is sk-secret'));
    await attach(peer);
    await catchUp();
    const stored = rig.db.raw.query('SELECT CAST(body AS TEXT) AS body FROM tail_log').get() as { body: string };
    expect(stored.body).not.toContain('sk-secret');
    expect(stored.body).toContain('***');
  });

  test('a register is announced once per change, not once per ingest', async () => {
    const { rig, peer } = await connected();
    await attach(peer);
    rig.files.append(FILE, line('a', 'x', 'working'));
    await catchUp();
    rig.files.append(FILE, line('b', 'y', 'working'));
    await catchUp();
    rig.files.append(FILE, line('c', 'z', 'idle'));
    await catchUp();
    expect(rig.registers.map(event => JSON.parse(event.registers).turn.value.state)).toEqual(['working', 'idle']);
  });

  test('the sweep reads a file whose change nobody announced (S4: inotify misses events under a stalled loop)', async () => {
    const { rig, peer } = await connected();
    await attach(peer);
    await catchUp();
    rig.files.watched.clear();
    rig.files.append(FILE, line('late'));
    await catchUp();
    expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 0 });
    await rig.time.advance(SWEEP_MS);
    await catchUp();
    expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 1 });
  });

  test("retention runs on its timer, and a sweep that fails is not the host's end", async () => {
    let swept = 0;
    const { rig } = await connected(
      tailRig({
        retention: {
          sweepAll: async () => {
            swept += 1;
            throw new Error('disk');
          },
        },
      }),
    );
    await rig.time.advance(RETENTION_MS);
    await catchUp();
    expect(swept).toBe(1);
  });

  test('a refresh that fails does not stop the tail', async () => {
    let fail = false;
    const { rig, peer } = await connected(
      tailRig({}, reader => ({
        ...reader,
        head: async ferret => {
          if (fail) throw new Error('disk');
          return reader.head(ferret);
        },
      })),
    );
    rig.files.append(FILE, line('a'));
    await attach(peer);
    await catchUp();
    fail = true;
    rig.files.append(FILE, line('b'));
    await catchUp();
    expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 2 });
  });

  test('rows whose publication failed are published by the next sweep, not forgotten', async () => {
    let fail = true;
    const { rig, peer } = await connected(
      tailRig({}, reader => ({
        ...reader,
        page: async (ferret, epoch, after) =>
          fail ? { ok: false, error: { kind: 'failed', message: 'x' } } : reader.page(ferret, epoch, after),
      })),
    );
    await attach(peer);
    rig.files.append(FILE, line('a') + line('b'));
    await catchUp();
    const live = rig.host.sources['tails.live'];
    expect(live?.read(null, 10)).toEqual([]);
    fail = false;
    await rig.time.advance(SWEEP_MS);
    await catchUp();
    expect(live?.read(null, 10)).toHaveLength(2);
  });

  test('a tail detached while its pass is reading finishes that pass and then stays quiet', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, line('a'));
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    const read = rig.files.read;
    rig.files.read = async (...args) => {
      await gate;
      return read(...args);
    };
    await attach(peer);
    await settle();
    const detaching = peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
    await settle();
    release();
    await detaching;
    await catchUp();
    expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 1 });
  });

  test('stop ends the sweep and every tap, and writes what is queued', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, line('a'));
    await attach(peer);
    await catchUp();
    await rig.host.stop();
    const reads = rig.files.reads.length;
    rig.files.append(FILE, line('b'));
    await rig.time.advance(SWEEP_MS * 3);
    await catchUp();
    expect(rig.files.reads.length).toBe(reads);
  });
});

describe('the Tail host: sending', () => {
  const attempt = { n: 1, channel: 'mcp-channel', phase: 'prepared', at: instantFromEpochMs(1_000) } as const;
  const send = (peer: BusPeer<TailsApi>, ferretId = 'oak', sendId = 's1') =>
    peer.call(nextId(), 'tails.send', { ferretId, sendId, attempt, text: 'hello' });

  test('an attempt for a ferret with no tail, or a body that does not fit, is refused as a value', async () => {
    const { peer } = await connected();
    expect(errorOf(await send(peer))).toBe('refused:no-tail');
    expect(errorOf(await peer.call(nextId(), 'tails.send', { ferretId: 'oak' } as never))).toBe('refused:bad-request');
  });

  test('a tail whose harness names no channel settles every attempt refused, and announces nothing to the daemon', async () => {
    const { rig, peer } = await connected();
    await attach(peer);
    expect(await send(peer)).toEqual({ ok: true, value: null });
    await catchUp();
    expect(rig.deliveries).toEqual([]);
    expect(rig.settled).toHaveLength(1);
    expect(rig.settled[0]?.result.result).toBe('refused');
  });

  test('an attempt is handed to the tail and answered at once; what the channel made of it comes as one settled event naming the ferret', async () => {
    const { rig, peer } = await connected();
    await attach(peer);
    expect(await send(peer)).toEqual({ ok: true, value: null });
    await catchUp();
    expect(rig.settled).toEqual([
      {
        ferretId: 'oak',
        sendId: 's1',
        n: 1,
        result: { result: 'refused', reason: 'the channel refused the send' },
      },
    ]);
  });

  test('a proof the harness gave is told with its ferret; a detached tail tells nothing more', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, line('a', 'sent it', undefined, 'uuid-1'));
    await attach(peer);
    await catchUp();
    expect(rig.proofs).toEqual([{ ferretId: 'oak', key: 'uuid-1', recordId: 'a', via: 'transcript' }]);
    await peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
    rig.files.append(FILE, line('b', 'again', undefined, 'uuid-2'));
    await catchUp();
    expect(rig.proofs).toHaveLength(1);
  });

  test('a masker that cannot check the saved cursors refuses the attach as a value, never throws, and a working one lets it through', async () => {
    let broken = false;
    const rig = tailRig({
      masker: {
        ...literalMasker(),
        prepare: async () => {
          if (broken) throw new Error('the daemon went away');
          return true;
        },
      },
    });
    const { peer } = await connected(rig);
    rig.files.append(FILE, line('a') + line('b'));
    await attach(peer);
    await catchUp();
    await peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
    broken = true;
    expect(errorOf(await attach(peer))).toBe('refused:masks-unavailable');
    broken = false;
    expect(await attach(peer)).toEqual({ ok: true, value: { epoch: 1, seq: 2 } });
  });
});

describe('the Tail host: its channels', () => {
  const attempt = (n: number, channel: 'mcp-channel' | 'typed') =>
    ({ n, channel, phase: 'prepared', at: instantFromEpochMs(1_000) }) as const;
  const send = (peer: BusPeer<TailsApi>, n: number, channel: 'mcp-channel' | 'typed', sendId = 's1') =>
    peer.call(nextId(), 'tails.send', { ferretId: 'oak', sendId, attempt: attempt(n, channel), text: 'hello' });
  const answer = (peer: BusPeer<TailsApi>, n: number, channel: 'mcp-channel' | 'typed', result: object) =>
    peer.call(nextId(), 'tails.delivered', { ferretId: 'oak', sendId: 's1', n, channel, result } as never);
  const rigged = async () => {
    const rig = tailRig({ channelsOf: () => ['mcp-channel', 'typed'] });
    const { peer } = await connected(rig);
    await attach(peer);
    return { rig, peer };
  };

  test('a send is announced to the daemon, and the daemon answer settles it: a channel send is acked with the send id', async () => {
    const { rig, peer } = await rigged();
    expect(await send(peer, 1, 'mcp-channel')).toEqual({ ok: true, value: null });
    await catchUp();
    expect(rig.deliveries).toEqual([{ ferretId: 'oak', sendId: 's1', n: 1, channel: 'mcp-channel', text: 'hello' }]);
    expect(rig.settled).toEqual([]);
    expect(await answer(peer, 1, 'mcp-channel', { result: 'acked' })).toEqual({ ok: true, value: null });
    await catchUp();
    expect(rig.settled).toEqual([{ ferretId: 'oak', sendId: 's1', n: 1, result: { result: 'acked', key: 's1' } }]);
  });

  test('a refused channel send falls to typed only because the ledger sends a second attempt; a typed send is acked with no key', async () => {
    const { rig, peer } = await rigged();
    await send(peer, 1, 'mcp-channel');
    await answer(peer, 1, 'mcp-channel', { result: 'refused', reason: 'nobody is listening' });
    await catchUp();
    expect(rig.deliveries.map(event => event.channel)).toEqual(['mcp-channel']);
    await send(peer, 2, 'typed');
    await catchUp();
    expect(rig.deliveries.map(event => [event.n, event.channel])).toEqual([
      [1, 'mcp-channel'],
      [2, 'typed'],
    ]);
    await answer(peer, 2, 'typed', { result: 'acked' });
    await catchUp();
    expect(rig.settled.map(event => [event.n, event.result.result])).toEqual([
      [1, 'refused'],
      [2, 'acked'],
    ]);
    expect(rig.settled[1]?.result).toEqual({ result: 'acked' });
  });

  test('no answer is unknown after the deadline, and a delivered attempt is never announced on another channel', async () => {
    const { rig, peer } = await rigged();
    await send(peer, 1, 'mcp-channel');
    await catchUp();
    await rig.time.advance(DELIVER_DEADLINE_MS);
    await catchUp();
    expect(rig.settled.map(event => event.result.result)).toEqual(['unknown']);
    await answer(peer, 1, 'mcp-channel', { result: 'acked' });
    await catchUp();
    expect(rig.settled).toHaveLength(1);
    expect(rig.deliveries.map(event => event.channel)).toEqual(['mcp-channel']);
  });

  test('a detach, or a host that stops, leaves what waits unknown; a body that does not parse settles nothing', async () => {
    const { rig, peer } = await rigged();
    await send(peer, 1, 'typed');
    await catchUp();
    expect(await peer.call(nextId(), 'tails.delivered', { ferretId: 'oak' } as never)).toEqual({
      ok: true,
      value: null,
    });
    await catchUp();
    expect(rig.settled).toEqual([]);
    await peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
    await catchUp();
    expect(rig.settled.map(event => event.result.result)).toEqual(['unknown']);
    await attach(peer);
    await send(peer, 2, 'typed');
    await catchUp();
    await rig.host.stop();
    await catchUp();
    expect(rig.settled.map(event => event.result.result)).toEqual(['unknown', 'unknown']);
  });
});

test('concurrent attaches acknowledge the newest file and watch it once', async () => {
  const rig = tailRig();
  const { peer } = await rig.connect();
  const first = attach(peer);
  const second = attach(peer, 'oak', '/h/elm.jsonl');
  expect((await first).ok && (await second).ok).toBe(true);
  await catchUp();
  expect(rig.files.watched.get('/h/elm.jsonl')?.size ?? 0).toBe(1);
  expect(rig.files.watched.get(FILE)?.size ?? 0).toBe(0);
  await rig.host.stop();
});

test('a detach retry joins cleanup before a new attach can create its live stream', async () => {
  const { memoryFiles } = await import('./support.ts');
  const files = memoryFiles();
  const gate = Promise.withResolvers<void>();
  const rig = tailRig({
    files: {
      ...files,
      read: async (...args) => {
        if (args[0] === FILE) await gate.promise;
        return await files.read(...args);
      },
    },
  });
  const { peer } = await rig.connect();
  await attach(peer);
  const first = peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
  await settle();
  let retryDone = false;
  const retry = peer.call(nextId(), 'tails.detach', { ferretId: 'oak' }).then(answer => {
    retryDone = true;
    return answer;
  });
  await settle();
  const premature = retryDone;
  const replacement = attach(peer, 'oak', '/h/elm.jsonl');
  await settle();
  gate.resolve();
  await Promise.all([first, retry, replacement]);
  files.append('/h/elm.jsonl', line('new-after-detach'));
  await catchUp();
  const live = rig.host.sources['tails.live']?.read(null, 10);
  expect({ premature, published: live?.length }).toEqual({ premature: false, published: 1 });
  await rig.host.stop();
});

test('restored cursor preparation is cleared before attach answers and detach releases its masker', async () => {
  const { memoryFiles } = await import('./support.ts');
  const files = memoryFiles();
  const gate = Promise.withResolvers<void>();
  let block = false;
  let cleared = 0;
  const released: string[] = [];
  const masker = {
    ...literalMasker(),
    prepare: async () => true,
    done: () => {
      cleared += 1;
    },
    releaseFerret: (ferret: string) => {
      released.push(ferret);
    },
  };
  const rig = tailRig({
    masker,
    files: {
      ...files,
      read: async (...args) => {
        if (block) await gate.promise;
        return await files.read(...args);
      },
    },
  });
  const { peer } = await rig.connect();
  files.append(FILE, line('saved'));
  await attach(peer);
  await catchUp();
  await peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
  expect(released).toEqual(['oak']);
  block = true;
  const before = cleared;
  await attach(peer);
  expect(cleared).toBe(before + 1);
  gate.resolve();
  await rig.host.stop();
});
