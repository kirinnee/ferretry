/** The own accounts of a tool that signs in by itself: who may start on one, who is lent its sign-in, and what a change asks first. */
import { describe, expect, test } from 'bun:test';
import type { ConfigPort, ConfigWriteOutcome } from '@ferretry/kernel/contract';
import {
  type LentSignIn,
  LoginIdSchema,
  TOOL_LOGINS_CONFIG,
  type ToolLoginFile,
  ToolLoginListSchema,
  toolLoginLoosens,
  type ToolSignIn,
} from '../../../contract/index.ts';
import { toolLoginFiles } from '../../../daemon/lib/config.ts';
import { ToolLoginService } from '../../../daemon/lib/tool-logins/service.ts';

const id = (name: string) => LoginIdSchema.parse(name);
const LENT = { credential: { made: 'up' }, files: {} } as unknown as LentSignIn;
const WRITTEN = { kind: 'written' } as unknown as ConfigWriteOutcome;

function world(
  options: {
    readonly files?: Record<string, ToolLoginFile>;
    readonly others?: readonly string[];
    readonly says?: Record<string, 'yes' | 'no' | 'unknown' | Error>;
    readonly users?: readonly string[] | Error;
    readonly ferretOn?: boolean | 'unknown';
    /** The ids a kept ferret's record names; `unknown`: nobody can say. */
    readonly keptOn?: readonly string[] | 'unknown';
    readonly refusal?: string;
    readonly notOwn?: readonly string[];
    readonly noPlugin?: true;
    readonly outcome?: ConfigWriteOutcome;
    readonly makeFails?: true;
    readonly folderStays?: true;
  } = {},
) {
  const files = new Map(Object.entries(options.files ?? { 'kiro-work': { harness: 'kiro', label: 'Work' } }));
  const log: string[] = [];
  const signIn: ToolSignIn = {
    refusal: () => options.refusal,
    signedIn: async login => {
      log.push(`asked ${login}`);
      const said = options.says?.[login] ?? 'yes';
      if (said instanceof Error) throw said;
      return said;
    },
    lastSaid: login => {
      const said = options.says?.[login];
      return said instanceof Error ? undefined : said;
    },
    release: async login => void log.push(`released ${login}`),
  };
  const service = new ToolLoginService({
    files: () => files as ReadonlyMap<string, ToolLoginFile>,
    free: name => !files.has(name),
    otherLogin: name => (options.others ?? []).includes(name),
    toolName: tool => (tool === 'kiro' ? 'Kiro' : tool),
    signIn: tool => (tool === 'kiro' && options.noPlugin !== true ? signIn : undefined),
    folders: {
      make: async (tool, name) => {
        if (options.makeFails === true) throw new Error('/a/place/on/disk');
        log.push(`made ${tool}.${name}`);
      },
      lend: async (tool, name) => {
        log.push(`lent ${tool}.${name}`);
        return options.notOwn?.includes(name) === true ? undefined : LENT;
      },
      clear: async (tool, name) => {
        log.push(`cleared ${tool}.${name}`);
        return options.folderStays !== true;
      },
    },
    usedBy: async () => {
      if (options.users instanceof Error) throw options.users;
      return options.users ?? [];
    },
    ferretOn: async () => (options.ferretOn === 'unknown' ? undefined : options.ferretOn === true),
    keptOn: async name => (options.keptOn === 'unknown' ? undefined : (options.keptOn ?? []).includes(name)),
    create: async (name, file) => {
      log.push(`wrote ${name}`);
      if (options.outcome === undefined) files.set(name, file);
      return options.outcome ?? WRITTEN;
    },
    patch: async (name, patch) => {
      log.push(`patched ${name} ${JSON.stringify(patch, (_key, value) => (value === undefined ? 'gone' : value))}`);
      return options.outcome ?? WRITTEN;
    },
    remove: async name => {
      log.push(`removed ${name}`);
      if (options.outcome === undefined) files.delete(name);
      return options.outcome ?? WRITTEN;
    },
    changed: (name, change) => void log.push(`told ${name} ${change}`),
    nowMs: () => Date.parse('2026-12-30T08:00:00Z'),
  });
  return { service, log, files };
}

describe('which accounts are here', () => {
  test('the files of the own accounts and of nothing else; one that is not here is nobody', () => {
    const files = new Map([['kiro-work', { harness: 'kiro' }]]);
    const config = { collection: (def: unknown) => (def === TOOL_LOGINS_CONFIG ? files : new Map()) };
    expect(toolLoginFiles(config as unknown as ConfigPort)).toBe(files as never);
    const { service } = world();
    expect(service.get('kiro-work')).toEqual({ id: 'kiro-work', harness: 'kiro', label: 'Work' });
    expect(service.get('gone')).toBeUndefined();
  });
});

describe('who may start on an own account', () => {
  test('one that is there and on: yes, and nothing of the tool is run for the answer', () => {
    const w = world();
    expect(w.service.refusal('kiro-work', 'kiro')).toBeUndefined();
    expect(w.log).toEqual([]);
  });
  test('switched off, gone, of another tool, or named twice: refused by its own name, with what to do next', () => {
    const w = world({
      files: {
        off: { harness: 'kiro', disabled: {} },
        soon: { harness: 'kiro', disabled: { until: '2026-12-31T08:00:00Z' } } as ToolLoginFile,
        over: { harness: 'kiro', disabled: { until: '2026-12-29T08:00:00Z' } } as ToolLoginFile,
        twice: { harness: 'kiro' },
      },
      others: ['twice'],
    });
    expect(w.service.refusal('off', 'kiro')).toBe(
      'The Kiro account off is switched off. Switch it on in Settings, Logins, or choose another account at the runtime',
    );
    expect(w.service.refusal('soon', 'kiro')).toContain('switched off until');
    expect(w.service.refusal('over', 'kiro')).toBeUndefined();
    expect(w.service.refusal('gone', 'kiro')).toContain('There is no Kiro account gone on this computer');
    expect(w.service.refusal('off', 'codex')).toContain('There is no codex account off');
    expect(w.service.refusal('twice', 'kiro')).toContain('the same name as another login');
  });
  test('a computer that takes none says why', () => {
    expect(world({ refusal: 'Only on Linux' }).service.refusal('kiro-work', 'kiro')).toBe('Only on Linux');
  });
});

describe('who is lent the sign-in', () => {
  test('the plugin of the very tool, and no other, whatever it calls itself', async () => {
    const w = world();
    expect(await w.service.lend('kiro', 'kiro-work')).toEqual({ ok: true, value: LENT });
    const before = w.log.length;
    for (const asker of ['codex', 'runtimes', 'logins', ''])
      expect((await w.service.lend(asker, 'kiro-work')).ok, asker).toBe(false);
    expect((await w.service.lend('kiro', 'another')).ok).toBe(false);
    expect(w.log).toHaveLength(before);
  });
  test('a folder that is not only its own is refused by the account’s name, never by a path', async () => {
    const w = world({ notOwn: ['kiro-work'] });
    const answer = await w.service.lend('kiro', 'kiro-work');
    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.error).toContain('kiro-work is not only its own');
    expect(answer.error).not.toContain('/');
  });
});

describe('the list', () => {
  test('name, the tool’s own yes or no, who uses it, and the next step for one that cannot be used', async () => {
    const w = world({
      files: {
        a: { harness: 'kiro', label: 'Work' },
        b: { harness: 'kiro' },
        c: { harness: 'kiro' },
        d: { harness: 'kiro' },
        e: { harness: 'kiro', disabled: { reason: 'holiday' }, clonedFrom: 'studio' },
      },
      says: { a: 'yes', b: 'no', c: new Error('it broke at /a/place') },
      notOwn: ['d'],
      users: ['z', 'a'],
    });
    const list = ToolLoginListSchema.parse(await w.service.list());
    expect(list.toolLogins.map(row => [row.id as string, row.signedIn, row.problem?.split('.')[0]])).toEqual([
      ['a', 'yes', undefined],
      ['b', 'no', 'The Kiro account b is not signed in'],
      ['c', 'unknown', 'Kiro did not say whether the account c is signed in'],
      [
        'd',
        'unknown',
        'The folder of the Kiro account d is not only its own (there is a link in it), so nothing starts on it',
      ],
      ['e', 'yes', 'The Kiro account e is switched off'],
    ]);
    expect(list.toolLogins[0]).toMatchObject({ label: 'Work', usedBy: ['a', 'z'], tool: 'Kiro' });
    expect(list.toolLogins[4]).toMatchObject({ disabled: { reason: 'holiday' }, clonedFrom: 'studio' });
    expect(JSON.stringify(list)).not.toContain('/a/place');
    // The tool is never run on a folder that is not its own.
    expect(w.log).not.toContain('asked d');
    expect(list.tools).toEqual([{ harness: 'kiro', tool: 'Kiro' }] as never);
  });
  test('nobody can say who uses it: left out; no plugin of the tool: no tool offered', async () => {
    const w = world({ users: new Error('no'), noPlugin: true, refusal: 'x' });
    const list = await w.service.list();
    expect(list.tools).toEqual([]);
    expect(list.toolLogins[0]).not.toHaveProperty('usedBy');
    expect(list.toolLogins[0]?.signedIn).toBe('unknown');
    expect((await world({ refusal: 'Only on Linux' }).service.list()).tools[0]?.refused).toBe('Only on Linux');
  });
  test('what was said last is told without running the tool', () => {
    const w = world({ says: { 'kiro-work': 'no' } });
    expect([w.service.said('kiro-work'), w.service.said('gone')]).toEqual(['no', 'unknown']);
    expect(w.service.all()).toEqual([{ id: 'kiro-work', harness: 'kiro', label: 'Work' }]);
    expect(w.log).toEqual([]);
  });
});

describe('a change', () => {
  test('a new account: its folder is emptied before the name exists', async () => {
    const w = world();
    expect(await w.service.add({ id: id('kiro-two'), harness: 'kiro', label: 'Two' })).toEqual({
      id: id('kiro-two'),
      change: 'added',
    });
    expect(w.log).toEqual(['made kiro.kiro-two', 'wrote kiro-two', 'told kiro-two added']);
  });
  test('the slots of a copied setup: a name and an empty folder each, marked with where they came from; a name that is taken here stays as it is', async () => {
    const w = world({ says: {} });
    expect(
      await w.service.adopt(
        [
          { id: id('kiro-work'), harness: 'kiro', label: 'Theirs' },
          { id: id('kiro-home'), harness: 'kiro', label: 'Home' },
          { id: id('x'), harness: 'codex' },
        ],
        'studio',
      ),
    ).toEqual(['kiro-home']);
    expect(w.files.get('kiro-home')).toEqual({ harness: 'kiro', label: 'Home', clonedFrom: 'studio' });
    expect(w.files.get('kiro-work')).toEqual({ harness: 'kiro', label: 'Work' });
    expect(w.log).toEqual(['made kiro.kiro-home', 'wrote kiro-home', 'told kiro-home added']);
  });
  test('removed, and added again under the same name: while a ferret of the first one is kept its id is not given out, by nobody', async () => {
    const w = world({ keptOn: ['kiro-work'] });
    await w.service.remove('kiro-work');
    w.log.length = 0;
    const again = { id: id('kiro-work'), harness: 'kiro', label: 'Work' };
    await expect(w.service.add(again)).rejects.toMatchObject({
      code: 'tool_login_used',
      message:
        'A ferret here was on an earlier account kiro-work, so this name is not given out again. Choose another name',
    });
    // A copied setup is no way around it.
    expect(await w.service.adopt([again], 'studio')).toEqual([]);
    expect(w.log).toEqual([]);
    expect(w.service.refusal('kiro-work', 'kiro')).toContain('There is no Kiro account kiro-work on this computer');
    expect(await w.service.add({ ...again, id: id('kiro-work-2') })).toMatchObject({ id: 'kiro-work-2' });
  });
  test('nobody can say whether a ferret was on it: nothing is made', async () => {
    const w = world({ keptOn: 'unknown' });
    await expect(w.service.add({ id: id('kiro-two'), harness: 'kiro' })).rejects.toThrow('cannot check right now');
    expect(w.log).toEqual([]);
  });
  test('a taken name, the tool’s own name, a tool that takes none, a computer that takes none: nothing is made', async () => {
    const taken = world({ others: ['mine'] });
    for (const [name, harness, says] of [
      ['kiro-work', 'kiro', 'here already'],
      ['mine', 'kiro', 'here already'],
      ['kiro', 'kiro', 'this computer’s own sign-in'],
      ['x', 'codex', 'takes no accounts of its own'],
    ] as const)
      await expect(taken.service.add({ id: id(name), harness })).rejects.toThrow(says);
    expect(taken.log).toEqual([]);
    await expect(world({ refusal: 'Only on Linux' }).service.add({ id: id('x'), harness: 'kiro' })).rejects.toThrow(
      'Only on Linux',
    );
    const broken = world({ makeFails: true });
    const refused = await broken.service.add({ id: id('x'), harness: 'kiro' }).catch((error: Error) => error.message);
    expect(refused).toBe('The folder of x could not be made; nothing was changed');
    expect(broken.log).toEqual([]);
  });
  test('name and switch: exactly what was asked is written', async () => {
    const w = world({ files: { a: { harness: 'kiro' }, off: { harness: 'kiro', disabled: {} } } });
    await w.service.edit('a', { label: null, disabled: true });
    await w.service.edit('off', { disabled: false });
    expect(w.log).toEqual([
      'patched a {"label":"gone","disabled":{}}',
      'told a edited',
      'patched off {"disabled":"gone"}',
      'told off edited',
    ]);
    await expect(w.service.edit('gone', { disabled: true })).rejects.toMatchObject({ code: 'tool_login_unknown' });
  });
  test('removed: first refused while a runtime or a ferret is on it, or when nobody can say', async () => {
    for (const [options, says] of [
      [{ users: ['one'] }, 'A runtime still uses kiro-work (one)'],
      [{ users: ['one', 'two'] }, 'Runtimes still use kiro-work (one, two)'],
      [{ users: new Error('no') }, 'cannot check what uses kiro-work'],
      [{ ferretOn: true }, 'A ferret is still on kiro-work. Stop it first'],
      [{ ferretOn: 'unknown' }, 'Ferretry cannot check what uses kiro-work right now'],
    ] as const) {
      const w = world(options);
      await expect(w.service.remove('kiro-work')).rejects.toThrow(says);
      expect(w.log).toEqual([]);
    }
  });
  test('removed: a running sign-in ends first, then the name goes, then exactly its folder', async () => {
    const w = world();
    expect(await w.service.remove('kiro-work')).toEqual({ id: id('kiro-work'), change: 'removed' });
    expect(w.log).toEqual([
      'released kiro-work',
      'removed kiro-work',
      'cleared kiro.kiro-work',
      'told kiro-work removed',
    ]);
    expect(await world({ folderStays: true }).service.remove('kiro-work')).toMatchObject({ folderStays: true });
  });
  test('a write that is not made says so, and the folder stays', async () => {
    for (const [outcome, says] of [
      [{ kind: 'held' }, 'the owner’s yes'],
      [{ kind: 'refused', reason: 'would_hold' }, 'the owner’s yes'],
      [{ kind: 'conflict' }, 'changed at the same moment'],
      [{ kind: 'refused', reason: 'unwritable' }, 'could not be written'],
    ] as const) {
      const w = world({ outcome: outcome as unknown as ConfigWriteOutcome });
      await expect(w.service.remove('kiro-work')).rejects.toThrow(says);
      expect(w.log).not.toContain('cleared kiro.kiro-work');
    }
  });
});

describe('an edit of the file itself that opens spending waits for the owner', () => {
  const on: ToolLoginFile = { harness: 'kiro' };
  const off: ToolLoginFile = { harness: 'kiro', disabled: {} };
  const until = (at: string) => ({ harness: 'kiro', disabled: { until: at } }) as ToolLoginFile;
  test('switched on, on sooner, taken away, or given to another tool', () => {
    for (const [before, after] of [
      [off, on],
      [off, until('2027-01-01T00:00:00Z')],
      [until('2027-02-01T00:00:00Z'), until('2027-01-01T00:00:00Z')],
      [on, undefined],
      [on, { harness: 'codex' }],
    ] as const)
      expect(toolLoginLoosens(before, after, { name: 'work' })).toEqual([expect.stringContaining('"work"')]);
    expect(toolLoginLoosens(on, undefined)[0]).toContain('an account');
  });
  test('a new file, a name, a switch-off or a longer one opens nothing', () => {
    for (const [before, after] of [
      [undefined, on],
      [on, { ...on, label: 'Work' }],
      [on, off],
      [until('2027-01-01T00:00:00Z'), until('2027-02-01T00:00:00Z')],
      [until('2027-01-01T00:00:00Z'), off],
    ] as const)
      expect(toolLoginLoosens(before, after)).toEqual([]);
  });
});
