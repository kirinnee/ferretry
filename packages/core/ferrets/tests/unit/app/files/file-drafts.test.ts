import { afterEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing';
import { classifySaveFailure, resetFsProbes } from '../../../../app/features/files/files-api.ts';
import { DraftRegistry, draftsFor } from '../../../../app/features/files/file-drafts.ts';
import '../support/dom.ts';
import { type FsFixture, fsClient, refusal, scopeOf } from './support/fs-client.ts';

const V1 = 'a'.repeat(64);
const V2 = 'b'.repeat(64);
const V3 = 'c'.repeat(64);

/** Every registry a test made: each holds a page-wide warning while it has unsaved text, so none may outlive its test. */
const made: DraftRegistry[] = [];

type Save = NonNullable<FsFixture['save']>;
const setup = (save: Save, files: FsFixture['files'] = {}, deadlineMs?: number) => {
  const sent: Parameters<Save>[0][] = [];
  const fixture: FsFixture = {
    files,
    save: input => {
      sent.push(input);
      return save(input);
    },
  };
  const registry = new DraftRegistry(deadlineMs);
  made.push(registry);
  const scope = scopeOf(fsClient(() => fixture));
  registry.begin(scope, 'a.ts', 'one\n', V1);
  return { registry, sent, scope };
};

afterEach(() => {
  resetFsProbes();
  for (const registry of made.splice(0)) for (const path of registry.unsavedPaths()) registry.drop(path);
});

describe('saving a draft', () => {
  it('sends the typed text with the version it was read at, and is "saved" at the version that came back', async () => {
    const { registry, sent } = setup(() => ({ version: V2 }));
    registry.type('a.ts', 'two\n');
    await registry.save('a.ts');
    expect(sent).toEqual([{ path: 'a.ts', content: 'two\n', version: V1 }]);
    expect(registry.get('a.ts')).toMatchObject({ phase: 'saved', version: V2, base: 'two\n' });
  });

  it('a second press while one is on its way sends nothing more', async () => {
    const { registry, sent } = setup(() => ({ version: V2 }));
    registry.type('a.ts', 'two\n');
    await Promise.all([registry.save('a.ts'), registry.save('a.ts')]);
    expect(sent).toHaveLength(1);
  });

  it('a conflict keeps the text, shows the file as it is now, and writes nothing', async () => {
    const { registry } = setup(
      () =>
        new DaemonCallError(409, 'changed', 'changed', {
          code: 'changed',
          current: { content: 'ferret\n', version: V2 },
        }),
    );
    registry.type('a.ts', 'mine\n');
    await registry.save('a.ts');
    expect(registry.get('a.ts')).toMatchObject({
      phase: 'conflict',
      text: 'mine\n',
      theirs: { content: 'ferret\n', version: V2 },
    });
  });

  it('"Use mine" saves against the NEW version, so a change in between conflicts again', async () => {
    let round = 0;
    const { registry, sent } = setup(() => {
      round += 1;
      if (round === 1)
        return new DaemonCallError(409, 'changed', 'changed', { current: { content: 'ferret\n', version: V2 } });
      if (round === 2)
        return new DaemonCallError(409, 'changed', 'changed', { current: { content: 'ferret again\n', version: V3 } });
      return { version: V3 };
    });
    registry.type('a.ts', 'mine\n');
    await registry.save('a.ts');
    await registry.keepMine('a.ts');
    expect(sent.map(input => input.version)).toEqual([V1, V2]);
    expect(registry.get('a.ts')).toMatchObject({ phase: 'conflict', text: 'mine\n', theirs: { version: V3 } });
  });

  it('a conflict whose body carries no copy reads the file again for it', async () => {
    const { registry } = setup(() => new DaemonCallError(409, 'changed', 'changed'), {
      'a.ts': { path: 'a.ts', content: 'ferret\n', version: V2 },
    });
    registry.type('a.ts', 'mine\n');
    await registry.save('a.ts');
    expect(registry.get('a.ts')).toMatchObject({ phase: 'conflict', theirs: { content: 'ferret\n', version: V2 } });
  });

  it('a deleted file says so and keeps the text', async () => {
    const { registry } = setup(() => refusal(404, 'not_found', 'gone'));
    registry.type('a.ts', 'mine\n');
    await registry.save('a.ts');
    expect(registry.get('a.ts')).toMatchObject({ phase: 'gone', text: 'mine\n' });
    expect(registry.unsavedPaths()).toEqual(['a.ts']);
  });

  it('a passkey step-up refusal keeps the text and a second press tries again', async () => {
    let round = 0;
    const { registry, sent } = setup(() => {
      round += 1;
      return round === 1 ? refusal(403, 'grant_step_up_required', 'confirm') : { version: V2 };
    });
    registry.type('a.ts', 'mine\n');
    await registry.save('a.ts');
    expect(registry.get('a.ts')).toMatchObject({ phase: 'refused', text: 'mine\n' });
    expect(registry.get('a.ts')?.note).toContain('passkey');
    await registry.save('a.ts');
    expect(sent).toHaveLength(2);
    expect(registry.get('a.ts')?.phase).toBe('saved');
  });

  it('a file that now holds a private value is refused in words, text kept', async () => {
    const { registry } = setup(() => refusal(403, 'holds_secret', 'secret'));
    registry.type('a.ts', 'mine\n');
    await registry.save('a.ts');
    expect(registry.get('a.ts')).toMatchObject({ phase: 'refused', text: 'mine\n' });
    expect(registry.get('a.ts')?.note).toContain('private value');
  });

  it('a lost connection keeps the text, and the repeat carries the SAME version so the daemon can tell it is a repeat', async () => {
    let round = 0;
    const { registry, sent } = setup(() => {
      round += 1;
      return round === 1 ? new DaemonCallError(0, 'carrier', 'closed', undefined, true) : { version: V2 };
    });
    registry.type('a.ts', 'mine\n');
    await registry.save('a.ts');
    expect(registry.get('a.ts')).toMatchObject({ phase: 'offline', text: 'mine\n' });
    await registry.save('a.ts');
    expect(sent.map(input => [input.content, input.version])).toEqual([
      ['mine\n', V1],
      ['mine\n', V1],
    ]);
    expect(registry.get('a.ts')?.phase).toBe('saved');
  });

  it('classifies an answer the page cannot read as a refusal, never as a save', () => {
    expect(classifySaveFailure(new Error('boom')).kind).toBe('refused');
    expect(classifySaveFailure(new TypeError('fetch failed')).kind).toBe('offline');
  });
});

describe('a save that never gets an answer', () => {
  it('ends as a lost connection after its deadline: text kept, close wait over, a repeat allowed', async () => {
    const { registry, sent } = setup(() => new Promise<never>(() => undefined) as never, {}, 40);
    registry.type('a.ts', 'two\n');
    void registry.save('a.ts');
    expect(registry.get('a.ts')?.phase).toBe('saving');
    // What a close waits for: it ends with the deadline, not never.
    await registry.whenSettled('a.ts');
    expect(registry.get('a.ts')).toMatchObject({ phase: 'offline', text: 'two\n' });
    expect(registry.unsavedPaths()).toEqual(['a.ts']);
    // A repeat sends again, with the SAME version (the daemon decides).
    void registry.save('a.ts');
    expect(sent).toEqual([
      { path: 'a.ts', content: 'two\n', version: V1 },
      { path: 'a.ts', content: 'two\n', version: V1 },
    ]);
  });
});

describe('a device paired again', () => {
  it('finds its drafts through the new client, and saves through it', async () => {
    const first = fsClient(() => ({}));
    const saved: string[] = [];
    const second = fsClient(() => ({
      save: input => {
        saved.push(input.content);
        return { version: V2 };
      },
    }));
    noteClientDaemon(first, 'alpha');
    noteClientDaemon(second, 'alpha');
    const before = draftsFor(scopeOf(first, 'pairing-ferret'));
    made.push(before);
    before.begin(scopeOf(first, 'pairing-ferret'), 'a.ts', 'one\n', V1);
    before.type('a.ts', 'typed\n');
    // The old client is gone; the new one is a different object for the same daemon.
    const after = draftsFor(scopeOf(second, 'pairing-ferret'));
    expect(after).toBe(before);
    expect(after.get('a.ts')?.text).toBe('typed\n');
    await after.save('a.ts');
    expect(saved).toEqual(['typed\n']);
  });
});

describe('Use theirs', () => {
  it('drops the draft when their text has mixed line endings: an editor could not give it back as it is', async () => {
    const { registry } = setup(
      () => new DaemonCallError(409, 'changed', 'changed', { current: { content: 'a\r\nb\nc\r\n', version: V2 } }),
    );
    registry.type('a.ts', 'mine\n');
    await registry.save('a.ts');
    registry.keepTheirs('a.ts');
    expect(registry.get('a.ts')).toBeUndefined();
  });

  it('keeps it, clean, when their text is plain', async () => {
    const { registry } = setup(
      () => new DaemonCallError(409, 'changed', 'changed', { current: { content: 'a\r\nb\r\n', version: V2 } }),
    );
    registry.type('a.ts', 'mine\n');
    await registry.save('a.ts');
    registry.keepTheirs('a.ts');
    expect(registry.get('a.ts')).toMatchObject({ phase: 'clean', text: 'a\r\nb\r\n' });
  });
});

describe('waiting for a save', () => {
  it('settles when the answer comes, and at once when nothing is on its way', async () => {
    let answer: ((value: { version: string }) => void) | undefined;
    const { registry } = setup(
      () =>
        new Promise<{ version: string }>(resolve => {
          answer = resolve;
        }) as never,
    );
    await registry.whenSettled('a.ts');
    registry.type('a.ts', 'two\n');
    const saving = registry.save('a.ts');
    let settled = false;
    void registry.whenSettled('a.ts').then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    answer?.({ version: V2 });
    await saving;
    await Promise.resolve();
    expect(settled).toBe(true);
  });
});

describe('what a draft survives', () => {
  it('is the same registry for the same ferret on the same daemon (so a new workspace finds it), and a begun draft is never replaced by a second begin', () => {
    const scope = scopeOf(fsClient(() => ({})));
    const registry = draftsFor(scope);
    made.push(registry);
    expect(draftsFor(scope)).toBe(registry);
    registry.begin(scope, 'a.ts', 'one\n', V1);
    registry.type('a.ts', 'typed\n');
    registry.begin(scope, 'a.ts', 'one\n', V1);
    expect(registry.get('a.ts')?.text).toBe('typed\n');
  });

  it('warns the browser only while something is unsaved', () => {
    const { registry } = setup(() => ({ version: V2 }));
    const fire = (): boolean => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(fire()).toBe(false);
    registry.type('a.ts', 'typed\n');
    expect(fire()).toBe(true);
    registry.drop('a.ts');
    expect(fire()).toBe(false);
  });
});
