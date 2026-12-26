import { describe, expect, it } from 'bun:test';
import {
  clearStartState,
  guessComputer,
  readStartState,
  shortStartAddress,
  START_STATE_KEY,
  type StartState,
  type StartStorage,
  startSteps,
  writeStartState,
} from '../../../app/lib/start-state.ts';

const memory = (initial: Record<string, string> = {}): StartStorage & { readonly held: Map<string, string> } => {
  const held = new Map(Object.entries(initial));
  return {
    held,
    getItem: key => held.get(key) ?? null,
    setItem: (key, value) => void held.set(key, value),
    removeItem: key => void held.delete(key),
  };
};

describe('the steps of one choice', () => {
  it('have a Start step only where the install line does not start Ferretry (Homebrew and Nix)', () => {
    expect(startSteps({ computer: 'debian', nix: false }, 'v5.0.1')).toEqual(['computer', 'install', 'pair']);
    expect(startSteps({ computer: 'fedora', nix: false }, undefined)).toEqual(['computer', 'install', 'pair']);
    expect(startSteps({ computer: 'mac', nix: false }, 'v5.0.1')).toEqual(['computer', 'install', 'start', 'pair']);
    expect(startSteps({ computer: 'linux', nix: true }, undefined)).toEqual(['computer', 'install', 'start', 'pair']);
  });

  it('have NO Start step for a Mac on a preview build, which has no cask and gets the script', () => {
    expect(startSteps({ computer: 'mac', nix: false }, undefined)).toEqual(['computer', 'install', 'pair']);
    expect(startSteps({ computer: 'mac', nix: false }, 'v5-preview')).toEqual(['computer', 'install', 'pair']);
  });
});

describe('the kept step', () => {
  it('is written as one small versioned key holding the step, the computer and the Nix switch, and nothing else', () => {
    const storage = memory();
    writeStartState(storage, { step: 'install', computer: 'fedora', nix: true });
    expect([...storage.held.keys()]).toEqual([START_STATE_KEY]);
    expect(JSON.parse(storage.held.get(START_STATE_KEY) ?? '')).toEqual({
      v: 1,
      step: 'install',
      computer: 'fedora',
      nix: true,
    });
    expect(readStartState(storage, 'debian')).toEqual({ step: 'install', computer: 'fedora', nix: true });
  });

  it('holds no code, link or address: a state with any other field loses it on the way back', () => {
    const storage = memory({
      [START_STATE_KEY]: JSON.stringify({ v: 1, step: 'pair', computer: 'mac', nix: false, code: '7F3K-Q2ND' }),
    });
    const read = readStartState(storage, 'debian');
    expect(Object.keys(read).sort()).toEqual(['computer', 'nix', 'step']);
    writeStartState(storage, read);
    expect(storage.held.get(START_STATE_KEY)).not.toContain('7F3K');
  });

  it('is step 1 with the guessed computer for missing, foreign, damaged or unreadable storage, never an error', () => {
    const fresh: StartState = { step: 'computer', computer: 'debian', nix: false };
    expect(readStartState(undefined, 'debian')).toEqual(fresh);
    expect(readStartState(memory(), 'debian')).toEqual(fresh);
    for (const raw of [
      'not json',
      'null',
      '{"v":2,"step":"pair","computer":"mac","nix":false}',
      '{"v":1,"step":"nowhere","computer":"mac","nix":false}',
      '{"v":1,"step":"pair","computer":"windows","nix":false}',
      '{"v":1,"step":"pair","computer":"mac","nix":"yes"}',
    ])
      expect(readStartState(memory({ [START_STATE_KEY]: raw }), 'debian')).toEqual(fresh);
    const throwing: StartStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('full');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readStartState(throwing, 'mac')).toEqual({
      step: 'computer',
      computer: 'mac',
      nix: false,
    } satisfies StartState);
    expect(writeStartState(throwing, fresh)).toBe(false);
    expect(writeStartState(undefined, fresh)).toBe(false);
    // a store that takes the write and gives something else back did not keep it
    const forgetful: StartStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    expect(writeStartState(forgetful, fresh)).toBe(false);
    expect(writeStartState(memory(), fresh)).toBe(true);
    expect(() => clearStartState(throwing)).not.toThrow();
  });

  it('is cleared when a pairing worked', () => {
    const storage = memory();
    writeStartState(storage, { step: 'pair', computer: 'mac', nix: false });
    clearStartState(storage);
    expect(storage.held.size).toBe(0);
  });
});

describe('the guessed computer', () => {
  it('is a Mac for a Mac or an iPhone, Fedora for a Fedora browser, and Ubuntu or Debian otherwise', () => {
    expect(guessComputer('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('mac');
    expect(guessComputer('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('mac');
    expect(guessComputer('Mozilla/5.0 (X11; Fedora; Linux x86_64)')).toBe('fedora');
    expect(guessComputer('Mozilla/5.0 (X11; Ubuntu; Linux x86_64)')).toBe('debian');
    expect(guessComputer('Mozilla/5.0 (Linux; Android 14)')).toBe('debian');
    expect(guessComputer(undefined)).toBe('debian');
  });
});

describe('the short address', () => {
  it("is this page's own host and /start, without https, never written in", () => {
    expect(shortStartAddress('https://app.example.test/start?step=install')).toBe('app.example.test/start');
    expect(shortStartAddress('http://127.0.0.1:7457/start')).toBe('127.0.0.1:7457/start');
    expect(shortStartAddress('not an address')).toBe('/start');
  });
});
