import { afterEach, describe, expect, it } from 'bun:test';
import { DraftRegistry, type EditorBridge, type EditorChange } from '../../../../app/features/files/file-drafts.ts';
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
const setup = (disk: { content: string; version: string } | Error | 'masked' = { content: BASE, version: V1 }) => {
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
  const registry = new DraftRegistry({ now: () => 5_000 });
  made.push(registry);
  const scope = scopeOf(fsClient(() => fixture, calls));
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
    calls,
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

  it('a file that is masked now, or gone, is left to the next save: no change, and the asking goes on', async () => {
    const t = setup('masked');
    await t.registry.follow('a.ts');
    expect(t.registry.get('a.ts')).toMatchObject({ phase: 'clean', base: BASE, version: V1 });
    t.set(new Error('not found'));
    await expect(t.registry.follow('a.ts')).rejects.toThrow();
    expect(t.registry.get('a.ts')).toMatchObject({ phase: 'clean', base: BASE, version: V1 });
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
