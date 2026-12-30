/**
 * The seconds after a yes to a ferret's ask (`host/config/ferret-undo.ts`): what every file said before is kept by the daemon for ten seconds and put back by
 * a press, through the same writer as the yes; what can blind the app goes back by itself, also after a restart; the earlier text is nowhere afterwards.
 */
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineConfig } from '../../../contract/index.ts';
import { errorResponse } from '../../../contract/http.ts';
import { isAskedAbout } from '../../../contract/ferret-ask.ts';
import { BLINDING, blindingFile, UNDO_WINDOW_MS } from '../../../contract/ferret-undo.ts';
import type { ConfigReturnNote } from '../../../contract/bound.ts';
import type { ConfigDeclaration } from '../../../host/config/claims.ts';
import { memoryFerretAsks } from '../../../host/config/ferret-asks-state.ts';
import { memoryFerretUndo } from '../../../host/config/ferret-undo-state.ts';
import { ferretUndo } from '../../../host/config/ferret-undo.ts';
import { configAccess } from '../../../host/config/routes.ts';
import { captureLog } from './support.ts';
import { ALL_OFF, refusal, say, tick, WREN, world } from './ferret-asks-world.ts';

const gib = (value: string | undefined): number => Number.parseInt(value ?? '8', 10);
const LIMITS = defineConfig({
  file: 'limits.yaml',
  schema: z.strictObject({
    fleet: z.strictObject({ memoryMax: z.string().optional(), swapMax: z.string().optional() }).optional(),
  }),
  axis: 'configure',
  loosens: (before, after) =>
    gib(after?.fleet?.memoryMax) > gib(before?.fleet?.memoryMax)
      ? [`all ferrets together may use ${after?.fleet?.memoryMax ?? '8G'} of memory`]
      : [],
});
const open = (file: string) =>
  defineConfig({ file, schema: z.record(z.string(), z.json()), axis: 'configure', loosens: () => [] });
const DEFS = [
  { plugin: 'ferrets', def: LIMITS },
  { plugin: 'voice', def: open('voice.yaml') },
  { plugin: 'layouts', def: open('layout.yaml') },
] as unknown as readonly ConfigDeclaration[];

const LIMITS_TEXT = '# mine\nfleet:\n  memoryMax: 20G # enough\n  swapMax: 2G\n';
const LAYOUT_TEXT = '# how it looks\ntheme: day # my own\n';
const RAISE = [{ path: 'limits.yaml', key: ['fleet', 'memoryMax'], value: '40G' }];
const LOWER = [{ path: 'limits.yaml', key: ['fleet', 'memoryMax'], value: '10G' }];
const LOOK = [{ path: 'layout.yaml', key: ['theme'], value: 'night' }];

const settings = (more: Partial<Parameters<typeof world>[0]> = {}) =>
  world({ defs: DEFS, files: { 'limits.yaml': LIMITS_TEXT, 'layout.yaml': LAYOUT_TEXT }, ...more });
type World = Awaited<ReturnType<typeof world>>;
/** The same machine after a start of the daemon: the same disk and the same kept state, at a later moment. */
const restarted = async (w: World, nowMs: number = w.state.nowMs) =>
  await world({ defs: DEFS, fs: w.fs, store: w.store, undoStore: w.undoStore, nowMs });

/** The card that carries the Undo line, as the app reads it. */
const card = async (w: World) => {
  const found = (await w.list()).find(each => each.undo !== undefined);
  if (found === undefined) throw new Error('no Undo line');
  return found;
};
const press = async (w: World, answer: 'undo' | 'keep' = 'undo'): Promise<Record<string, unknown>> => {
  const { id, undo } = await card(w);
  const response = await w.undo({ id, etag: undo?.etag ?? '', answer });
  return { status: response.status, ...(JSON.parse(response.body) as Record<string, unknown>) };
};
const stepUp = () => {
  const state = { given: false };
  return {
    state,
    passkey: (subject: string) =>
      subject.startsWith('ferret-undo:') && !state.given
        ? { allowed: false as const, response: errorResponse(403, 'step up', 'grant_step_up_required') }
        : { allowed: true as const, end: () => undefined },
  };
};

describe('after a yes: the line, the seconds and what is kept', () => {
  test('the list carries ten seconds, the way back and its words; no text of any file is in it', async () => {
    const w = await settings();
    await w.set(RAISE);
    await say(w, 'yes');
    const found = await card(w);
    expect(found).toMatchObject({
      phase: 'gone',
      says: 'Allowed.',
      undo: { kind: 'undo', leftMs: UNDO_WINDOW_MS, passkey: false },
    });
    expect(found.undo?.words).toContain('Limits for ferrets');
    expect(found.undo?.words).toContain('not undone');
    expect(JSON.stringify(await w.list())).not.toMatch(/enough|swapMax|mine/u);
    await w.advance(4000);
    expect((await card(w)).undo?.leftMs).toBe(6000);
    w.stop();
  });

  test('a press puts every file back text for text, with no passkey when the way back narrows', async () => {
    const w = await settings();
    await w.set([...RAISE, { path: 'limits.yaml', key: ['fleet', 'swapMax'], value: '4G' }]);
    await say(w, 'yes');
    expect(await w.read('limits.yaml')).toContain('40G');
    const subjectsBefore = w.subjects.length;
    expect(await press(w)).toMatchObject({ status: 200, outcome: 'undone' });
    expect(await w.read('limits.yaml')).toBe(LIMITS_TEXT);
    // The yes took one passkey and the press none: going back narrows.
    expect(w.subjects).toHaveLength(subjectsBefore);
    expect((await w.list()).some(each => each.undo !== undefined)).toBe(false);
    w.stop();
  });

  test('a way back that allows more says so before the press and asks for the passkey, bound to that press', async () => {
    const asked = stepUp();
    const w = await settings({ passkey: asked.passkey });
    asked.state.given = true;
    await w.set(LOWER);
    await say(w, 'yes');
    asked.state.given = false;
    const found = await card(w);
    expect(found.undo).toMatchObject({ kind: 'undo', passkey: true });
    expect(found.undo?.words).toContain('passkey');
    expect((await press(w)).status).toBe(403);
    expect(await w.read('limits.yaml')).toContain('10G');
    expect(w.subjects.at(-1)).toMatch(/^ferret-undo:v1:[0-9a-f]{32}$/u);
    asked.state.given = true;
    expect(await press(w)).toMatchObject({ status: 200, outcome: 'undone' });
    expect(await w.read('limits.yaml')).toBe(LIMITS_TEXT);
    w.stop();
  });

  test('a new file goes away only with the passkey: what the program says without it was never judged', async () => {
    const asked = stepUp();
    const w = await settings({ passkey: asked.passkey });
    asked.state.given = true;
    await w.set([{ path: 'voice.yaml', key: ['speed'], value: 2 }]);
    await say(w, 'yes');
    asked.state.given = false;
    expect((await card(w)).undo?.passkey).toBe(true);
    expect((await press(w)).status).toBe(403);
    expect(await w.read('voice.yaml')).toContain('speed');
    asked.state.given = true;
    expect(await press(w)).toMatchObject({ outcome: 'undone' });
    expect(await w.read('voice.yaml')).toBeFalsy();
    w.stop();
  });

  test('a file the person changed meanwhile is never written: nothing changes and the words name it', async () => {
    const w = await settings();
    await w.set(RAISE);
    await say(w, 'yes');
    const mine = '# my hand\nfleet:\n  memoryMax: 64G\n';
    await w.save('limits.yaml', mine);
    const refused = await refusal(async () => await press(w));
    expect(refused).toMatchObject({ status: 409, code: 'config_conflict' });
    expect(refused.message).toContain('limits.yaml changed since');
    expect(await w.read('limits.yaml')).toBe(mine);
    w.stop();
  });

  test('a device that may not change a file cannot put it back', async () => {
    const w = await settings({
      judge: input =>
        input.act === 'write'
          ? { allowed: false, response: errorResponse(403, 'no', 'forbidden') }
          : { allowed: true, mayLoosen: true },
    });
    await w.set(RAISE);
    await say(w, 'yes');
    expect((await press(w)).status).toBe(403);
    expect(await w.read('limits.yaml')).toContain('40G');
    w.stop();
  });

  test('a press with the etag of an older card changes nothing', async () => {
    const w = await settings();
    await w.set(RAISE);
    await say(w, 'yes');
    const { id } = await card(w);
    expect((await refusal(async () => await w.undo({ id, etag: 'x'.repeat(32), answer: 'undo' }))).code).toBe(
      'config_conflict',
    );
    expect(await w.read('limits.yaml')).toContain('40G');
    w.stop();
  });
});

describe('when the seconds are out, the old values cannot be fetched', () => {
  test('the line goes, the press is told it is over, and the state holds no text', async () => {
    const w = await settings();
    await w.set(RAISE);
    await say(w, 'yes');
    const { id, undo } = await card(w);
    const etag = undo?.etag ?? '';
    expect(JSON.stringify(await w.undoStore.load())).toContain('enough');
    await w.advance(UNDO_WINDOW_MS + 1);
    expect((await w.list()).some(each => each.undo !== undefined)).toBe(false);
    expect((await refusal(async () => await w.undo({ id, etag, answer: 'undo' }))).code).toBe('gone');
    expect(await w.undoStore.load()).toEqual({ entries: [] });
    expect(await w.read('limits.yaml')).toContain('40G');
    w.stop();
  });

  test('a harmless setting is never put back by itself', async () => {
    const w = await settings();
    await w.set(RAISE);
    await say(w, 'yes');
    await w.advance(120_000);
    expect(await w.read('limits.yaml')).toContain('40G');
    w.stop();
  });

  test('a reloaded page, or a daemon that was started again, still has the line with the seconds left', async () => {
    const w = await settings();
    await w.set(RAISE);
    await say(w, 'yes');
    await w.advance(3000);
    const again = await restarted(w);
    expect(await card(again)).toMatchObject({ phase: 'gone', undo: { kind: 'undo', leftMs: 7000 } });
    expect(await press(again)).toMatchObject({ outcome: 'undone' });
    expect(await again.read('limits.yaml')).toBe(LIMITS_TEXT);
    w.stop();
    again.stop();
  });
});

describe('what can blind the app goes back by itself, by the daemon', () => {
  test('the look goes back at ten seconds with no press, and the words say so', async () => {
    const w = await settings();
    await w.set(LOOK);
    await say(w, 'yes');
    expect(await w.read('layout.yaml')).toContain('night');
    expect((await card(w)).undo).toMatchObject({ kind: 'return', passkey: false });
    await w.advance(UNDO_WINDOW_MS - 1);
    expect(await w.read('layout.yaml')).toContain('night');
    await w.advance(2);
    expect(await w.read('layout.yaml')).toBe(LAYOUT_TEXT);
    const [after] = await w.list();
    expect(after?.says).toContain('went back by itself');
    expect(after?.undo).toBeUndefined();
    expect(w.log.lines.filter(line => line.includes('put back by itself'))).toHaveLength(1);
    expect(w.log.lines.join('\n')).not.toMatch(/night|my own|how it looks/u);
    w.stop();
  });

  test('the security log is told of the return by itself: the ask, the file, the outcome, never a value', async () => {
    const w = await settings();
    await w.set(LOOK);
    await say(w, 'yes');
    const ask = (await card(w)).id;
    expect(w.returned).toEqual([]);
    await w.advance(UNDO_WINDOW_MS + 1);
    expect(w.returned).toEqual([{ ask, names: ['layout.yaml'], outcome: 'returned' }]);
    expect(JSON.stringify(w.returned)).not.toMatch(/night|my own|how it looks/u);
    w.stop();
  });

  test('a return that could not be made is told too, and the file that stayed is named', async () => {
    const w = await settings();
    await w.set(LOOK);
    await say(w, 'yes');
    const ask = (await card(w)).id;
    await w.save('layout.yaml', '# my hand\ntheme: dusk\n');
    await w.advance(UNDO_WINDOW_MS + 1);
    expect(w.returned).toEqual([{ ask, names: ['layout.yaml'], outcome: 'stayed', stayed: ['layout.yaml'] }]);
    w.stop();
  });

  test('Keep, a harmless setting and a press leave nothing to tell by itself', async () => {
    const w = await settings();
    await w.set(LOOK);
    await say(w, 'yes');
    await press(w, 'keep');
    await w.advance(60_000);
    const h = await settings();
    await h.set(RAISE);
    await say(h, 'yes');
    await h.advance(UNDO_WINDOW_MS + 1);
    expect([w.returned, h.returned]).toEqual([[], []]);
    w.stop();
    h.stop();
  });

  test('a daemon started again after the seconds tells the security log of the return it makes then', async () => {
    const w = await settings();
    await w.set(LOOK);
    await say(w, 'yes');
    const ask = (await card(w)).id;
    const t0 = w.state.nowMs;
    w.stop();
    const late = await restarted(w, t0 + 60_000);
    await tick();
    expect(late.returned).toEqual([{ ask, names: ['layout.yaml'], outcome: 'returned' }]);
    late.stop();
  });

  /**
   * The daemon ends in the middle of putting a look back, and starts again. `line`: before the security log has its line; `word`: before the word to
   * the ferret is owed; `forgotten`: before the entry is forgotten. Whatever comes after that place never happens. The log is one file for both runs
   * and keeps one line for an ask, as Gate does.
   */
  const endsBefore = async (
    place: 'line' | 'word' | 'forgotten',
    { meanwhile, before = LAYOUT_TEXT }: { readonly meanwhile?: string; readonly before?: string | null } = {},
  ) => {
    const kept = memoryFerretUndo();
    const asks = memoryFerretAsks();
    const lines: ConfigReturnNote[] = [];
    const returnLine = async (note: ConfigReturnNote): Promise<void> => {
      if (!lines.some(line => line.ask === note.ask)) lines.push(note);
    };
    const never = new Promise<void>(() => undefined);
    let ending = false;
    const at = (here: typeof place) => ending && here === place;
    const w = await settings({
      files: before === null ? {} : { 'layout.yaml': before },
      store: { load: asks.load, save: async next => await (at('word') ? never : asks.save(next)) },
      undoStore: { load: kept.load, save: async next => await (at('forgotten') ? never : kept.save(next)) },
      returnLine: async note => await (at('line') ? never : returnLine(note)),
    });
    await w.set(LOOK);
    await say(w, 'yes');
    const ask = (await card(w)).id;
    const already = w.told.length;
    ending = true;
    await w.advance(UNDO_WINDOW_MS);
    expect((await w.read('layout.yaml')) || null).toBe(before);
    w.stop();
    if (meanwhile !== undefined) await w.save('layout.yaml', meanwhile);
    const next = await world({ defs: DEFS, fs: w.fs, store: asks, undoStore: kept, nowMs: w.state.nowMs, returnLine });
    await tick();
    next.stop();
    // The same key is the same message, however often it is sent.
    const words = new Map([...w.told.slice(already), ...next.told].map(word => [word.sendId, word.text]));
    return { ask, lines, left: await kept.load(), text: await next.read('layout.yaml'), words: [...words] };
  };

  for (const [place, name] of [
    ['line', 'its line stands'],
    ['word', 'the ferret is told'],
    ['forgotten', 'the change is forgotten'],
  ] as const)
    test(`a daemon that ends after the file went back and before ${name}: one line, of a return, and one word`, async () => {
      const { ask, lines, left, text, words } = await endsBefore(place);
      expect(lines).toEqual([{ ask, names: ['layout.yaml'], outcome: 'returned' }]);
      expect(words).toEqual([[`kernel.ferret-ask:${ask}:back`, expect.stringContaining('went back by itself')]]);
      expect(left).toEqual({ entries: [] });
      expect(text).toBe(LAYOUT_TEXT);
    });

  test('a look that had no file before and is taken away again counts as returned too', async () => {
    const { ask, lines, text } = await endsBefore('line', { before: null });
    expect(lines).toEqual([{ ask, names: ['layout.yaml'], outcome: 'returned' }]);
    expect(text).toBeFalsy();
  });

  test('a file the person changed while that daemon was not there is not called returned', async () => {
    const mine = '# my hand\ntheme: dusk\n';
    const { ask, lines, text } = await endsBefore('line', { meanwhile: mine });
    expect(lines).toEqual([{ ask, names: ['layout.yaml'], outcome: 'stayed', stayed: ['layout.yaml'] }]);
    expect(text).toBe(mine);
  });

  test('Keep ends the time: the look stays', async () => {
    const w = await settings();
    await w.set(LOOK);
    await say(w, 'yes');
    expect(await press(w, 'keep')).toMatchObject({ outcome: 'kept' });
    await w.advance(60_000);
    expect(await w.read('layout.yaml')).toContain('night');
    expect(await w.undoStore.load()).toEqual({ entries: [] });
    w.stop();
  });

  test('a daemon that stops inside the ten seconds finishes the return when it starts again, after them too', async () => {
    const w = await settings();
    await w.set(LOOK);
    await say(w, 'yes');
    const t0 = w.state.nowMs;
    w.stop();
    const inside = await restarted(w, t0 + 4000);
    expect(await inside.read('layout.yaml')).toContain('night');
    await inside.advance(6001);
    expect(await inside.read('layout.yaml')).toBe(LAYOUT_TEXT);
    inside.stop();

    const w2 = await settings();
    await w2.set(LOOK);
    await say(w2, 'yes');
    const t1 = w2.state.nowMs;
    w2.stop();
    const late = await restarted(w2, t1 + 60_000);
    await tick();
    expect(await late.read('layout.yaml')).toBe(LAYOUT_TEXT);
    late.stop();
  });

  test('a file that changed meanwhile, or a way back that would allow more, is not touched by itself', async () => {
    const w = await settings();
    await w.set(LOOK);
    await say(w, 'yes');
    const mine = '# my hand\ntheme: dusk\n';
    await w.save('layout.yaml', mine);
    await w.advance(UNDO_WINDOW_MS + 1);
    expect(await w.read('layout.yaml')).toBe(mine);
    expect(w.log.lines.some(line => line.includes('could not be put back by itself'))).toBe(true);
    w.stop();
  });
});

describe('plugins: only plugins.yaml goes back, and the words never say more', () => {
  test('layouts turned on is never put back by itself: it has not started, so nobody is blinded; Undo only', async () => {
    const w = await settings();
    const was = await w.text();
    await w.wish(['layouts'], 'on');
    await say(w, 'yes');
    expect(await w.text()).not.toBe(was);
    const found = (await w.list()).find(each => each.undo !== undefined);
    expect(found).toMatchObject({ phase: 'restart', undo: { kind: 'undo', passkey: false } });
    expect(found?.undo?.words).toContain('Nothing has started yet');
    expect(found?.undo?.words).not.toContain('by itself');
    const changed = await w.text();
    // The person pressed Restart inside the ten seconds: the plugin runs, and the file is not put back behind their back, not even after a start of the daemon.
    w.running.layouts = true;
    await w.advance(UNDO_WINDOW_MS + 1);
    expect(await w.text()).toBe(changed);
    expect(w.returned).toEqual([]);
    expect(w.told.filter(each => each.sendId.endsWith(':back'))).toEqual([]);
    w.stop();
  });

  test('turned off, going back is turning on: it asks for the passkey and never goes by itself', async () => {
    const asked = stepUp();
    const w = await settings({ passkey: asked.passkey, text: ALL_OFF.replace('layouts: off', 'layouts: on') });
    w.running.layouts = true;
    const was = await w.text();
    asked.state.given = true;
    await w.wish(['layouts'], 'off');
    await say(w, 'yes');
    asked.state.given = false;
    const found = await card(w);
    expect(found.undo).toMatchObject({ kind: 'undo', passkey: true });
    // A plugin switch is never put back by itself: the words do not promise it, and do not say it will not.
    await w.advance(UNDO_WINDOW_MS + 1);
    expect(await w.text()).not.toBe(was);
    w.stop();
  });

  test('once a plugin runs so, the put back is honest that it takes a restart too', async () => {
    const w = await settings({ text: ALL_OFF.replace('board: off', 'board: on') });
    w.running.board = true;
    await w.wish(['board'], 'off');
    await say(w, 'yes');
    expect((await card(w)).undo?.words).not.toContain('takes a restart');
    // The machine started again inside the ten seconds: the plugin is off now, so going back needs another start.
    w.running.board = false;
    const found = await card(w);
    expect(found.undo?.words).toContain('takes a restart');
    const answered = await press(w);
    expect(answered).toMatchObject({ outcome: 'undone', restartNeeded: true });
    expect(String(answered.says)).toContain('until the next restart');
    w.stop();
  });
});

describe('what is never kept', () => {
  const sources = (store = memoryFerretUndo()) => {
    const log = captureLog();
    return {
      store,
      log,
      service: ferretUndo({
        store,
        access: configAccess({ writer: () => undefined, admission: () => undefined } as never),
        writer: () => undefined,
        admission: () => undefined,
        running: () => undefined,
        nowMs: () => 0,
        after: () => () => undefined,
        changed: () => undefined,
        ended: () => undefined,
        log,
      }),
    };
  };
  const begin = (before: string) => ({
    id: 'a1',
    wish: 'settings' as const,
    names: ['Voice settings'],
    ids: [],
    ferret: WREN,
    raisedAt: '2026-12-29T18:00:00.000Z',
    files: [{ path: 'voice.yaml', existed: true, before, afterEtag: 'e1' }],
  });

  test('a before-text that looks like a secret: no Undo is offered and nothing is stored', async () => {
    const { service, store } = sources();
    // Put together here, so that no line of this file is shaped like a key.
    const name = ['api', 'Key'].join('');
    const value = ['sk', 'proj', 'Ab3dE5gH7jK9mN1pQ3sT5vX7zB9dF1hJ3lN5pR7tV9'].join('-');
    const result = await service.begin(begin(`${name}: ${value}\n`));
    expect(result.offered).toBe(false);
    expect(result.says).toContain('looks like a key');
    expect(await store.load()).toEqual({ entries: [] });
  });

  test('a text too long to keep: no Undo is offered', async () => {
    const { service, store } = sources();
    const result = await service.begin(begin(`# ${'x'.repeat(100_001)}\n`));
    expect(result.offered).toBe(false);
    expect(await store.load()).toEqual({ entries: [] });
  });
});

describe('the table of what can blind the app', () => {
  test('every entry is something a ferret may ask about, and the rest are not blinding by default', () => {
    expect(BLINDING.files.every(path => isAskedAbout(path))).toBe(true);
    expect(BLINDING.folders.every(folder => isAskedAbout(`${folder}/x.yaml`))).toBe(true);
    expect(blindingFile('layout.yaml')).toBe(true);
    expect(blindingFile('themes/night.yaml')).toBe(true);
    expect(blindingFile('layouts/a.yaml')).toBe(true);
    expect(blindingFile('themes/a/b.yaml')).toBe(false);
    for (const path of [
      'limits.yaml',
      'voice.yaml',
      'writing.yaml',
      'loops.yaml',
      'search.yaml',
      'tidy.yaml',
      'new.yaml',
    ])
      expect(blindingFile(path)).toBe(false);
  });
});

describe('the ferret is told once that what it was told was changed has gone back', () => {
  const back = (w: World) => w.told.filter(each => each.sendId.endsWith(':back'));

  test('an Undo of a setting: one word, naming the file, with no value in it', async () => {
    const w = await settings();
    await w.set(RAISE);
    await say(w, 'yes');
    expect(back(w)).toEqual([]);
    expect(await press(w)).toMatchObject({ outcome: 'undone' });
    await tick();
    const words = back(w);
    expect(words).toHaveLength(1);
    expect(words[0]?.ferret).toBe(WREN);
    expect(words[0]?.text).toContain('limits.yaml');
    expect(words[0]?.text).toContain('not in effect');
    expect(words[0]?.text).not.toMatch(/40G|20G|enough|swapMax/u);
    await w.advance(120_000);
    expect(back(w)).toHaveLength(1);
    w.stop();
  });

  test('a look that goes back by itself is told, and Keep or a harmless setting tells nothing', async () => {
    const w = await settings();
    await w.set(LOOK);
    await say(w, 'yes');
    await w.advance(UNDO_WINDOW_MS + 1);
    await tick();
    expect(back(w)).toHaveLength(1);
    expect(back(w)[0]?.text).toContain('layout.yaml went back by itself');
    expect(back(w)[0]?.text).not.toMatch(/night|day|own/u);
    const kept = await settings();
    await kept.set(LOOK);
    await say(kept, 'yes');
    await press(kept, 'keep');
    await kept.advance(60_000);
    const harmless = await settings();
    await harmless.set(RAISE);
    await say(harmless, 'yes');
    await harmless.advance(60_000);
    expect([back(kept), back(harmless)]).toEqual([[], []]);
    w.stop();
    kept.stop();
    harmless.stop();
  });

  test('a plugin put back says it will not be turned on, or that going back takes a restart once it ran', async () => {
    const before = await settings();
    await before.wish(['layouts'], 'on');
    await say(before, 'yes');
    await press(before);
    await tick();
    expect(back(before)).toHaveLength(1);
    expect(back(before)[0]?.text).toContain('will not be turned on after all');
    const ran = await settings({ text: ALL_OFF.replace('board: off', 'board: on') });
    ran.running.board = true;
    await ran.wish(['board'], 'off');
    await say(ran, 'yes');
    ran.running.board = false;
    await press(ran);
    await tick();
    expect(back(ran)[0]?.text).toContain('until the next restart');
    before.stop();
    ran.stop();
  });
});

describe('an Undo that takes the passkey is still in time while the passkey is asked for', () => {
  const back = (w: World) => w.told.filter(each => each.sendId.endsWith(':back'));
  const lowered = async () => {
    const asked = stepUp();
    const w = await settings({ passkey: asked.passkey });
    asked.state.given = true;
    await w.set(LOWER);
    await say(w, 'yes');
    asked.state.given = false;
    return { asked, w };
  };

  test('the press at six seconds, answered "passkey needed", holds the line past the ten', async () => {
    const { asked, w } = await lowered();
    await w.advance(6000);
    const { id, undo } = await card(w);
    const first = await w.undo({ id, etag: undo?.etag ?? '', answer: 'undo' });
    expect(first.status).toBe(403);
    await w.advance(5000);
    // The page reads the list anew meanwhile: the line is still there, with no seconds left.
    expect(await card(w)).toMatchObject({ undo: { leftMs: 0, passkey: true } });
    asked.state.given = true;
    const second = await w.undo({ id, etag: undo?.etag ?? '', answer: 'undo' });
    expect(JSON.parse(second.body)).toMatchObject({ outcome: 'undone' });
    expect(await w.read('limits.yaml')).toBe(LIMITS_TEXT);
    expect(back(w)).toHaveLength(1);
    w.stop();
  });

  test('with no second press the hold ends in a minute, and then the old values cannot be fetched', async () => {
    const { w } = await lowered();
    await w.advance(6000);
    const { id, undo } = await card(w);
    await w.undo({ id, etag: undo?.etag ?? '', answer: 'undo' });
    await w.advance(55_000);
    expect((await w.list()).some(each => each.undo !== undefined)).toBe(true);
    await w.advance(6000);
    expect((await w.list()).some(each => each.undo !== undefined)).toBe(false);
    expect(await w.undoStore.load()).toEqual({ entries: [] });
    expect((await refusal(async () => await w.undo({ id, etag: undo?.etag ?? '', answer: 'undo' }))).code).toBe('gone');
    expect(await w.read('limits.yaml')).toContain('10G');
    w.stop();
  });

  test('a press that was never answered "passkey needed" holds nothing: after the ten seconds it is over', async () => {
    const { w } = await lowered();
    const { id, undo } = await card(w);
    await w.advance(UNDO_WINDOW_MS + 1);
    expect((await refusal(async () => await w.undo({ id, etag: undo?.etag ?? '', answer: 'undo' }))).code).toBe('gone');
    w.stop();
  });
});

describe('the yes goes on whatever happens to the Undo', () => {
  test('a state that cannot be saved offers no Undo, and the yes is allowed and the row is not stuck', async () => {
    const broken = {
      load: async () => ({ entries: [] }),
      save: async () => {
        throw new Error('disk full');
      },
    };
    const w = await settings({ undoStore: broken as never });
    await w.set(RAISE);
    const answered = await say(w, 'yes');
    expect(answered).toMatchObject({ outcome: 'allowed' });
    expect(await w.read('limits.yaml')).toContain('40G');
    const [after] = await w.list();
    expect(after).toMatchObject({ phase: 'gone' });
    expect(after?.undo).toBeUndefined();
    expect(w.log.lines.join('\n')).not.toMatch(/40G|enough/u);
    expect(w.told.some(each => each.text.includes('as you asked'))).toBe(true);
    w.stop();
  });
});
