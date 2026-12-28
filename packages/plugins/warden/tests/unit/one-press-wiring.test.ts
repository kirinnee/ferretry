/**
 * The one-press save wired to the daemon (`one-press-wiring.ts`) and its route step (`one-press-route.ts`), over fake ports: Logins'
 * facts and change port, the kernel's state and clock. Rows: one login that fails and says so, a mark taken away from the login that
 * had it, a second Save at the same moment, a Logins that is off, a plan that cannot be read, a plan that never finished.
 */
import { describe, expect, test } from 'bun:test';
import type { OnePressPlanFile } from '../../contract/one-press.ts';
import { savePressed } from '../../daemon/lib/one-press-route.ts';
import { createOnePress, type OnePressContext } from '../../daemon/lib/one-press-wiring.ts';
import { OnePressRefused } from '../../daemon/lib/one-press.ts';

const NOW = Date.parse('2026-12-25T12:00:00.000Z');

interface Rig {
  readonly marks: Map<string, boolean>;
  readonly staged: { id: string; allowed: boolean }[];
  readonly state: { plan: OnePressPlanFile | undefined; readFails: boolean; writeFails: boolean };
  readonly onePress: ReturnType<typeof createOnePress>;
}

function rig(
  options: {
    readonly logins?: boolean;
    readonly stage?: (id: string) => Promise<void>;
    readonly apply?: (id: string, version: number) => Promise<{ outcome: string; sentences?: readonly string[] }>;
    readonly config?: Record<string, unknown>;
    readonly rows?: readonly object[];
  } = {},
): Rig {
  const marks = new Map<string, boolean>([
    ['alpha', false],
    ['beta', true],
  ]);
  const staged: { id: string; allowed: boolean }[] = [];
  const bound = new Map<string, { id: string; allowed: boolean; version: number }>();
  let version = 0;
  const state: Rig['state'] = { plan: undefined, readFails: false, writeFails: false };
  const kernel = {
    state: {
      read: async () =>
        state.readFails ? { ok: false, error: { sentence: 'damaged' } } : { ok: true, value: state.plan },
      update: async (_key: unknown, change: (current: unknown) => unknown) => {
        if (state.writeFails) return { ok: false, error: { sentence: 'the state file is full' } };
        state.plan = change(state.plan) as OnePressPlanFile;
        return { ok: true };
      },
    },
    clock: { nowMs: () => NOW },
    config: { file: () => options.config },
  } as unknown as OnePressContext['kernel'];
  const uses = {
    logins: {
      current: () =>
        options.logins === false
          ? undefined
          : {
              list: async () => ({
                logins: options.rows ?? [...marks].map(([id, allowAutoMove]) => ({ id, allowAutoMove })),
              }),
            },
    },
    loginChanges: {
      current: () =>
        options.logins === false
          ? undefined
          : {
              stage: async (change: { id: string; allowed: boolean }) => {
                await options.stage?.(change.id);
                const id = `staged-${String(bound.size)}`;
                bound.set(id, { ...change, version });
                staged.push({ id: change.id, allowed: change.allowed });
                return { id };
              },
              apply: async (id: string) => {
                const change = bound.get(id) as { id: string; allowed: boolean; version: number };
                if (options.apply !== undefined) return await options.apply(change.id, change.version);
                // Logins' staged change is bound to the files as they were: a file that moved since makes it stale.
                if (change.version !== version)
                  throw Object.assign(new Error('the logins changed since'), { code: 'login_change_stale' });
                marks.set(change.id, change.allowed);
                version += 1;
                return { outcome: 'applied' };
              },
            },
    },
  } as unknown as OnePressContext['uses'];
  return { marks, staged, state, onePress: createOnePress(kernel, uses) };
}

const call = { request: {}, params: new Map() } as never;
const answerOf = async (input: Parameters<typeof savePressed>[0]) => {
  const response = await savePressed(input);
  return JSON.parse(String(response.body)) as Record<string, any>;
};
const view = { config: {}, accounts: [], warnings: [] } as never;
const input = (r: Rig, marksAsked: { allow: string[]; stop: string[] }, patch: Record<string, unknown> = {}) => ({
  call,
  onePress: r.onePress,
  marks: marksAsked,
  patch,
  nameJevKey: false,
  updateConfig: (async () => view) as never,
  config: async () => view,
});

describe('a save that names logins', () => {
  test('marks one login and takes the mark from the one that had it, and says every file', async () => {
    const r = rig();

    const answer = await answerOf(input(r, { allow: ['alpha'], stop: ['beta'] }));

    expect(r.marks.get('alpha')).toBe(true);
    expect(r.marks.get('beta')).toBe(false);
    expect(
      answer.onePress.files.map((file: { file: string; status: string }) => `${file.file}:${file.status}`),
    ).toEqual(['logins/beta.yaml:done', 'logins/alpha.yaml:done']);
    expect(answer.onePress.unfinished).toBe(false);
  });

  test('taking a mark away opens no passkey act by itself: only marks given, or the Jev key named, loosen', async () => {
    const r = rig();

    const answer = await answerOf(input(r, { allow: [], stop: ['beta'] }));

    expect(r.marks.get('beta')).toBe(false);
    expect(answer.onePress.files.map((file: { file: string }) => file.file)).toEqual(['logins/beta.yaml']);
  });

  test('a login that fails says so: the file was not saved, and the others stand', async () => {
    const r = rig({
      stage: async id => {
        if (id === 'alpha') throw new Error('Logins refused the change');
      },
    });

    const outcome = await answerOf(input(r, { allow: ['alpha'], stop: ['beta'] })).catch((error: unknown) => error);

    expect(outcome).toBeInstanceOf(OnePressRefused);
    expect((outcome as Error).message).toContain('logins/alpha.yaml was not saved: Logins refused the change');
    expect(r.marks.get('beta')).toBe(false);
    expect(r.marks.get('alpha')).toBe(false);
  });

  test('a refusal code that says nothing was written reads "not saved"; any other throw is looked up in the live marks', async () => {
    const refused = rig({
      apply: async () => {
        throw Object.assign(new Error('the change expired'), { code: 'login_change_expired' });
      },
    });
    const refusal = await answerOf(input(refused, { allow: ['alpha'], stop: [] })).catch((error: unknown) => error);
    expect((refusal as Error).message).toContain('logins/alpha.yaml was not saved: the change expired');

    const landed = rig({
      apply: async () => {
        landed.marks.set('alpha', true);
        throw new Error('the answer was lost');
      },
    });
    const lost = await answerOf(input(landed, { allow: ['alpha'], stop: [] })).catch((error: unknown) => error);
    expect((lost as Error).message).toContain(
      'logins/alpha.yaml was saved, but the write ended with an error: the answer was lost',
    );
  });

  test('a change Logins holds for the owner comes back with its sentences', async () => {
    const r = rig({ apply: async () => ({ outcome: 'held', sentences: ['alpha waits for your yes'] }) });

    const answer = await answerOf(input(r, { allow: ['alpha'], stop: [] }));

    expect(answer.held).toEqual(['alpha waits for your yes']);
    expect(answer.onePress.files[0].status).toBe('held');
  });

  test('a login that does not exist refuses the whole save before anything is written', async () => {
    const r = rig();

    const outcome = await answerOf(input(r, { allow: ['nobody'], stop: ['beta'] })).catch((error: unknown) => error);

    expect((outcome as Error).message).toContain('there is no login called "nobody"');
    expect(r.staged).toEqual([]);
    expect(r.marks.get('beta')).toBe(true);
  });

  test('a row without a name is not a login', async () => {
    const r = rig({ rows: [{ allowAutoMove: true }, { id: 'alpha', allowAutoMove: false }] });

    const outcome = await answerOf(input(r, { allow: ['beta'], stop: [] })).catch((error: unknown) => error);

    expect((outcome as Error).message).toContain('there is no login called "beta"');
  });

  test('a Logins that is off refuses the save, and says why', async () => {
    const r = rig({ logins: false });

    const outcome = await savePressed(input(r, { allow: ['alpha'], stop: [] })).catch((error: unknown) => error);

    expect(r.onePress.available()).toBe(false);
    expect((outcome as { status?: number }).status).toBe(503);
    await expect(r.onePress.effectOf({ allow: ['alpha'], stop: [] })).rejects.toThrow('logins are not available here');
  });

  test('no one-press at all is the same refusal', async () => {
    const r = rig();

    const outcome = await savePressed({ ...input(r, { allow: ['alpha'], stop: [] }), onePress: undefined }).catch(
      (error: unknown) => error,
    );

    expect((outcome as { status?: number }).status).toBe(503);
  });

  test('a second Save at the same moment cannot mark twice: it is stale and says it was not saved', async () => {
    const r = rig();

    const [first, second] = await Promise.all([
      answerOf(input(r, { allow: ['alpha'], stop: [] })).catch((error: unknown) => error),
      answerOf(input(r, { allow: ['alpha'], stop: [] })).catch((error: unknown) => error),
    ]);

    expect(r.marks.get('alpha')).toBe(true);
    const outcomes = [first, second];
    const saved = outcomes.filter(outcome => !(outcome instanceof Error));
    const refused = outcomes.filter(outcome => outcome instanceof OnePressRefused);
    expect(saved).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect((refused[0] as Error).message).toContain('logins/alpha.yaml was not saved');
  });

  test('settings and marks in one save: the settings are written between the marks taken away and the marks given', async () => {
    const r = rig();
    const written: string[] = [];

    const answer = await answerOf({
      ...input(r, { allow: ['alpha'], stop: ['beta'] }, { layers: { jev: false } }),
      updateConfig: (async () => {
        written.push(`settings (alpha ${String(r.marks.get('alpha'))}, beta ${String(r.marks.get('beta'))})`);
        return { ...(view as object), held: ['a setting waits for you'] };
      }) as never,
    });

    expect(written).toEqual(['settings (alpha false, beta false)']);
    expect(answer.held).toEqual(['a setting waits for you']);
    expect(answer.onePress.files.map((file: { file: string }) => file.file)).toEqual([
      'logins/beta.yaml',
      'warden.yaml',
      'logins/alpha.yaml',
    ]);
  });
});

describe('a save that did not finish, read again later', () => {
  const plan = (status: string, allowed = true): OnePressPlanFile =>
    ({
      format: 1,
      startedAt: new Date(NOW).toISOString(),
      steps: [
        { file: 'logins/alpha.yaml', kind: 'mark', id: 'alpha', allowed, status },
        { file: 'warden.yaml', kind: 'settings', status: 'waiting' },
      ],
    }) as never;

  test('a mark whose write left no word is in effect when the live file says so, and the settings file is never claimed', async () => {
    const r = rig();
    r.marks.set('alpha', true);
    r.state.plan = plan('running');

    const report = await r.onePress.unfinished();

    expect(report?.files.map(file => file.status)).toEqual(['done', 'waiting']);
    expect(report?.unfinished).toBe(true);
  });

  test('a mark the live file does not have is not saved, and a save of which nothing landed leaves nothing half done', async () => {
    const r = rig();
    r.state.plan = plan('running');

    expect(await r.onePress.unfinished()).toBeUndefined();
    // …but with one file that did land, the rest is half done
    r.state.plan = {
      ...plan('running'),
      steps: [
        { file: 'logins/beta.yaml', kind: 'mark', id: 'beta', allowed: true, status: 'done' },
        ...plan('running').steps,
      ],
    } as never;
    const report = await r.onePress.unfinished();
    expect(report?.files.map(file => file.status)).toEqual(['done', 'failed', 'waiting']);
    expect(report?.unfinished).toBe(true);
  });

  test('a login that is gone is neither: the file may be in effect', async () => {
    const r = rig();
    r.marks.delete('alpha');
    r.state.plan = plan('running');

    const report = await r.onePress.unfinished();

    expect(report?.files[0]?.status).toBe('running');
  });

  test('a plan that finished, one that was never written, and one that cannot be read say nothing', async () => {
    const r = rig();
    expect(await r.onePress.unfinished()).toBeUndefined();
    r.state.plan = {
      ...plan('done'),
      steps: [{ file: 'logins/alpha.yaml', kind: 'mark', id: 'alpha', allowed: true, status: 'done' }],
    } as never;
    expect(await r.onePress.unfinished()).toBeUndefined();
    r.state.readFails = true;
    expect(await r.onePress.unfinished()).toBeUndefined();
  });

  test('a plan file that cannot be written stops the save before it writes a mark', async () => {
    const r = rig();
    r.state.writeFails = true;

    const outcome = await answerOf(input(r, { allow: ['alpha'], stop: [] })).catch((error: unknown) => error);

    expect((outcome as Error).message).toContain('the state file is full');
    expect(r.marks.get('alpha')).toBe(false);
  });
});

describe('what a settings patch would loosen, read against the file in effect', () => {
  test('a section is merged over the file, a plain value replaces it, and nothing given changes nothing', () => {
    const r = rig({ config: { layers: { jev: false, llm: false }, enabled: false } });

    const sentences = r.onePress.loosens({ layers: { llm: true }, enabled: true, caps: undefined });

    expect(sentences.some(line => line.startsWith('An AI on your own login may investigate'))).toBe(true);
    expect(sentences).toContain('The Warden is switched on');
    expect(r.onePress.loosens({})).toEqual([]);
  });

  test('with no file in effect every setting is judged against the defaults', () => {
    const r = rig();

    expect(r.onePress.loosens({ layers: { jev: true } }).some(line => line.startsWith('Jev (TypeSafe AI)'))).toBe(true);
  });
});
