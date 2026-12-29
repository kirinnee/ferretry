import { describe, expect, test } from 'bun:test';
import type { ChildHandle, SpawnOptions, SpawnPort } from '../../../contract/ports.ts';
import { allowSlices, inSlice } from '../../../host/slices.ts';

const SLICE = 'ferretry_fleet-voice.slice';

/** The port behind the rule: it writes down what reached it. */
function behind() {
  const reached: [string, SpawnOptions | undefined][] = [];
  const port = {
    run: async (program: string, _args: readonly string[], options?: SpawnOptions) => {
      reached.push([program, options]);
      return { exitCode: 0, signal: null, stdout: '', stderr: '' };
    },
    runBytes: async (program: string, _args: readonly string[], options?: SpawnOptions) => {
      reached.push([program, options]);
      return {} as never;
    },
    start: (program: string, _args: readonly string[], options?: SpawnOptions) => {
      reached.push([program, options]);
      return { pid: 1 } as ChildHandle;
    },
  } satisfies SpawnPort;
  return { reached, port };
}

describe('a child in a slice of its own below the ferrets', () => {
  test('starts in the slice whose last word the manifest declares', () => {
    const { reached, port } = behind();
    expect(allowSlices('voice', ['voice'], port).start('/bin/fyd', ['x'], { slice: SLICE, extraPipes: 1 }).pid).toBe(1);
    expect(reached).toEqual([['/bin/fyd', { slice: SLICE, extraPipes: 1 }]]);
  });

  test.each([
    ['an undeclared one', undefined, SLICE],
    ['another word', ['voice'], 'ferretry_fleet-browser.slice'],
    ["a ferret's", ['voice'], 'ferretry_fleet-my1\\x2dvoice.slice'],
    ['one outside the ferrets', ['voice'], 'app-voice.slice'],
    ['one with an option in it', ['voice'], 'x --property=MemoryMax=1 _fleet-voice.slice'],
  ])('refuses %s before anything starts', (_what, declared, slice) => {
    const { reached, port } = behind();
    expect(() => allowSlices('voice', declared, port).start('/bin/fyd', [], { slice })).toThrow(
      `voice may not start fyd in ${slice}: its manifest does not declare that slice.`,
    );
    expect(reached).toEqual([]);
  });

  test('refuses one that is also for a ferret or detached, and one that is only run', async () => {
    const { reached, port } = behind();
    const voice = allowSlices('voice', ['voice'], port);
    expect(() => voice.start('/bin/fyd', [], { slice: SLICE, forFerret: 'f-1' as never })).toThrow('at once');
    expect(() => voice.start('/bin/fyd', [], { slice: SLICE, detached: true })).toThrow('at once');
    await expect(voice.run('/bin/fyd', [], { slice: SLICE })).rejects.toThrow('only with start');
    await expect(voice.runBytes('/bin/fyd', [], { slice: SLICE })).rejects.toThrow('only with start');
    expect(reached).toEqual([]);
  });

  test('leaves every call without a slice alone', async () => {
    const { reached, port } = behind();
    const other = allowSlices('other', undefined, port);
    await other.run('git', []);
    await other.runBytes('git', []);
    other.start('git', []);
    expect(reached.map(([program]) => program)).toEqual(['git', 'git', 'git']);
  });

  test('is a scope that execs the program in place, so its pid and its pipes stay', () => {
    expect(inSlice(SLICE, '/bin/fyd', ['--plugin-child', 'voice-host'])).toEqual([
      'systemd-run',
      '--user',
      '--scope',
      '--quiet',
      '--collect',
      `--slice=${SLICE}`,
      '--',
      '/bin/fyd',
      '--plugin-child',
      'voice-host',
    ]);
  });
});
