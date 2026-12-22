/** A ferret's file changes WHO reads it (a route switch), with the host up or restarted in the middle: the real log, 0 lost, 0 double. */
import { describe, expect, test } from 'bun:test';
import type { BusPeer } from '@ferretry/kernel/contract/bus';
import { err } from '@ferretry/std';
import type { Translator } from '../../../contract/index.ts';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { line, lineTranslator, nextId, settle, tailRig } from './support.ts';

const OLD = '/h/oak.jsonl';
const NEW = '/h/oak.acp.jsonl';
const GAP = 'the end of the earlier transcript could not be read';

/** Reads the same lines and marks what it read, so a row read by the wrong translator shows. */
const marking: Translator<never> = {
  harness: 'other',
  translate: input => {
    const out = lineTranslator.translate(input);
    return { ...out, records: out.records.map(record => ({ ...record, text: `other: ${record.text}` })) };
  },
};

type Route = { readonly format?: string };
const HARNESS: Route = {};
const FORMAT: Route = { format: 'other-v1' };
const read = (route: Route, ...ids: string[]) =>
  ids.map(id => `${route.format === undefined ? '' : 'other: '}text of ${id}`);
const lines = (...ids: string[]): string => ids.map(id => line(id)).join('');

const catchUp = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await settle();
};

const world = async () => {
  const state = { translators: true, logDown: false };
  const rig = tailRig(
    {
      translators: (harness, format) => {
        if (format === undefined) return harness === 'fake' ? lineTranslator : undefined;
        return format === 'other-v1' && state.translators ? marking : undefined;
      },
    },
    reader => ({
      ...reader,
      resume: async ferret =>
        state.logDown ? { ok: false, error: { kind: 'failed', message: 'x' } } : await reader.resume(ferret),
    }),
  );
  rig.host.start();
  let peer: BusPeer<TailsApi> = (await rig.connect()).peer;
  const attach = async (file: string, route: Route, more: { readonly unsettled?: true } = {}) => {
    const answer = await peer.call(nextId(), 'tails.attach', {
      ferretId: 'oak',
      harness: 'fake',
      file,
      ...route,
      ...more,
    });
    await catchUp();
    return answer;
  };
  const crash = async (): Promise<void> => {
    peer = (await rig.connect(rig.crash('boot-2'))).peer;
    rig.host.start();
  };
  const texts = async (): Promise<(string | undefined)[]> => {
    const page = await peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: 1, after: 0 });
    return page.ok ? page.value.records.map(record => record.text) : [];
  };
  /** The old file can no longer be read; everything else can. */
  const breakOld = (): void => {
    const real = rig.files.read;
    rig.files.read = (file, from, max) =>
      file === OLD ? Promise.resolve(err('unreadable' as const)) : real(file, from, max);
  };
  return { rig, state, attach, crash, texts, breakOld };
};

const directions = [
  ['the harness’s own file to a named format', HARNESS, FORMAT],
  ['a named format to the harness’s own file', FORMAT, HARNESS],
] as const;

test('the longest allowed harness and format fit the persisted reader identity', async () => {
  const rig = tailRig({ translators: () => lineTranslator });
  rig.host.start();
  const { peer } = await rig.connect();
  rig.files.append(OLD, lines('a'));
  const attached = await peer.call(nextId(), 'tails.attach', {
    ferretId: 'oak',
    harness: 'h'.repeat(64),
    format: 'f'.repeat(64),
    file: OLD,
  });
  expect(attached.ok).toBe(true);
  await catchUp();
  const read = await peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: 1, after: 0 });
  expect(read.ok && read.value.records.map(record => record.text)).toEqual(['text of a']);
});

describe.each(directions)('a route switch, %s', (_name, before, after) => {
  test('the host killed in the middle of the old file: its rest is read by ITS translator, then the new file', async () => {
    const { rig, attach, crash, texts } = await world();
    rig.files.append(OLD, lines('a', 'b', 'c'));
    await attach(OLD, before);
    await crash();
    rig.files.append(OLD, lines('d', 'e'));
    rig.files.append(NEW, lines('f', 'g'));
    await attach(NEW, after);
    expect(await texts()).toEqual([...read(before, 'a', 'b', 'c', 'd', 'e'), ...read(after, 'f', 'g')]);
    expect(rig.host.retained().tails).toBe(1);
  });

  test('and back again: every row once', async () => {
    const { rig, attach, texts } = await world();
    rig.files.append(OLD, lines('a'));
    await attach(OLD, before);
    rig.files.append(NEW, lines('b'));
    await attach(NEW, after);
    rig.files.append(OLD, lines('c'));
    await attach(OLD, before);
    expect(await texts()).toEqual([...read(before, 'a'), ...read(after, 'b'), ...read(before, 'c')]);
  });
});

describe('an old file whose rest cannot be read is said, never silent', () => {
  test('missing saved reader provenance after a crash says a gap instead of silently translating the old suffix', async () => {
    const w = await world();
    w.rig.files.append(OLD, lines('a'));
    await w.attach(OLD, FORMAT);
    await w.crash();
    const saved = w.rig.db.raw.query('SELECT cursors FROM tail_view WHERE ferret = ?').get('oak') as {
      cursors: string;
    };
    const checkpoint = JSON.parse(saved.cursors) as { sources: Record<string, { reads?: string }> };
    for (const source of Object.values(checkpoint.sources)) delete source.reads;
    w.rig.db.raw.run('UPDATE tail_view SET cursors = ? WHERE ferret = ?', [JSON.stringify(checkpoint), 'oak']);
    w.rig.files.append(OLD, lines('b'));
    w.rig.files.append(NEW, lines('f'));
    await w.attach(NEW, HARNESS);
    expect(await w.texts()).toEqual([...read(FORMAT, 'a'), GAP, ...read(HARNESS, 'f')]);
  });

  for (const [name, lose] of [
    ['gone', (w: Awaited<ReturnType<typeof world>>) => w.rig.files.remove(OLD)],
    ['unreadable', (w: Awaited<ReturnType<typeof world>>) => w.breakOld()],
  ] as const) {
    test(`${name} after a restart: one gap row, then the new file`, async () => {
      const w = await world();
      w.rig.files.append(OLD, lines('a', 'b', 'c'));
      await w.attach(OLD, HARNESS);
      await w.crash();
      lose(w);
      w.rig.files.append(NEW, lines('f'));
      await w.attach(NEW, FORMAT);
      expect(await w.texts()).toEqual([...read(HARNESS, 'a', 'b', 'c'), GAP, ...read(FORMAT, 'f')]);
    });

    test(`${name} while the host is up: one gap row, then the new file`, async () => {
      const w = await world();
      w.rig.files.append(OLD, lines('a'));
      await w.attach(OLD, HARNESS);
      lose(w);
      w.rig.files.append(NEW, lines('f'));
      await w.attach(NEW, FORMAT);
      expect(await w.texts()).toEqual([...read(HARNESS, 'a'), GAP, ...read(FORMAT, 'f')]);
    });
  }

  test('no translator left for the old one: one gap row, then the new file', async () => {
    const w = await world();
    w.rig.files.append(OLD, lines('a'));
    await w.attach(OLD, FORMAT);
    await w.crash();
    w.state.translators = false;
    w.rig.files.append(OLD, lines('b'));
    w.rig.files.append(NEW, lines('f'));
    await w.attach(NEW, HARNESS);
    expect(await w.texts()).toEqual([...read(FORMAT, 'a'), GAP, ...read(HARNESS, 'f')]);
  });

  test('a file that was named and never written loses nothing and says nothing', async () => {
    const w = await world();
    await w.attach(OLD, HARNESS);
    w.rig.files.append(NEW, lines('f'));
    await w.attach(NEW, FORMAT);
    expect(await w.texts()).toEqual(read(FORMAT, 'f'));
  });
});

test('an attach that fails after the old file was let go is taken up whole when the daemon asks again', async () => {
  const w = await world();
  w.rig.files.append(OLD, lines('a'));
  await w.attach(OLD, HARNESS);
  w.rig.files.append(NEW, lines('f'));
  w.state.logDown = true;
  expect((await w.attach(NEW, FORMAT)).ok).toBe(false);
  w.state.logDown = false;
  expect((await w.attach(NEW, FORMAT)).ok).toBe(true);
  expect(await w.texts()).toEqual([...read(HARNESS, 'a'), ...read(FORMAT, 'f')]);
  expect(w.rig.host.retained().tails).toBe(1);
});

describe('an old file the producer was not said to have finished is said, never silent', () => {
  test('a switch to another file of the same translator: the old rest, one gap row, then the new file', async () => {
    const w = await world();
    w.rig.files.append(OLD, lines('a', 'b'));
    await w.attach(OLD, FORMAT);
    w.rig.files.append(OLD, lines('c'));
    w.rig.files.append(NEW, lines('f'));
    await w.attach(NEW, FORMAT, { unsettled: true });
    expect(await w.texts()).toEqual([...read(FORMAT, 'a', 'b', 'c'), GAP, ...read(FORMAT, 'f')]);
  });

  test('a switch to another translator: the old rest, one gap row, then the new file', async () => {
    const w = await world();
    w.rig.files.append(OLD, lines('a'));
    await w.attach(OLD, HARNESS);
    w.rig.files.append(NEW, lines('f'));
    await w.attach(NEW, FORMAT, { unsettled: true });
    expect(await w.texts()).toEqual([...read(HARNESS, 'a'), GAP, ...read(FORMAT, 'f')]);
  });

  test('a file that was read and is gone when the switch comes: one gap row, by the same translator too', async () => {
    const w = await world();
    w.rig.files.append(OLD, lines('a', 'b'));
    await w.attach(OLD, FORMAT);
    w.rig.files.remove(OLD);
    w.rig.files.append(NEW, lines('f'));
    await w.attach(NEW, FORMAT);
    expect(await w.texts()).toEqual([...read(FORMAT, 'a', 'b'), GAP, ...read(FORMAT, 'f')]);
  });

  test('an old file that was said to be finished adds no gap', async () => {
    const w = await world();
    w.rig.files.append(OLD, lines('a'));
    await w.attach(OLD, FORMAT);
    w.rig.files.append(NEW, lines('f'));
    await w.attach(NEW, FORMAT);
    expect(await w.texts()).toEqual([...read(FORMAT, 'a', 'f')]);
  });

  test('the last words written after the producer said it was done, before the switch, are rows', async () => {
    const w = await world();
    w.rig.files.append(OLD, lines('a'));
    await w.attach(OLD, FORMAT);
    // The reply lands in the file after the host last looked and before the daemon asks for the switch.
    w.rig.files.append(OLD, lines('last'));
    w.rig.files.append(NEW, lines('f'));
    await w.attach(NEW, HARNESS);
    expect(await w.texts()).toEqual([...read(FORMAT, 'a', 'last'), ...read(HARNESS, 'f')]);
  });
});

describe('an unsettled switch is said after a host restart too, and even when the old file never appeared (F1)', () => {
  for (const [name, before, after] of [
    ['to another translator', HARNESS, FORMAT],
    ['back to the harness’s own', FORMAT, HARNESS],
    ['to another file of the same translator', FORMAT, FORMAT],
  ] as const) {
    test(`the host restarted before the timed-out attach, ${name}: the old rest, one gap row, then the new file`, async () => {
      const w = await world();
      w.rig.files.append(OLD, lines('a', 'b'));
      await w.attach(OLD, before);
      await w.crash();
      w.rig.files.append(OLD, lines('c'));
      w.rig.files.append(NEW, lines('f'));
      await w.attach(NEW, after, { unsettled: true });
      expect(await w.texts()).toEqual([...read(before, 'a', 'b', 'c'), GAP, ...read(after, 'f')]);
    });
  }

  for (const [name, restart] of [
    ['without a restart', false],
    ['after a restart', true],
  ] as const) {
    test(`an old file that never appeared, switched away from unsettled, ${name}: one gap row, then the new file`, async () => {
      const w = await world();
      // Named, and no byte ever written: its producer may still write after the switch, so that is said.
      await w.attach(OLD, FORMAT);
      if (restart) await w.crash();
      w.rig.files.append(NEW, lines('f'));
      await w.attach(NEW, FORMAT, { unsettled: true });
      expect(await w.texts()).toEqual([GAP, ...read(FORMAT, 'f')]);
    });
  }

  test('an old file that never appeared and was said finished: no gap', async () => {
    const w = await world();
    await w.attach(OLD, FORMAT);
    w.rig.files.append(NEW, lines('f'));
    await w.attach(NEW, FORMAT);
    expect(await w.texts()).toEqual([...read(FORMAT, 'f')]);
  });
});

describe('a format only some harnesses may use is read by the EFFECTIVE reader, live and after a restart (F4)', () => {
  const FILE = '/h/oak.records.jsonl';
  const mark = (name: string): Translator<never> => ({
    harness: name,
    translate: input => {
      const out = lineTranslator.translate(input);
      return { ...out, records: out.records.map(record => ({ ...record, text: `${name}: ${record.text}` })) };
    },
  });
  const own = mark('own');
  const plain = mark('plain');
  /** `app-v1` is the own agent's alone: any other harness that names it is read as `plain-v1`. */
  const rig = async () => {
    const made = tailRig({
      translators: (harness, format) => {
        if (format === undefined) return harness === 'ferretry' || harness === 'kiro' ? lineTranslator : undefined;
        if (format === 'app-v1') return harness === 'ferretry' ? own : plain;
        return format === 'plain-v1' ? plain : undefined;
      },
      readerFormat: (harness, format) => (format === 'app-v1' && harness !== 'ferretry' ? 'plain-v1' : format),
    });
    made.host.start();
    let peer: BusPeer<TailsApi> = (await made.connect()).peer;
    const attach = async (harness: string, file: string, format: string) => {
      const answer = await peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness, file, format });
      await catchUp();
      return answer;
    };
    const crash = async (): Promise<void> => {
      peer = (await made.connect(made.crash('boot-2'))).peer;
      made.host.start();
    };
    const texts = async (): Promise<(string | undefined)[]> => {
      const page = await peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: 1, after: 0 });
      return page.ok ? page.value.records.map(record => record.text) : [];
    };
    return { made, attach, crash, texts };
  };

  test('the same file and format, another harness: what is written after is read by the plain reader, the rows before stay once', async () => {
    const w = await rig();
    w.made.files.append(FILE, lines('a'));
    await w.attach('ferretry', FILE, 'app-v1');
    w.made.files.append(FILE, lines('b'));
    await w.attach('kiro', FILE, 'app-v1');
    w.made.files.append(FILE, lines('c'));
    await w.attach('kiro', FILE, 'app-v1');
    expect(await w.texts()).toEqual(['own: text of a', 'own: text of b', 'plain: text of c']);
    expect(w.made.host.retained().tails).toBe(1);
  });

  test('after a restart the saved reader is the effective one too', async () => {
    const w = await rig();
    w.made.files.append(FILE, lines('a'));
    await w.attach('ferretry', FILE, 'app-v1');
    await w.crash();
    w.made.files.append(FILE, lines('b'));
    await w.attach('kiro', FILE, 'app-v1');
    w.made.files.append(FILE, lines('c'));
    await w.attach('kiro', FILE, 'app-v1');
    // The old unread suffix belongs to the saved producer, even when the new harness may only read plain records.
    expect(await w.texts()).toEqual(['own: text of a', 'own: text of b', 'plain: text of c']);
  });
});
