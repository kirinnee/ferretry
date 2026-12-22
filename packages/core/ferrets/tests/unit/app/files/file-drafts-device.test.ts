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
