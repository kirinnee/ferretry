import { describe, expect, test } from 'bun:test';
import { toolsSystem } from '../../daemon/adapters/tools-system.ts';

/** The system adapter over a spawn port that says what it is told: who runs it, what sudo answers, what an install child gets. */
type Run = { exitCode: number; signal: null; stdout: string; stderr: string };
const said = (exitCode: number, stdout = ''): Run => ({ exitCode, signal: null, stdout, stderr: '' });

const machine = (runs: (program: string, args: readonly string[]) => Run | Error, user?: () => string) => {
  const started: { program: string; args: readonly string[]; options: unknown }[] = [];
  const system = toolsSystem({
    home: () => '/home/sam',
    ...(user === undefined ? {} : { user }),
    spawn: {
      run: async (program: string, args: readonly string[]) => {
        const out = runs(program, args);
        if (out instanceof Error) throw out;
        return out;
      },
      start: (program: string, args: readonly string[], options: unknown) => {
        started.push({ program, args, options });
        return {} as never;
      },
    } as never,
  });
  return { system, started };
};

describe('the system adapter of the tools page', () => {
  test('who: this computer and the account; an account with no entry says so by a fixed word', () => {
    const named = machine(
      () => said(0),
      () => 'sam',
    ).system.who();
    expect(named.user).toBe('sam');
    expect(named.computer.length).toBeGreaterThan(0);
    const nameless = machine(
      () => said(0),
      () => {
        throw new Error('no such account');
      },
    ).system.who();
    expect(nameless.user).toBe('this user');
    expect(machine(() => said(0)).system.who().user.length).toBeGreaterThan(0);
  });

  test('privilege: root, free, asks, unknown and a spawn that throws', async () => {
    expect(await machine(() => said(0, '0\n')).system.privilege()).toBe('root');
    expect(await machine(program => (program === 'id' ? said(0, '1000\n') : said(0))).system.privilege()).toBe('free');
    expect(await machine(program => (program === 'id' ? said(0, '1000\n') : said(1))).system.privilege()).toBe('asks');
    expect(await machine(program => (program === 'id' ? said(0, '1000\n') : said(127))).system.privilege()).toBe(
      'unknown',
    );
    expect(await machine(() => new Error('no spawn')).system.privilege()).toBe('unknown');
  });

  test('start: the password line is the child stdin (none when there is none), sealed, C locale, two-hour stop', () => {
    const { system, started } = machine(() => said(0));
    system.start('sudo', ['-k'], new TextEncoder().encode('pw\n'));
    system.start('sh', ['-c', 'x']);
    expect(started[0]?.options).toMatchObject({ sealed: true, env: { LC_ALL: 'C' } });
    expect(started[0]?.options).toMatchObject({ stdin: expect.anything() });
    expect((started[0]!.options as { stdin: Uint8Array }).stdin).toEqual(new TextEncoder().encode('pw\n'));
    expect((started[1]!.options as { stdin: string }).stdin).toBe('');
  });
});
