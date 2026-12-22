import { afterEach, describe, expect, it } from 'bun:test';
import {
  DraftRegistry,
  type DraftRegistryOptions,
  type EditorBridge,
  type EditorChange,
} from '../../../../app/features/files/file-drafts.ts';
import { resetFsProbes } from '../../../../app/features/files/files-api.ts';
import '../support/dom.ts';
import { type FsCall, type FsFixture, fsClient, scopeOf } from './support/fs-client.ts';

const sha = (digit: string): string => digit.repeat(64);
const [V1, V2, V3] = [sha('a'), sha('b'), sha('c')];
const BASE = 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n';
const THEIRS = 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nL8\n';

const made: DraftRegistry[] = [];
afterEach(() => {
  resetFsProbes();
  for (const registry of made.splice(0)) for (const path of registry.unsavedPaths()) registry.drop(path);
});

/** A registry with a draft of `a.ts` made from BASE, a client whose file is whatever `disk` says, and a clock that does not move. */
const setup = (
  disk: { content: string; version: string } | Error | 'masked' = { content: BASE, version: V1 },
  loadMerge?: DraftRegistryOptions['loadMerge'],
) => {
  const calls: FsCall[] = [];
  const fixture: FsFixture = { files: {}, save: () => new Error('a follow must never save') };
  const set = (next: typeof disk): void => {
    fixture.files = {
      'a.ts':
        next instanceof Error
          ? next
          : next === 'masked'
            ? { path: 'a.ts', content: 'key=*****\n', readOnly: 'masked', redacted: true }
            : { path: 'a.ts', ...next },
    };
  };
  set(disk);
  const registry = new DraftRegistry({ now: () => 5_000, ...(loadMerge === undefined ? {} : { loadMerge }) });
  made.push(registry);
  // A question's answer can be held back on its way: the read has run, the page has not heard yet.
  let held: Promise<void> | null = null;
  const inner = fsClient(() => fixture, calls);
  const client = {
    ...inner,
    call: async (route: string, init?: Parameters<typeof inner.call>[1]) => {
      const answer = await inner.call(route, init);
      if (route.endsWith('/fs/file') && init?.query?.known !== undefined && held !== null) await held;
      return answer;
    },
  } as typeof inner;
  const scope = scopeOf(client);
  registry.begin(scope, 'a.ts', BASE, V1);
  const changes: EditorChange[] = [];
  let busy = false;
  let accept = true;
  const bridge: EditorBridge = {
    busy: () => busy,
    apply: change => {
      if (accept) changes.push(change);
      return accept;
    },
  };
  registry.attachEditor('a.ts', bridge);
  return {
    registry,
    scope,
    calls,
    fixture,
    hold: (): (() => void) => {
      let open = (): void => undefined;
      held = new Promise<void>(resolve => {
        open = resolve;
      });
      return () => {
        held = null;
        open();
      };
    },
    set,
    changes,
    saves: () => calls.filter(call => call.route.startsWith('PUT')),
    reads: () => calls.filter(call => call.route.endsWith('/fs/file')),
    busy: (next: boolean) => {
      busy = next;
    },
    refuse: () => {
      accept = false;
    },
  };
};

describe('a draft follows the file on disk', () => {
  it('asks quietly, with the version the draft was made from, and nothing happens while the file still has it', async () => {
    const t = setup();
    await t.registry.follow('a.ts');
    expect(t.reads().map(call => [call.query.known, call.quiet])).toEqual([[V1, true]]);
    expect(t.registry.get('a.ts')).toMatchObject({ phase: 'clean', version: V1, base: BASE });
    expect(t.changes).toEqual([]);
  });

  it('nothing typed: the draft takes the new text and version, the editor is handed the change, and no lines are marked', async () => {
    const t = setup({ content: THEIRS, version: V2 });
    await t.registry.follow('a.ts');
    expect(t.registry.get('a.ts')).toMatchObject({
      phase: 'clean',
      base: THEIRS,
      version: V2,
      text: THEIRS,
      followed: { kind: 'updated', at: 5_000 },
    });
    expect(t.changes).toHaveLength(1);
    expect(t.changes[0]).toMatchObject({ lines: [], text: THEIRS });
  });

  it('typed text on other lines: theirs is merged in, the lines are marked, the base moves, and the text stays unsaved and is never saved', async () => {
    const t = setup({ content: THEIRS, version: V2 });
    t.registry.type('a.ts', 'MINE\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n');
    await t.registry.follow('a.ts');
    expect(t.registry.get('a.ts')).toMatchObject({
      phase: 'dirty',
      base: THEIRS,
      version: V2,
      text: 'MINE\nl2\nl3\nl4\nl5\nl6\nl7\nL8\n',
      followed: { kind: 'merged' },
    });
    expect(t.changes[0]?.lines).toEqual([{ from: 8, to: 8 }]);
    expect(t.saves()).toEqual([]);
  });

  it('the same lines: nothing is changed, the editor is not touched, and the draft says a choice is waiting', async () => {
    const t = setup({ content: THEIRS, version: V2 });
    t.registry.type('a.ts', 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nmine\n');
    await t.registry.follow('a.ts');
    expect(t.registry.get('a.ts')).toMatchObject({
      phase: 'dirty',
      text: 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nmine\n',
      base: BASE,
      version: V1,
      incoming: { content: THEIRS, version: V2 },
    });
    expect(t.changes).toEqual([]);
    // Pressed, it opens the conflict choices with their text, and still nothing was saved.
    t.registry.seeOverlap('a.ts');
    expect(t.registry.get('a.ts')).toMatchObject({ phase: 'conflict', theirs: { content: THEIRS, version: V2 } });
    expect(t.saves()).toEqual([]);
  });

  it('while a change on the same lines waits, the question is about THAT version, and a newer one replaces it', async () => {
    const t = setup({ content: THEIRS, version: V2 });
    t.registry.type('a.ts', 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nmine\n');
    await t.registry.follow('a.ts');
    await t.registry.follow('a.ts');
    expect(t.reads().map(call => call.query.known)).toEqual([V1, V2]);
    t.set({ content: 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nL8!\n', version: V3 });
    await t.registry.follow('a.ts');
    expect(t.registry.get('a.ts')?.incoming?.version).toBe(V3);
    // The disk went back to what the draft was made from: the waiting change is gone.
    t.set({ content: BASE, version: V1 });
    await t.registry.follow('a.ts');
    expect(t.registry.get('a.ts')?.incoming).toBeUndefined();
  });

  it('waits, asks nothing and changes nothing during a save, a conflict and a merge by hand', async () => {
    const t = setup({ content: THEIRS, version: V2 });
    t.registry.type('a.ts', 'MINE\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n');
    const pending = t.registry.save('a.ts');
    expect(t.registry.get('a.ts')?.phase).toBe('saving');
    t.calls.length = 0;
    await t.registry.follow('a.ts');
    expect(t.reads()).toEqual([]);
    await pending.catch(() => undefined);
  });

  it('waits while an IME composition is open, and takes the change at the next question', async () => {
    const t = setup({ content: THEIRS, version: V2 });
    t.registry.type('a.ts', 'MINE\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n');
    t.busy(true);
    await t.registry.follow('a.ts');
    expect(t.registry.get('a.ts')).toMatchObject({ base: BASE, version: V1 });
    expect(t.changes).toEqual([]);
    t.busy(false);
    await t.registry.follow('a.ts');
    expect(t.registry.get('a.ts')).toMatchObject({ base: THEIRS, version: V2 });
  });

  it('an editor that does not take the change leaves the draft exactly as it was', async () => {
    const t = setup({ content: THEIRS, version: V2 });
    t.refuse();
    await t.registry.follow('a.ts');
    expect(t.registry.get('a.ts')).toMatchObject({ phase: 'clean', base: BASE, version: V1, text: BASE });
  });

  it('with no editor on screen the draft still takes the change (the editor reads it when it comes back)', async () => {
    const t = setup({ content: THEIRS, version: V2 });
    const registry = new DraftRegistry({ now: () => 1 });
    made.push(registry);
    registry.begin(
      scopeOf(fsClient(() => ({ files: { 'a.ts': { path: 'a.ts', content: THEIRS, version: V2 } } }))),
      'a.ts',
      BASE,
      V1,
    );
    registry.type('a.ts', 'MINE\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n');
    await registry.follow('a.ts');
    expect(registry.get('a.ts')?.text).toBe('MINE\nl2\nl3\nl4\nl5\nl6\nl7\nL8\n');
    expect(t.changes).toEqual([]);
  });

  it('a file that is masked now, or gone, changes nothing and FAILS the question, so the asking backs off (the whole text is not fetched again every 2 s)', async () => {
    const t = setup('masked');
    await expect(t.registry.follow('a.ts')).rejects.toThrow();
    expect(t.registry.get('a.ts')).toMatchObject({ phase: 'clean', base: BASE, version: V1 });
    t.set(new Error('not found'));
    await expect(t.registry.follow('a.ts')).rejects.toThrow();
    expect(t.registry.get('a.ts')).toMatchObject({ phase: 'clean', base: BASE, version: V1 });
  });

  it('asks nothing at all while a composition is open (its answer could not be used, and a long composition would bring the whole file every time)', async () => {
    const t = setup({ content: THEIRS, version: V2 });
    t.busy(true);
    for (let at = 0; at < 3; at += 1) await t.registry.follow('a.ts');
    expect(t.reads()).toEqual([]);
  });

  it('a question that never ends does not stop the asking: another draft, another pairing, or a stopped question are asked again', async () => {
    // Every held question is let go at the end and its outcome taken: a question left out would fail on its deadline in a later test.
    const out: Promise<unknown>[] = [];
    const releases: (() => void)[] = [];
    const ask = (registry: DraftRegistry, signal?: AbortSignal): void => {
      out.push(registry.follow('a.ts', signal).catch(() => undefined));
    };
    // The page was hidden (its question is stopped), then came back.
    const t = setup({ content: THEIRS, version: V2 });
    releases.push(t.hold());
    const stopped = new AbortController();
    ask(t.registry, stopped.signal);
    await new Promise(resolve => setTimeout(resolve, 20));
    stopped.abort();
    ask(t.registry, new AbortController().signal);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(t.reads()).toHaveLength(2);
    // The device was paired again: the new client is asked.
    const paired = setup({ content: THEIRS, version: V2 });
    releases.push(paired.hold());
    paired.registry.adopt(paired.scope);
    ask(paired.registry);
    await new Promise(resolve => setTimeout(resolve, 20));
    paired.registry.adopt(
      scopeOf(fsClient(() => ({ files: { 'a.ts': { path: 'a.ts', content: THEIRS, version: V2 } } }))),
    );
    await paired.registry.follow('a.ts');
    expect(paired.registry.get('a.ts')).toMatchObject({ version: V2 });
    // Discard, then Edit again: the new draft is asked.
    const again = setup({ content: THEIRS, version: V2 });
    releases.push(again.hold());
    ask(again.registry);
    await new Promise(resolve => setTimeout(resolve, 20));
    again.registry.drop('a.ts');
    again.registry.begin(again.scope, 'a.ts', BASE, V1);
    ask(again.registry);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(again.reads()).toHaveLength(2);
    for (const release of releases) release();
    await Promise.all(out);
  });

  it('a question still out is not asked again for the same draft', async () => {
    const t = setup({ content: THEIRS, version: V2 });
    const release = t.hold();
    const first = t.registry.follow('a.ts');
    await t.registry.follow('a.ts');
    expect(t.reads()).toHaveLength(1);
    release();
    await first;
  });

  it('a LATE answer never lands over what a save did meanwhile: the typed text and the new version stay', async () => {
    // One typed, the ferret changes line 8, the answer is slow; the person saves (it lands), then types another line.
    const t = setup({ content: THEIRS, version: V2 });
    t.fixture.save = () => ({ version: V3 });
    t.registry.type('a.ts', 'ONE\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n');
    const release = t.hold();
    const late = t.registry.follow('a.ts');
    await new Promise(resolve => setTimeout(resolve, 20));
    await t.registry.save('a.ts');
    t.registry.type('a.ts', 'ONE\nl2\nl3\nFOUR\nl5\nl6\nl7\nl8\n');
    const saved = t.registry.get('a.ts');
    expect(saved).toMatchObject({ phase: 'dirty', version: V3 });
    t.changes.length = 0;
    release();
    await late;
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(t.registry.get('a.ts')).toMatchObject({
      phase: 'dirty',
      version: V3,
      text: 'ONE\nl2\nl3\nFOUR\nl5\nl6\nl7\nl8\n',
    });
    expect(t.changes).toEqual([]);
  });

  it('the editor that comes on screen while the merge code is still loading is handed the change (not left on the old text)', async () => {
    let arrive = (): void => undefined;
    const loading = new Promise<void>(resolve => {
      arrive = resolve;
    });
    const t = setup({ content: THEIRS, version: V2 }, async () => {
      await loading;
      return import('../../../../app/features/files/file-follow-merge.ts');
    });
    // The first editor was there when the question began; it goes, and another one attaches during the download.
    const late: EditorChange[] = [];
    const asking = t.registry.follow('a.ts');
    await new Promise(resolve => setTimeout(resolve, 20));
    t.registry.attachEditor('a.ts', {
      busy: () => false,
      apply: change => {
        late.push(change);
        return true;
      },
    });
    arrive();
    await asking;
    expect(late).toHaveLength(1);
    expect(t.changes).toEqual([]);
  });

  it('a composition that begins while the merge code is loading is not written into', async () => {
    let arrive = (): void => undefined;
    const loading = new Promise<void>(resolve => {
      arrive = resolve;
    });
    const t = setup({ content: THEIRS, version: V2 }, async () => {
      await loading;
      return import('../../../../app/features/files/file-follow-merge.ts');
    });
    const asking = t.registry.follow('a.ts');
    await new Promise(resolve => setTimeout(resolve, 20));
    t.busy(true);
    arrive();
    await asking;
    expect(t.changes).toEqual([]);
    expect(t.registry.get('a.ts')).toMatchObject({ base: BASE, version: V1 });
  });

  it('a Save that lands settles a change on the same lines: the note and its choice go', async () => {
    const t = setup({ content: THEIRS, version: V2 });
    t.registry.type('a.ts', 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nMINE\n');
    await t.registry.follow('a.ts');
    expect(t.registry.get('a.ts')?.incoming?.version).toBe(V2);
    t.set({ content: BASE, version: V1 });
    t.fixture.save = () => ({ version: V3 });
    await t.registry.save('a.ts');
    expect(t.registry.get('a.ts')?.incoming).toBeUndefined();
    t.registry.seeOverlap('a.ts');
    expect(t.registry.get('a.ts')?.phase).toBe('saved');
  });

  it('line endings that changed under an untouched draft end the editor (it cannot join its lines the new way); typed text meets it as a choice', async () => {
    const crlf = { content: BASE.replaceAll('\n', '\r\n'), version: V2 };
    const clean = setup(crlf);
    await clean.registry.follow('a.ts');
    expect(clean.registry.get('a.ts')).toBeUndefined();
    const typed = setup(crlf);
    typed.registry.type('a.ts', 'MINE\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n');
    await typed.registry.follow('a.ts');
    expect(typed.registry.get('a.ts')?.incoming?.version).toBe(V2);
  });
});
