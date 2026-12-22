import { afterEach, describe, expect, it } from 'bun:test';
import { DaemonCallError, type DraftDoor, type DraftRow } from '@ferretry/app';
import { noteClientDrafts } from '@ferretry/app/testing';
import { DraftRegistry } from '../../../../app/features/files/file-drafts.ts';
import { resetFsProbes } from '../../../../app/features/files/files-api.ts';
import '../support/dom.ts';
import { type FsFixture, fsClient, scopeOf } from './support/fs-client.ts';

/**
 * THE DEVICE'S COPY OF A DRAFT, from the registry's side: what it writes and when, what it deletes, and what a restore does with
 * the answer of the machine. The door is a map here (the sealed one is `held-drafts.test.ts` in the app package).
 */

const V1 = 'a'.repeat(64);
const V2 = 'b'.repeat(64);
const WAIT = 25;

class MapDoor implements DraftDoor {
  rows = new Map<string, DraftRow>();
  writes = 0;
  refuse = false;
  slow = false;
  throwing = false;
  constructor(readonly index = new Map<string, DraftRow>()) {}
  /** The door's contract: operations run one after another, in the order asked (the sealed door's own test proves it). */
  #chain: Promise<unknown> = Promise.resolve();
  #ordered<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#chain.then(work, work);
    this.#chain = next.catch(() => undefined);
    return next;
  }
  keep(ferret: string, path: string, row: DraftRow): Promise<boolean> {
    return this.#ordered(async () => {
      if (this.throwing) throw new Error('storage exploded');
      if (this.slow) await new Promise(resolve => setTimeout(resolve, 10));
      if (this.refuse) return false;
      this.writes += 1;
      this.rows.set(`${ferret}\n${path}`, row);
      return true;
    });
  }
  async read(ferret: string, path: string): Promise<DraftRow | undefined> {
    return this.rows.get(`${ferret}\n${path}`);
  }
  async paths(ferret: string): Promise<readonly string[]> {
    return [...this.rows.keys()].filter(key => key.startsWith(`${ferret}\n`)).map(key => key.slice(ferret.length + 1));
  }
  delete(ferret: string, path: string): Promise<void> {
    return this.#ordered(async () => void this.rows.delete(`${ferret}\n${path}`));
  }
  row(path: string): DraftRow | undefined {
    return this.rows.get(`work\n${path}`);
  }
}

const made: DraftRegistry[] = [];
const later = (ms = WAIT) => new Promise(resolve => setTimeout(resolve, ms));

const setup = (files: FsFixture['files'] = { 'a.ts': { path: 'a.ts', content: 'one\n', version: V1 } }) => {
  const fixture: FsFixture = {
    files,
    save: input => {
      fixture.files = { ...fixture.files, [input.path]: { path: input.path, content: input.content, version: V2 } };
      return { version: V2 };
    },
  };
  const door = new MapDoor();
  const client = fsClient(() => fixture);
  noteClientDrafts(client, door);
  const registry = new DraftRegistry({ keepAfterMs: 5 });
  made.push(registry);
  const scope = scopeOf(client, 'work');
  registry.adopt(scope);
  return { registry, door, fixture, scope };
};

afterEach(() => {
  resetFsProbes();
  for (const registry of made.splice(0)) for (const path of registry.unsavedPaths()) registry.drop(path);
});

describe('writing the device’s copy', () => {
  it('writes once typing stops, never while the draft equals the file, and never before', async () => {
    const { registry, door, scope } = setup();
    registry.begin(scope, 'a.ts', 'one\n', V1);
    await later();
    expect(door.writes).toBe(0);
    registry.type('a.ts', 'one\ntwo\n');
    expect(door.writes).toBe(0);
    await later();
    expect(door.row('a.ts')).toMatchObject({ baseVersion: V1, baseText: 'one\n', text: 'one\ntwo\n' });
    expect(door.row('a.ts')?.at).toBeGreaterThan(0);
  });

  it('writes at once when the page is hidden', async () => {
    const { registry, door, scope } = setup();
    const slow = new DraftRegistry({ keepAfterMs: 60_000 });
    made.push(slow);
    slow.adopt(scope);
    slow.begin(scope, 'a.ts', 'one\n', V1);
    slow.type('a.ts', 'typed\n');
    expect(door.writes).toBe(0);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      await later(5);
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    }
    expect(door.row('a.ts')?.text).toBe('typed\n');
    void registry;
  });

  it('writes at once on pagehide', async () => {
    const { door, scope } = setup();
    const slow = new DraftRegistry({ keepAfterMs: 60_000 });
    made.push(slow);
    slow.adopt(scope);
    slow.begin(scope, 'a.ts', 'one\n', V1);
    slow.type('a.ts', 'typed\n');
    window.dispatchEvent(new Event('pagehide'));
    await later(5);
    expect(door.row('a.ts')?.text).toBe('typed\n');
  });

  it('deletes it when the text equals the file again', async () => {
    const { registry, door, scope } = setup();
    registry.begin(scope, 'a.ts', 'one\n', V1);
    registry.type('a.ts', 'x\n');
    await later();
    expect(door.row('a.ts')).toBeDefined();
    registry.type('a.ts', 'one\n');
    await later();
    expect(door.row('a.ts')).toBeUndefined();
  });

  it('deletes it when the draft is saved, and keeps what was typed while the save was on its way', async () => {
    const { registry, door, scope } = setup();
    registry.begin(scope, 'a.ts', 'one\n', V1);
    registry.type('a.ts', 'two\n');
    await later();
    await registry.save('a.ts');
    await later();
    expect(door.row('a.ts')).toBeUndefined();
  });

  it('deletes it on Discard and on Use theirs', async () => {
    const first = setup();
    first.registry.begin(first.scope, 'a.ts', 'one\n', V1);
    first.registry.type('a.ts', 'mine\n');
    await later();
    first.registry.drop('a.ts');
    await later();
    expect(first.door.row('a.ts')).toBeUndefined();

    const second = setup();
    second.fixture.save = () =>
      new DaemonCallError(409, 'changed', 'changed', { current: { content: 'theirs\n', version: V2 } });
    second.registry.begin(second.scope, 'a.ts', 'one\n', V1);
    second.registry.type('a.ts', 'mine\n');
    await second.registry.save('a.ts');
    await later();
    expect(second.door.row('a.ts')).toMatchObject({ text: 'mine\n', baseVersion: V1 });
    second.registry.keepTheirs('a.ts');
    await later();
    expect(second.door.row('a.ts')).toBeUndefined();
  });

  it('never lets a write that was waiting bring back a draft that was dropped', async () => {
    const { registry, door, scope } = setup();
    door.slow = true;
    registry.begin(scope, 'a.ts', 'one\n', V1);
    registry.type('a.ts', 'mine\n');
    await later(8); // the write is on its way (it takes 10 ms to land)
    registry.drop('a.ts');
    await later(40);
    expect(door.row('a.ts')).toBeUndefined();
    // And one still waiting for typing to stop is cancelled by the drop.
    const waiting = new DraftRegistry({ keepAfterMs: 20 });
    made.push(waiting);
    waiting.adopt(scope);
    waiting.begin(scope, 'b.ts', 'x', V1);
    waiting.type('b.ts', 'y');
    waiting.drop('b.ts');
    await later(40);
    expect(door.row('b.ts')).toBeUndefined();
  });

  it('says the draft lives only while the page is open when the device cannot keep it, and typing goes on', async () => {
    const { registry, door, scope } = setup();
    door.refuse = true;
    registry.begin(scope, 'a.ts', 'one\n', V1);
    registry.type('a.ts', 'mine\n');
    await later();
    expect(registry.snapshot().unkept.has('a.ts')).toBe(true);
    registry.type('a.ts', 'mine more\n');
    expect(registry.get('a.ts')?.text).toBe('mine more\n');
    door.refuse = false;
    registry.type('a.ts', 'mine again\n');
    await later();
    expect(registry.snapshot().unkept.has('a.ts')).toBe(false);
  });

  it('storage that throws leaves typing alone', async () => {
    const { registry, door, scope } = setup();
    door.throwing = true;
    registry.begin(scope, 'a.ts', 'one\n', V1);
    expect(() => registry.type('a.ts', 'mine\n')).not.toThrow();
    await later();
    expect(registry.get('a.ts')?.text).toBe('mine\n');
    expect(registry.snapshot().unkept.has('a.ts')).toBe(true);
  });
});

const kept = (door: MapDoor, path = 'a.ts', row: Partial<DraftRow> = {}) =>
  door.rows.set(`work\n${path}`, { baseVersion: V1, baseText: 'one\n', text: 'one\ntwo\n', at: 1_000, ...row });

describe('restoring it', () => {
  it('reads the file first, and offers the typed text unsaved when the version is the same', async () => {
    const { registry, door } = setup();
    kept(door);
    expect(registry.snapshot().offers.size).toBe(0);
    await registry.recover();
    const offer = registry.offer('a.ts');
    expect(offer?.state).toMatchObject({ phase: 'dirty', text: 'one\ntwo\n', base: 'one\n', version: V1 });
    expect(offer?.at).toBe(1_000);
    registry.continueEditing('a.ts');
    expect(registry.get('a.ts')?.text).toBe('one\ntwo\n');
    expect(registry.offer('a.ts')).toBeUndefined();
  });

  it('after a change on the machine it is the conflict view, with the file as it is now', async () => {
    const { registry, door, fixture } = setup();
    fixture.files = { 'a.ts': { path: 'a.ts', content: 'theirs\n', version: V2 } };
    kept(door);
    await registry.recover();
    expect(registry.offer('a.ts')?.state).toMatchObject({
      phase: 'conflict',
      text: 'one\ntwo\n',
      theirs: { content: 'theirs\n', version: V2 },
    });
  });

  it('a file gone from the machine comes back with the deleted words (the text is kept)', async () => {
    const { registry, door, fixture } = setup();
    fixture.files = { 'a.ts': new DaemonCallError(404, 'not_found', 'no such file') };
    kept(door);
    await registry.recover();
    expect(registry.offer('a.ts')?.state).toMatchObject({ phase: 'gone', text: 'one\ntwo\n' });
  });

  it('a file whose disk text is exactly what was typed is already saved: the row goes, nothing is offered', async () => {
    const { registry, door, fixture } = setup();
    fixture.files = { 'a.ts': { path: 'a.ts', content: 'one\ntwo\n', version: V2 } };
    kept(door);
    await registry.recover();
    expect(registry.snapshot().offers.size).toBe(0);
    expect(door.row('a.ts')).toBeUndefined();
    expect(registry.snapshot().removed).toEqual([]);
  });

  it.each([
    ['403 for this device', () => new DaemonCallError(403, 'grant_device_not_granted', 'no')],
    ['403 for this file', () => new DaemonCallError(403, 'denied', 'denied')],
  ])('%s deletes the row, shows nothing of it and says so in one line', async (_name, failure) => {
    const { registry, door, fixture } = setup();
    fixture.files = { 'a.ts': failure() };
    kept(door);
    await registry.recover();
    const snapshot = registry.snapshot();
    expect(snapshot.offers.size).toBe(0);
    expect(door.row('a.ts')).toBeUndefined();
    expect(snapshot.removed).toHaveLength(1);
    expect(snapshot.removed[0]).toContain('may no longer read');
    expect(snapshot.removed[0]).not.toContain('two');
  });

  it('a file that is masked now deletes the row and shows nothing of it', async () => {
    const { registry, door, fixture } = setup();
    fixture.files = { 'a.ts': { path: 'a.ts', content: 'one\n', redacted: true, readOnly: 'masked' } };
    kept(door);
    await registry.recover();
    expect(registry.snapshot().offers.size).toBe(0);
    expect(door.row('a.ts')).toBeUndefined();
    expect(registry.snapshot().removed[0]).toContain('may no longer read');
  });

  it.each([
    ['offline', () => new TypeError('Failed to fetch')],
    ['locked (401)', () => new DaemonCallError(401, 'unlock_required', 'locked')],
    ['a passkey step-up', () => new DaemonCallError(403, 'grant_step_up_required', 'passkey')],
    ['the daemon failing', () => new DaemonCallError(503, 'plugin_unavailable', 'later')],
  ])('%s keeps the row and shows nothing of it until the machine has answered', async (_name, failure) => {
    const { registry, door, fixture } = setup();
    fixture.files = { 'a.ts': failure() };
    kept(door);
    await registry.recover();
    expect(registry.snapshot().offers.size).toBe(0);
    expect(registry.snapshot().removed).toEqual([]);
    expect(door.row('a.ts')?.text).toBe('one\ntwo\n');
    // The machine answers later: it is offered then.
    fixture.files = { 'a.ts': { path: 'a.ts', content: 'one\n', version: V1 } };
    await registry.recover();
    expect(registry.offer('a.ts')?.state.phase).toBe('dirty');
  });

  it('closing the file of an offer nobody chose yet leaves the kept draft alone', async () => {
    const { registry, door } = setup();
    kept(door);
    await registry.recover();
    registry.drop('a.ts');
    await later(5);
    expect(door.row('a.ts')?.text).toBe('one\ntwo\n');
    expect(registry.offer('a.ts')).toBeDefined();
  });

  it('Discard on an offer deletes the row', async () => {
    const { registry, door } = setup();
    kept(door);
    await registry.recover();
    registry.discardOffer('a.ts');
    await later(5);
    expect(registry.snapshot().offers.size).toBe(0);
    expect(door.row('a.ts')).toBeUndefined();
  });

  it('another ferret’s draft is never offered', async () => {
    const { registry, door } = setup();
    door.rows.set('other\na.ts', { baseVersion: V1, baseText: 'one\n', text: 'theirs', at: 1 });
    await registry.recover();
    expect(registry.snapshot().offers.size).toBe(0);
  });

  it('does nothing where the shell made no door', async () => {
    const registry = new DraftRegistry({ keepAfterMs: 5 });
    made.push(registry);
    const scope = scopeOf(
      fsClient(() => ({})),
      'work',
    );
    registry.adopt(scope);
    registry.begin(scope, 'a.ts', 'one\n', V1);
    registry.type('a.ts', 'x');
    await registry.recover();
    expect(registry.snapshot().unkept.size).toBe(0);
    expect(registry.snapshot().offers.size).toBe(0);
  });
});

const FILE_OK = { 'a.ts': { path: 'a.ts', content: 'one\n', version: V1 } };

/** The review of PR 4243: each case is a way typed text was lost or shown without asking. */
describe('Edit never starts over a draft the device holds', () => {
  const failing = () => ({ 'a.ts': new DaemonCallError(503, 'plugin_unavailable', 'later') });

  it('after a restore that failed once, Edit asks the machine again and continues the kept draft', async () => {
    const { registry, door, fixture } = setup();
    fixture.files = failing();
    kept(door);
    await registry.recover();
    expect(registry.snapshot().offers.size).toBe(0);
    fixture.files = FILE_OK;
    expect(await registry.prepareEdit('a.ts')).toBe('offered');
    registry.continueEditing('a.ts');
    expect(registry.get('a.ts')?.text).toBe('one\ntwo\n');
    expect(door.row('a.ts')?.text).toBe('one\ntwo\n');
  });

  it('when the machine still does not answer, Edit begins nothing and the row stays', async () => {
    const { registry, door, fixture } = setup();
    fixture.files = failing();
    kept(door);
    await registry.recover();
    expect(await registry.prepareEdit('a.ts')).toBe('unsure');
    expect(registry.get('a.ts')).toBeUndefined();
    expect(door.row('a.ts')?.text).toBe('one\ntwo\n');
  });

  it('a draft begun anyway (Edit + Done, or one key) neither deletes nor overwrites the unanswered row, and says it is not kept', async () => {
    const { registry, door, fixture, scope } = setup();
    fixture.files = failing();
    kept(door);
    await registry.recover();
    registry.begin(scope, 'a.ts', 'one\n', V1);
    registry.drop('a.ts');
    await later();
    expect(door.row('a.ts')?.text).toBe('one\ntwo\n');
    registry.begin(scope, 'a.ts', 'one\n', V1);
    registry.type('a.ts', 'one\nx');
    await later();
    expect(door.row('a.ts')?.text).toBe('one\ntwo\n');
    expect(registry.snapshot().unkept.has('a.ts')).toBe(true);
  });

  it('Edit pressed while the restore’s own read is still on its way is offered the draft', async () => {
    const { registry, door, scope } = setup();
    kept(door);
    const call = scope.client.call.bind(scope.client);
    let release = (): void => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let first = true;
    (scope.client as { call: typeof call }).call = async (route, init) => {
      if (first && route.endsWith('/fs/file')) {
        first = false;
        await gate;
      }
      return call(route, init);
    };
    const recovering = registry.recover();
    await later(5);
    expect(await registry.prepareEdit('a.ts')).toBe('offered');
    release();
    await recovering;
    registry.continueEditing('a.ts');
    registry.type('a.ts', 'one\ntwo\nmore');
    await later();
    expect(door.row('a.ts')?.text).toBe('one\ntwo\nmore');
  });

  it('a second tab that opens and closes the same file without typing leaves the first tab’s copy alone', async () => {
    const first = setup();
    const secondRegistry = new DraftRegistry({ keepAfterMs: 5 });
    made.push(secondRegistry);
    const client = fsClient(() => first.fixture);
    noteClientDrafts(client, first.door);
    const scope = scopeOf(client, 'work');
    secondRegistry.adopt(scope);
    first.registry.begin(first.scope, 'a.ts', 'one\n', V1);
    first.registry.type('a.ts', 'typed in A\n');
    await later();
    secondRegistry.begin(scope, 'a.ts', 'one\n', V1);
    secondRegistry.drop('a.ts');
    await later();
    expect(first.door.row('a.ts')?.text).toBe('typed in A\n');
  });
});

describe('a file the device may read but the editor cannot edit now', () => {
  it.each([
    ['mixed line endings', { path: 'a.ts', content: 'a\r\nb\n', version: V2 }],
    ['over 1 MB', { path: 'a.ts', tooLarge: true, readOnly: 'too-large' as const }],
    ['a hard link', { path: 'a.ts', content: 'one\n', readOnly: 'linked' as const }],
    ['not text', { path: 'a.ts', binary: true, readOnly: 'not-text' as const }],
  ])('%s keeps the text, as a refusal, and the row', async (_name, file) => {
    const { registry, door, fixture } = setup();
    fixture.files = { 'a.ts': file };
    kept(door);
    await registry.recover();
    expect(registry.snapshot().removed).toEqual([]);
    const state = registry.offer('a.ts')?.state;
    expect(state).toMatchObject({ phase: 'refused', text: 'one\ntwo\n' });
    expect(state?.note).toContain('Your text is kept');
    expect(door.row('a.ts')?.text).toBe('one\ntwo\n');
  });
});

describe('the device’s copy is deleted only when nothing is unsaved', () => {
  it('typed back to the start while a save is on its way: the copy stays', async () => {
    const { registry, door, fixture, scope } = setup();
    let land: (answer: { version: string }) => void = () => undefined;
    fixture.save = () =>
      new Promise(resolve => {
        land = resolve;
      });
    registry.begin(scope, 'a.ts', 'one\n', V1);
    registry.type('a.ts', 'two\n');
    await later();
    const saving = registry.save('a.ts');
    registry.type('a.ts', 'one\n');
    await later();
    expect(registry.unsavedPaths()).toEqual(['a.ts']);
    expect(door.row('a.ts')?.text).toBe('one\n');
    land({ version: V2 });
    await saving;
  });

  it('the file deleted on the machine, typed back to its old text: the copy stays', async () => {
    const { registry, door, fixture, scope } = setup();
    fixture.save = () => new DaemonCallError(404, 'not_found', 'gone');
    registry.begin(scope, 'a.ts', 'one\n', V1);
    registry.type('a.ts', 'two\n');
    await registry.save('a.ts');
    registry.type('a.ts', 'one\n');
    await later();
    expect(registry.get('a.ts')?.phase).toBe('gone');
    expect(door.row('a.ts')?.text).toBe('one\n');
  });
});

describe('a new pairing', () => {
  const pairedAgain = (registry: DraftRegistry, fixture: FsFixture, door: MapDoor) => {
    const client = fsClient(() => fixture);
    noteClientDrafts(client, door);
    const scope = scopeOf(client, 'work');
    registry.adopt(scope);
    return scope;
  };

  it('does not keep showing an offer made under the old one: a refused file under the new pairing shows nothing', async () => {
    const { registry, door } = setup();
    kept(door);
    await registry.recover();
    expect(registry.offer('a.ts')).toBeDefined();
    // The old pairing ended (its rows are wiped) and the device is paired again, now without access to the file.
    door.rows.clear();
    kept(door);
    pairedAgain(registry, { files: { 'a.ts': new DaemonCallError(403, 'grant_device_not_granted', 'no') } }, door);
    expect(registry.offer('a.ts')).toBeUndefined();
    registry.continueEditing('a.ts');
    expect(registry.get('a.ts')).toBeUndefined();
    await registry.recover();
    expect(registry.snapshot().offers.size).toBe(0);
    expect(door.row('a.ts')).toBeUndefined();
  });

  it('asks the machine again about an offer already on screen: a grant taken away takes the offer away', async () => {
    const { registry, door, fixture } = setup();
    kept(door);
    await registry.recover();
    fixture.files = { 'a.ts': new DaemonCallError(403, 'grant_device_not_granted', 'no') };
    await registry.recover();
    expect(registry.offer('a.ts')).toBeUndefined();
    expect(door.row('a.ts')).toBeUndefined();
    expect(registry.snapshot().removed).toHaveLength(1);
  });

  it('takes an offer off the screen while the machine does not answer, and puts it back when it does', async () => {
    const { registry, door, fixture } = setup();
    kept(door);
    await registry.recover();
    fixture.files = { 'a.ts': new TypeError('Failed to fetch') };
    await registry.recover();
    expect(registry.offer('a.ts')).toBeUndefined();
    expect(door.row('a.ts')).toBeDefined();
    fixture.files = FILE_OK;
    await registry.recover();
    expect(registry.offer('a.ts')).toBeDefined();
  });

  it('writes a draft still open on screen again, to the new pairing’s store', async () => {
    const { registry, door, scope } = setup();
    registry.begin(scope, 'a.ts', 'one\n', V1);
    registry.type('a.ts', 'typed\n');
    await later();
    expect(door.row('a.ts')?.text).toBe('typed\n');
    const wiped = new MapDoor();
    pairedAgain(registry, { files: FILE_OK }, wiped);
    await later();
    expect(wiped.row('a.ts')?.text).toBe('typed\n');
  });

  it('ignores an answer still on its way from the old pairing', async () => {
    const { registry, door, scope } = setup();
    kept(door);
    const call = scope.client.call.bind(scope.client);
    let release = (): void => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    (scope.client as { call: typeof call }).call = async (route, init) => {
      await gate;
      return call(route, init);
    };
    const recovering = registry.recover();
    await later(5);
    pairedAgain(registry, { files: FILE_OK }, new MapDoor());
    release();
    await recovering;
    expect(registry.snapshot().offers.size).toBe(0);
  });
});

describe('an answer that is slower than the person', () => {
  /** Every read of the file waits for `open()`. */
  const gated = (scope: ReturnType<typeof setup>['scope']) => {
    const call = scope.client.call.bind(scope.client);
    let release = (): void => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let on = true;
    (scope.client as { call: typeof call }).call = async (route, init) => {
      if (on && route.startsWith('GET') && route.endsWith('/fs/file')) await gate;
      return call(route, init);
    };
    return () => {
      on = false;
      release();
    };
  };

  it('Discard while the page-back re-ask is on its way: the discarded draft stays gone', async () => {
    const { registry, door, scope } = setup();
    kept(door);
    await registry.recover();
    const open = gated(scope);
    const again = registry.recover();
    await later(5);
    registry.discardOffer('a.ts');
    open();
    await again;
    await later(5);
    expect(registry.offer('a.ts')).toBeUndefined();
  });

  it('Continue then Done while the re-ask is on its way: nothing comes back', async () => {
    const { registry, door, scope } = setup();
    kept(door);
    await registry.recover();
    const open = gated(scope);
    const again = registry.recover();
    await later(5);
    registry.continueEditing('a.ts');
    registry.drop('a.ts');
    open();
    await again;
    await later(5);
    expect(registry.offer('a.ts')).toBeUndefined();
  });

  it('Continue, type, Save, Done while the re-ask is on its way: the old text is not offered against the newer save', async () => {
    const { registry, door, scope } = setup();
    kept(door);
    await registry.recover();
    const open = gated(scope);
    const again = registry.recover();
    await later(5);
    registry.continueEditing('a.ts');
    registry.type('a.ts', 'NEWER\n');
    await registry.save('a.ts');
    registry.drop('a.ts');
    open();
    await again;
    await later(5);
    expect(registry.offer('a.ts')).toBeUndefined();
  });

  it('a machine that never answers is "wait" after the deadline: Edit says unsure, begins nothing and the row stays', async () => {
    const { door, scope } = setup();
    kept(door);
    const registry = new DraftRegistry({ keepAfterMs: 5, restoreDeadlineMs: 5 });
    made.push(registry);
    registry.adopt(scope);
    gated(scope);
    expect(await registry.prepareEdit('a.ts')).toBe('unsure');
    expect(registry.get('a.ts')).toBeUndefined();
    expect(door.row('a.ts')?.text).toBe('one\ntwo\n');
  });

  it('Edit before the device’s list was read still asks, and offers the kept draft rather than overwriting it', async () => {
    const { registry, door, scope } = setup();
    kept(door);
    const recovering = registry.recover();
    const next = await registry.prepareEdit('a.ts');
    if (next === 'clear') {
      registry.begin(scope, 'a.ts', 'one\n', V1);
      registry.type('a.ts', 'x');
    }
    await recovering;
    await later(40);
    expect(door.row('a.ts')?.text).toBe('one\ntwo\n');
    expect(next).toBe('offered');
  });

  it('Edit pressed twice on a slow machine: one draft', async () => {
    const { registry, door, fixture, scope } = setup();
    fixture.files = { 'a.ts': new DaemonCallError(503, 'plugin_unavailable', 'later') };
    kept(door);
    await registry.recover();
    fixture.files = FILE_OK;
    const press = () =>
      registry.prepareEdit('a.ts').then(next => {
        if (next === 'offered') registry.continueEditing('a.ts');
        else if (next === 'clear') registry.begin(scope, 'a.ts', 'one\n', V1);
        return next;
      });
    await Promise.all([press(), press()]);
    expect(registry.get('a.ts')?.text).toBe('one\ntwo\n');
  });

  it('a new pairing while Edit waits: unsure, and the registry stays on the new client', async () => {
    const { registry, door, fixture, scope } = setup();
    fixture.files = { 'a.ts': new DaemonCallError(503, 'plugin_unavailable', 'later') };
    kept(door);
    await registry.recover();
    fixture.files = FILE_OK;
    const open = gated(scope);
    const waiting = registry.prepareEdit('a.ts');
    await later(5);
    const fresh = new MapDoor();
    const client = fsClient(() => ({ files: { 'a.ts': new DaemonCallError(403, 'grant_device_not_granted', 'no') } }));
    noteClientDrafts(client, fresh);
    registry.adopt(scopeOf(client, 'work'));
    open();
    expect(await waiting).toBe('unsure');
    // The press that began under the old pairing must not put the registry back on it.
    registry.begin(scope, 'a.ts', 'one\n', V1);
    registry.type('a.ts', 'typed\n');
    await later();
    expect(fresh.row('a.ts')?.text).toBe('typed\n');
    expect(door.row('a.ts')?.text).toBe('one\ntwo\n');
  });
});
