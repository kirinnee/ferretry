import { describe, expect, test } from 'bun:test';
import type { LinkedStart } from '../../../contract/bus/index.ts';
import type { LinkAllowedFolder, LinkedLaunchInput, LinkedPane, LinkedStarted } from '../../../contract/host-link.ts';
import {
  createLinkedFerrets,
  type LinkedFerretsPorts,
  paneEnvironment,
  SOCKET_PATH_MAX,
  socketRefusal,
} from '../../../host/link/lib/linked-ferrets.ts';

const FOLDER: LinkAllowedFolder = { path: '/srv/work', identity: '1:2:3', harness: ['claude-code'], auto: false };
const asked = (more: Partial<LinkedStart> = {}): LinkedStart => ({
  ferret: 'f1',
  harness: 'claude-code',
  mode: 'interactive',
  conversation: { kind: 'new', id: '0f0e3b4a-1111-4222-8333-944445555666' },
  instructions: 'Be brief.',
  folder: { name: 'work', identity: '1:2:3' },
  ...more,
});

/** How many homes still hold something of a launch. */
const held = (homes: ReadonlyMap<string, ReadonlyMap<string, string>>): number =>
  [...homes.values()].filter(files => [...files.keys()].some(name => name !== 'projects')).length;

function machine() {
  const did: string[] = [];
  const homes = new Map<string, Map<string, string>>();
  const running = new Set<string>();
  const state = {
    folder: FOLDER as LinkAllowedFolder | { refused: string },
    built: undefined as string | undefined,
    buildThrows: false,
    started: {} as LinkedStarted,
    startThrows: false,
    stuck: false,
    removeFails: false,
    input: undefined as LinkedLaunchInput | undefined,
    pane: undefined as LinkedPane | undefined,
  };
  const ports: LinkedFerretsPorts = {
    folder: async () => state.folder,
    launches: [
      {
        harness: 'claude-code',
        keeps: ['projects'],
        build: async input => {
          state.input = input;
          await input.write('memory.md', input.instructions);
          if (state.buildThrows) throw new Error('disk full');
          if (state.built !== undefined) return { failed: state.built };
          return { command: ['env', 'claude'], execChain: ['env', 'claude'] };
        },
      },
    ],
    panes: {
      start: async pane => {
        state.pane = pane;
        did.push(`start ${pane.ferret}`);
        if (state.startThrows) throw new Error('tmux went away');
        if (state.started.failed === undefined) running.add(pane.ferret);
        return state.started;
      },
      stop: async (ferret, how) => {
        did.push(`stop ${ferret} ${how}`);
        if (!state.stuck) running.delete(ferret);
        return !state.stuck;
      },
      alive: async ferret => running.has(ferret),
    },
    homes: {
      make: async (ferret, keep) => {
        const path = `/state/homes/${ferret}`;
        homes.set(path, new Map([...(homes.get(path) ?? [])].filter(([name]) => keep.includes(name))));
        return path;
      },
      write: async (home, name, text) => void homes.get(home)?.set(name, text),
      clear: async (ferret, keep) => {
        if (state.removeFails) throw new Error('busy');
        const home = homes.get(`/state/homes/${ferret}`);
        for (const name of home?.keys() ?? []) if (!keep.includes(name)) home?.delete(name);
      },
      list: async () => [...homes.keys()].map(path => path.slice(path.lastIndexOf('/') + 1)),
    },
    which: program => `/usr/bin/${program}`,
    environment: { HOME: '/home/box', CLAUDE_CONFIG_DIR: '/home/box/.c' },
    say: line => void did.push(`say ${line}`),
  };
  return { ferrets: createLinkedFerrets(ports), did, homes, running, state };
}

describe('the environment of a pane on a linked machine', () => {
  test('is the allow list and the locale, never a key, a proxy, an agent socket or a Ferretry name', () => {
    expect(
      paneEnvironment({
        HOME: '/home/box',
        PATH: '/usr/bin',
        LANG: 'C.UTF-8',
        LC_ALL: 'C',
        LC_CTYPE: 'C',
        TERM: 'xterm',
        SHELL: '/bin/sh',
        USER: 'box',
        LOGNAME: 'box',
        TMPDIR: '/tmp',
        ANTHROPIC_API_KEY: 'x',
        OPENAI_API_KEY: 'x',
        HTTPS_PROXY: 'x',
        SSH_AUTH_SOCK: 'x',
        FY_HOME: 'x',
        CLAUDE_CONFIG_DIR: 'x',
        TMUX: 'x',
        LC_: 'x',
      }),
    ).toEqual({
      HOME: '/home/box',
      PATH: '/usr/bin',
      LANG: 'C.UTF-8',
      LC_ALL: 'C',
      LC_CTYPE: 'C',
      TERM: 'xterm',
      SHELL: '/bin/sh',
      USER: 'box',
      LOGNAME: 'box',
      TMPDIR: '/tmp',
    });
  });

  test('a socket path is measured in bytes and refused when too long', () => {
    expect(socketRefusal(`/${'a'.repeat(SOCKET_PATH_MAX - 1)}`)).toBeUndefined();
    expect(socketRefusal(`/${'a'.repeat(SOCKET_PATH_MAX)}`)).toContain('too long');
    expect(socketRefusal(`/${'é'.repeat(SOCKET_PATH_MAX / 2)}`)).toContain('too long');
  });
});

describe('starting a ferret on a linked machine', () => {
  test('builds into a home of its own and starts in the folder this machine resolved', async () => {
    const { ferrets, state, homes } = machine();
    expect(await ferrets.start(asked({ model: 'opus', effort: 'high', prompt: 'hello' }))).toEqual({});
    expect(state.input).toMatchObject({
      home: '/state/homes/f1',
      cwd: '/srv/work',
      model: 'opus',
      effort: 'high',
      instructions: 'Be brief.',
    });
    expect(state.input?.which('claude')).toBe('/usr/bin/claude');
    expect(state.input?.hostEnvironment.CLAUDE_CONFIG_DIR).toBe('/home/box/.c');
    expect(state.pane).toEqual({
      ferret: 'f1',
      command: ['env', 'claude'],
      cwd: '/srv/work',
      execChain: ['env', 'claude'],
      harness: 'claude-code',
      prompt: 'hello',
    });
    expect(homes.get('/state/homes/f1')?.get('memory.md')).toBe('Be brief.');
  });

  test.each([
    ['a harness with no half', {}, { harness: 'codex' }, 'cannot run codex'],
    ['a folder taken back', { folder: { refused: 'work was taken back' } }, {}, 'work was taken back'],
    ['another folder there', {}, { folder: { name: 'work', identity: '9:9:9' } }, 'another folder is at work now'],
    [
      'a harness the folder is not allowed for',
      { folder: { ...FOLDER, harness: ['codex'] } },
      {},
      'not allowed for claude-code',
    ],
    ['an auto ferret where none was allowed', {}, { mode: 'auto' as const }, 'not allowed for auto ferrets'],
  ])('refuses %s, and makes nothing', async (_name, state_, more, why) => {
    const { ferrets, state, did, homes } = machine();
    Object.assign(state, state_);
    expect((await ferrets.start(asked(more))).failed).toContain(why);
    expect(did).toEqual([]);
    expect(held(homes)).toBe(0);
  });

  test('takes an auto ferret where auto was allowed', async () => {
    const { ferrets, state } = machine();
    state.folder = { ...FOLDER, auto: true };
    expect(await ferrets.start(asked({ mode: 'auto' }))).toEqual({});
  });

  test('a resume finds the conversation of the launch before, and nothing else of it', async () => {
    const { ferrets, homes } = machine();
    await ferrets.start(asked());
    homes.get('/state/homes/f1')?.set('projects', 'the conversation');
    homes.get('/state/homes/f1')?.set('settings.json', '{}');
    await ferrets.stop('f1', 'now');
    expect([...(homes.get('/state/homes/f1')?.keys() ?? [])]).toEqual(['projects']);
    await ferrets.start(asked({ conversation: { kind: 'resume', id: asked().conversation.id } }));
    expect([...(homes.get('/state/homes/f1')?.keys() ?? [])]).toEqual(['projects', 'memory.md']);
  });

  test.each([
    ['the half refuses it', { built: 'Claude Code is not found' }, 'Claude Code is not found'],
    ['the half fails', { buildThrows: true }, 'could not be prepared'],
    ['the pane was certainly not made', { started: { failed: 'no tmux' } }, 'no tmux'],
  ])('says why and leaves no home when %s', async (_name, state_, why) => {
    const { ferrets, state, homes } = machine();
    Object.assign(state, state_);
    expect((await ferrets.start(asked())).failed).toContain(why);
    expect(held(homes)).toBe(0);
  });

  test('cannot tell when the panes throw: the home stays, and nothing is said to have failed', async () => {
    const { ferrets, state, homes } = machine();
    state.startThrows = true;
    await expect(ferrets.start(asked())).rejects.toThrow('tmux went away');
    expect(held(homes)).toBe(1);
  });
});

describe('the homes go with their ferrets', () => {
  test('a stop removes it once nothing runs, and keeps it while something does', async () => {
    const { ferrets, state, homes } = machine();
    await ferrets.start(asked());
    state.stuck = true;
    expect(await ferrets.stop('f1', 'now')).toBe(false);
    expect(held(homes)).toBe(1);
    state.stuck = false;
    expect(await ferrets.stop('f1', 'polite')).toBe(true);
    expect(held(homes)).toBe(0);
  });

  test('one found gone loses its home; at the start of the host, only the homes with nothing running go', async () => {
    const { ferrets, running, homes } = machine();
    await ferrets.start(asked());
    await ferrets.start(asked({ ferret: 'f2' }));
    expect(await ferrets.alive('f1')).toBe(true);
    running.delete('f1');
    await ferrets.sweep();
    expect([...homes].filter(([, files]) => files.size > 0).map(([path]) => path)).toEqual(['/state/homes/f2']);
    running.delete('f2');
    expect(await ferrets.alive('f2')).toBe(false);
    expect(held(homes)).toBe(0);
  });

  test('a home that cannot be removed is said, and changes no answer', async () => {
    const { ferrets, state, did } = machine();
    await ferrets.start(asked());
    state.removeFails = true;
    expect(await ferrets.stop('f1', 'now')).toBe(true);
    expect(did.at(-1)).toBe('say the home of ferret f1 could not be cleared');
  });
});
