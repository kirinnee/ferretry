/**
 * THE FIRST FILE OVER A RUNTIME FERRETRY MAKES ITSELF IS A CHANGE. A login with no runtime of its own gets one without any file, so
 * a first `runtimes/<name>.yaml` under its name used to be judged against nothing: another login under that name was in effect at once,
 * whoever wrote it. Through the real config writer and the real definitions; every name here is made up.
 *
 * Who writes is told by the judge: `owner: false` is a ferret, or a device that proved no passkey for this act. A file written by hand
 * is read by a reload, where nobody can tell who made it.
 *
 * Beside it stands the wider rule for ferrets (`contract/agent-hold.ts`): EVERY first runtime file from a ferret or the disk waits, and its
 * line stands on the same card, below the sentences about the name.
 */
import { describe, expect, it } from 'bun:test';
import type { ConfigCollectionDef, ConfigFileDef, Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { LOGINS_CONFIG } from '@ferretry/plugin-logins/contract';
import { suffixedRuntimeName } from '../../../contract/derived-name.ts';
import {
  MODEL_SET_ITEMS,
  type ModelSetFile,
  PROFILE_ITEMS,
  type ProfileFile,
  RUNTIME_ITEMS,
  RUNTIMES_CONFIG,
  type RuntimeFile,
  type RuntimesFile,
} from '../../../contract/index.ts';

const HOME = '/home/fy';
const silent = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent } as unknown as Log;
const runtimes = RUNTIME_ITEMS as unknown as ConfigCollectionDef<RuntimeFile>;
const settings = RUNTIMES_CONFIG as unknown as ConfigFileDef<RuntimesFile>;
const loginItems = LOGINS_CONFIG as unknown as ConfigCollectionDef<unknown>;
const profiles = PROFILE_ITEMS as unknown as ConfigCollectionDef<ProfileFile>;
const modelSets = MODEL_SET_ITEMS as unknown as ConfigCollectionDef<ModelSetFile>;
const login = JSON.stringify({ harness: 'claude-code', store: 'ferretry' });
const on = (id: string): string => JSON.stringify({ login: id, profile: 'ferretry-claude' });

/** A machine with the logins `amber` and `birch` and, unless `files` says so, no runtime file. */
async function machine(
  options: {
    readonly owner?: boolean;
    readonly fs?: ReturnType<typeof state.createMemoryHostFs>;
    /** Takes what the config service warns about. */
    readonly said?: string[];
  } = {},
) {
  const fs = options.fs ?? state.createMemoryHostFs();
  if (options.fs === undefined) for (const id of ['amber', 'birch']) fs.seed(`${HOME}/config/logins/${id}.yaml`, login);
  const asked: (readonly string[])[] = [];
  const files = config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock('2026-12-24T09:00:00.000Z'),
    log: { ...silent, warn: line => void options.said?.push(line) },
    binary: 'fy',
    defs: [
      { plugin: 'logins', def: LOGINS_CONFIG },
      ...[RUNTIMES_CONFIG, RUNTIME_ITEMS, PROFILE_ITEMS, MODEL_SET_ITEMS].map(def => ({ plugin: 'runtimes', def })),
    ],
    judge: input => {
      asked.push(input.sentences);
      return options.owner === true;
    },
  });
  await files.reload();
  const port = files.port('runtimes');
  return {
    fs,
    files,
    port,
    asked,
    held: () => files.held().map(edit => edit.path),
    /** The owner confirms what waits. */
    yes: async () => await files.confirm(files.held()[0]?.id ?? ''),
    loginOf: (name: string) => port.collection(runtimes).get(name)?.login as string | undefined,
    without: () => port.file(settings)?.withoutRuntime,
  };
}
const path = (name: string): string => `${HOME}/config/runtimes/${name}.yaml`;
const WORDS = [
  'runtime "amber" would run on login "birch" instead of "amber"',
  'limits set on "amber" would no longer stop it',
  'until you say yes, this file is not used',
];
/** What a ferret's or the disk's file adds to the card: everything in it, below the words above. */
const WHOLE = 'a new runtime sets “login=birch”; sets “profile=ferretry-claude”';
const CARD = [...WORDS, WHOLE];

describe('a first runtime file under another login’s name waits for the owner', () => {
  it('written by hand: nothing of it is in effect, and the sentence names both logins', async () => {
    const m = await machine();
    m.fs.seed(path('amber'), on('birch'));
    await m.files.reload();
    expect(m.held()).toEqual(['runtimes/amber.yaml']);
    expect(m.files.held()[0]?.sentences).toEqual(CARD);
    expect(m.loginOf('amber')).toBeUndefined();
  });

  it('written by a ferret, or by a device with no passkey for it', async () => {
    const m = await machine();
    expect(await m.port.write(RUNTIME_ITEMS, 'amber', on('birch'))).toMatchObject({ kind: 'held', sentences: CARD });
    expect(m.loginOf('amber')).toBeUndefined();
  });

  it('saved as a whole file (`PUT /v1/config/file`): held without the passkey for it, written with it', async () => {
    const save = async (passkey: boolean) => {
      const m = await machine();
      const { kind } = await m.files.write('runtimes', RUNTIME_ITEMS, 'amber', on('birch'), {
        byPerson: true,
        judge: () => passkey,
      });
      return [kind, m.loginOf('amber')];
    };
    expect(await save(false)).toEqual(['held', undefined]);
    expect(await save(true)).toEqual(['applied', 'birch']);
  });

  it('in a set: none of the set is written', async () => {
    const m = await machine();
    const outcome = await m.port.writeAll([
      { def: PROFILE_ITEMS, name: 'plain', edit: 'contents: []\n' },
      { def: RUNTIME_ITEMS, name: 'amber', edit: on('birch') },
    ]);
    expect(outcome).toMatchObject({ kind: 'held', held: [{ path: 'runtimes/amber.yaml', sentences: CARD }] });
    expect(m.port.collection(profiles).size).toBe(0);
  });

  it('copied in while the daemon was down: the first load holds it, before any plugin has said a word', async () => {
    const before = await machine();
    before.fs.seed(path('amber'), on('birch'));
    const m = await machine({ fs: before.fs });
    expect(m.held()).toEqual(['runtimes/amber.yaml']);
    expect(m.loginOf('amber')).toBeUndefined();
  });

  it('under the other name a login’s runtime can have, its id with a suffix', async () => {
    const m = await machine();
    m.fs.seed(path(suffixedRuntimeName('amber')), on('birch'));
    await m.files.reload();
    expect(m.held()).toEqual([`runtimes/${suffixedRuntimeName('amber')}.yaml`]);
  });

  it('with the owner’s yes it is written and in effect', async () => {
    const m = await machine({ owner: true });
    expect(await m.port.write(RUNTIME_ITEMS, 'amber', on('birch'))).toMatchObject({
      kind: 'written',
      loosened: WORDS,
    });
    expect(m.loginOf('amber')).toBe('birch');
  });
});

describe('the way back', () => {
  it('a waiting first file that is removed again asks nothing: it was never in effect', async () => {
    const m = await machine();
    m.fs.seed(path('amber'), on('birch'));
    await m.files.reload();
    await m.fs.remove(path('amber'));
    await m.files.reload();
    expect(m.held()).toEqual([]);
    expect(m.loginOf('amber')).toBeUndefined();
  });

  it('a confirmed one that is removed by hand waits, stays in effect, and the sentence says so', async () => {
    const m = await machine({ owner: true });
    await m.port.write(RUNTIME_ITEMS, 'amber', on('birch'));
    await m.fs.remove(path('amber'));
    await m.files.reload();
    expect(m.files.held()).toMatchObject([
      {
        path: 'runtimes/amber.yaml',
        sentences: [
          'a runtime is removed from login "birch", which may leave a budget that counts and stops it',
          'it stays on login "birch" until you say yes',
          'a deleted runtime takes out “login=birch”; takes out “profile=ferretry-claude”',
        ],
      },
    ]);
    expect(m.loginOf('amber')).toBe('birch');
  });
});

describe('a login’s own file', () => {
  const TAKEN_AWAY = [
    'login "amber" is removed, which may leave a budget that counts and stops it',
    'it stays in effect until you say yes',
  ];

  it('removed by hand waits, so a runtime file under its name written next waits as well', async () => {
    const m = await machine();
    await m.fs.remove(`${HOME}/config/logins/amber.yaml`);
    await m.files.reload();
    expect(m.files.held()).toMatchObject([{ path: 'logins/amber.yaml', removal: true, sentences: TAKEN_AWAY }]);
    m.fs.seed(path('amber'), on('birch'));
    await m.files.reload();
    expect(m.held().toSorted()).toEqual(['logins/amber.yaml', 'runtimes/amber.yaml']);
    expect(m.loginOf('amber')).toBeUndefined();
  });

  it('with the owner’s yes to the removal alone the name is nobody’s; the runtime file still waits, like every first one from the disk', async () => {
    const m = await machine();
    await m.fs.remove(`${HOME}/config/logins/amber.yaml`);
    m.fs.seed(path('amber'), on('birch'));
    await m.files.reload();
    expect(m.held().toSorted()).toEqual(['logins/amber.yaml', 'runtimes/amber.yaml']);
    const removal = m.files.held().find(edit => edit.path === 'logins/amber.yaml');
    expect(await m.files.confirm(removal?.id ?? '')).toBe(true);
    expect(m.files.held()).toMatchObject([{ path: 'runtimes/amber.yaml', sentences: [WHOLE] }]);
    expect(m.loginOf('amber')).toBeUndefined();
    expect(await m.yes()).toBe(true);
    expect(m.loginOf('amber')).toBe('birch');
  });

  it('with the owner’s no to the removal the file is back on the disk and nothing waits', async () => {
    const m = await machine();
    const file = `${HOME}/config/logins/amber.yaml`;
    const text = await m.fs.readText(file);
    await m.fs.remove(file);
    await m.files.reload();
    expect(await m.files.discard(m.files.held()[0]?.id ?? '')).toBe(true);
    expect(await m.fs.readText(file)).toEqual(text);
    await m.files.reload();
    expect(m.held()).toEqual([]);
    expect(m.files.port('logins').collection(loginItems).has('amber')).toBe(true);
  });

  it('removed while the daemon was down waits at the start; with the owner’s yes it is gone', async () => {
    const before = await machine();
    await before.fs.remove(`${HOME}/config/logins/amber.yaml`);
    const m = await machine({ fs: before.fs });
    const logins = m.files.port('logins').collection(loginItems);
    expect(m.held()).toEqual(['logins/amber.yaml']);
    expect(logins.has('amber')).toBe(true);
    expect(await m.yes()).toBe(true);
    expect(m.held()).toEqual([]);
    expect(m.files.port('logins').collection(loginItems).has('amber')).toBe(false);
  });

  it('put back again asks nothing, and a login that was gone before this build is not asked about', async () => {
    const m = await machine();
    await m.fs.remove(`${HOME}/config/logins/amber.yaml`);
    await m.files.reload();
    m.fs.seed(`${HOME}/config/logins/amber.yaml`, login);
    await m.files.reload();
    expect(m.held()).toEqual([]);
    const gone = await machine({ owner: true });
    await gone.files.port('logins').remove(loginItems, 'amber');
    const next = await machine({ fs: gone.fs });
    expect(next.held()).toEqual([]);
  });
});

describe('what asks nothing', () => {
  /** A login's own runtime on that login (what a first setup writes), its other name, and a name that is no login's. */
  const PLAIN = [
    ['amber', 'amber'],
    [suffixedRuntimeName('birch'), 'birch'],
    ['evening', 'birch'],
  ] as const;

  it('the owner’s plain first file: a login’s own runtime on that login, and a name that is no login’s', async () => {
    const m = await machine({ owner: true });
    for (const [name, login] of PLAIN) {
      expect(await m.port.write(RUNTIME_ITEMS, name, on(login))).toMatchObject({ kind: 'written' });
      expect(m.loginOf(name)).toBe(login);
    }
    expect(m.held()).toEqual([]);
    // Asked was only who writes, never a sentence.
    expect(m.asked.flat()).toEqual([]);
  });

  it('the same files from a ferret or put on the disk DO wait: nobody can tell the owner’s hand from a ferret’s there', async () => {
    for (const [name, login] of PLAIN) {
      const sentences = [`a new runtime sets “login=${login}”; sets “profile=ferretry-claude”`];
      const byFerret = await machine();
      expect(await byFerret.port.write(RUNTIME_ITEMS, name, on(login))).toMatchObject({ kind: 'held', sentences });
      const onDisk = await machine();
      onDisk.fs.seed(path(name), on(login));
      await onDisk.files.reload();
      expect(onDisk.files.held()).toMatchObject([{ path: `runtimes/${name}.yaml`, sentences }]);
      expect(onDisk.loginOf(name)).toBeUndefined();
      expect(await onDisk.yes()).toBe(true);
      expect(onDisk.loginOf(name)).toBe(login);
    }
  });

  it('a first file of a generated profile or model set, as the same edit of an ordinary one asks nothing', async () => {
    const m = await machine();
    m.fs.seed(`${HOME}/config/profiles/ferretry-claude.yaml`, 'contents: []\n');
    m.fs.seed(`${HOME}/config/model-sets/ferretry-claude.yaml`, 'models: [made-up-model]\ndefault: made-up-model\n');
    await m.files.reload();
    expect(m.held()).toEqual([]);
    expect(m.port.collection(profiles).has('ferretry-claude')).toBe(true);
    expect(m.port.collection(modelSets).has('ferretry-claude')).toBe(true);
  });
});

describe('withoutRuntime', () => {
  const words =
    'the runtime Ferretry makes for login "amber" is taken away, which may leave a budget that counts and stops it';

  it('a login put into the list loses its runtime, so it waits like the removal of a runtime’s file', async () => {
    const byHand = await machine();
    byHand.fs.seed(`${HOME}/config/runtimes.yaml`, 'withoutRuntime: [amber]\n');
    await byHand.files.reload();
    expect(byHand.files.held()[0]?.sentences).toEqual([words]);
    expect(byHand.without()).toBeUndefined();
    const m = await machine();
    expect(await m.port.write(RUNTIMES_CONFIG, undefined, { patch: { withoutRuntime: ['amber'] } })).toMatchObject({
      kind: 'held',
      sentences: [words],
    });
  });

  it('a login taken out of it, and every other setting of the file, asks nothing', async () => {
    const m = await machine({ owner: true });
    await m.port.write(RUNTIMES_CONFIG, undefined, { patch: { withoutRuntime: ['amber', 'birch'] } });
    m.asked.length = 0;
    expect(await m.port.write(RUNTIMES_CONFIG, undefined, { patch: { withoutRuntime: ['birch'] } })).toMatchObject({
      kind: 'written',
    });
    expect(await m.port.write(RUNTIMES_CONFIG, undefined, { patch: { autoResume: false } })).toMatchObject({
      kind: 'written',
    });
    expect(m.asked).toEqual([]);
    expect(m.without()).toEqual(['birch']);
  });
});

describe('a home from before', () => {
  const NOTE = `${HOME}/state/kernel/config-first-look.json`;
  /** As an earlier build left it: every file in effect with its accepted record, nobody asked, and no note of a look back. */
  async function earlierHome(files: Readonly<Record<string, string>>) {
    const before = await machine({ owner: true });
    for (const [name, text] of Object.entries(files)) await before.port.write(RUNTIME_ITEMS, name, text);
    await before.port.write(RUNTIMES_CONFIG, undefined, { patch: { withoutRuntime: ['birch'] } });
    await before.fs.remove(NOTE);
    return before.fs;
  }

  it('with ordinary files and a login without a runtime starts and asks nothing', async () => {
    const m = await machine({ fs: await earlierHome({ amber: on('amber'), evening: on('birch') }) });
    expect(m.held()).toEqual([]);
    expect(m.asked).toEqual([]);
    expect([m.loginOf('amber'), m.loginOf('evening')]).toEqual(['amber', 'birch']);
    expect(m.without()).toEqual(['birch']);
  });

  it('with a first file on another login, taken without a word, asks once and leaves the file as it is', async () => {
    const fs = await earlierHome({ amber: on('birch'), evening: on('birch') });
    const text = fs.snapshot().get(path('amber'));
    const m = await machine({ fs });
    expect(m.files.held()).toMatchObject([{ path: 'runtimes/amber.yaml', sentences: CARD }]);
    expect(m.loginOf('amber')).toBeUndefined();
    expect(m.loginOf('evening')).toBe('birch');
    expect(fs.snapshot().get(path('amber'))).toBe(text);

    // Still open after a restart; answered, it is never asked about again.
    const again = await machine({ fs });
    expect(again.held()).toEqual(['runtimes/amber.yaml']);
    expect(await again.yes()).toBe(true);
    expect(again.loginOf('amber')).toBe('birch');
    const after = await machine({ fs });
    expect(after.held()).toEqual([]);
    expect(after.loginOf('amber')).toBe('birch');
  });

  it('gives ONE question for that file, with an Allow, and every other runtime stays in effect, whatever it holds', async () => {
    const night = JSON.stringify({ login: 'birch', profile: 'mine', shell: 'dev', channel: 'typed' });
    const m = await machine({ fs: await earlierHome({ amber: on('birch'), evening: on('birch'), night }) });
    expect(m.files.held().map(edit => [edit.path, edit.sentences])).toEqual([['runtimes/amber.yaml', CARD]]);
    expect([m.loginOf('evening'), m.loginOf('night')]).toEqual(['birch', 'birch']);
    expect(await m.yes()).toBe(true);
    expect([m.held(), m.loginOf('amber')]).toEqual([[], 'birch']);
  });

  describe('whose file was touched since', () => {
    /** `now`: what the disk holds at the first start of this build, `undefined` when the file was taken away. */
    async function touched(now: string | undefined) {
      const fs = await earlierHome({ amber: on('birch') });
      if (now === undefined) await fs.remove(path('amber'));
      else fs.seed(path('amber'), now);
      const said: string[] = [];
      return { fs, said, m: await machine({ fs, said }) };
    }

    it('edited in its profile only: it is asked about like the first file it is', async () => {
      const { m } = await touched(on('birch').replace('ferretry-claude', 'work'));
      expect(m.files.held()).toMatchObject([{ path: 'runtimes/amber.yaml', sentences: expect.arrayContaining(WORDS) }]);
      expect(m.loginOf('amber')).toBeUndefined();
    });

    it('put right by hand: that move off login birch still waits', async () => {
      const { m } = await touched(on('amber'));
      expect(m.files.held()).toMatchObject([
        {
          path: 'runtimes/amber.yaml',
          sentences: [
            expect.stringContaining('moves off login "birch" to "amber"'),
            'a changed runtime sets “login=amber” (it was “login=birch”)',
          ],
        },
      ]);
      expect(m.loginOf('amber')).toBe('birch');
    });

    it('removed by hand: the removal still waits', async () => {
      const { m } = await touched(undefined);
      expect(m.files.held()).toMatchObject([{ path: 'runtimes/amber.yaml', removal: true }]);
      expect(m.loginOf('amber')).toBe('birch');
    });

    it('broken: the last good version stays, and the next start with a good file asks', async () => {
      const { m, fs, said } = await touched('login: [birch\n');
      expect(m.loginOf('amber')).toBe('birch');
      expect(m.held()).toEqual([]);
      expect(said.filter(line => line.includes('asked about again at the next start'))).toHaveLength(1);
      fs.seed(path('amber'), on('birch'));
      expect((await machine({ fs })).files.held()).toMatchObject([{ path: 'runtimes/amber.yaml', sentences: CARD }]);
    });
  });

  it('asks again at the next start when the note cannot be read or written, says so, and still takes a yes until then', async () => {
    const fs = await earlierHome({ amber: on('birch') });
    const broken = new Proxy(fs, {
      get: (real, key) => {
        const value = Reflect.get(real, key) as unknown;
        if (typeof value !== 'function') return value;
        return (...given: unknown[]) => {
          if (String(key).startsWith('write') && String(given[0]).startsWith(NOTE)) throw new Error('the disk is full');
          return (value as (...all: unknown[]) => unknown).apply(real, given);
        };
      },
    });
    for (const start of [1, 2]) {
      const said: string[] = [];
      const m = await machine({ fs: broken, said });
      expect([start, m.held()]).toEqual([start, ['runtimes/amber.yaml']]);
      expect(said.filter(line => line.includes('asked about again at the next start'))).toHaveLength(1);
      expect(await m.yes()).toBe(true);
      await m.files.reload();
      expect(m.loginOf('amber')).toBe('birch');
    }
    fs.seed(NOTE, 'no json');
    expect((await machine({ fs })).held()).toEqual(['runtimes/amber.yaml']);
  });
});
