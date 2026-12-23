import { describe, expect, test } from 'bun:test';
import { NoDaemonForHome, addressOrAbsence, resolveDaemonUrl } from '../../src/lib/address.ts';
import { ShellError } from '../../src/lib/errors.ts';

const run = { format: 1 as const, socket: '/s', host: '127.0.0.1', port: 7777, pid: 5, version: '5.0.0' };

describe('where the client dials: FY_URL, the run record, the home’s configured port, then 7457', () => {
  test('with no run record the home’s configured port is dialled, never 7457', () => {
    expect(resolveDaemonUrl('', undefined, 7603)).toBe('http://127.0.0.1:7603');
  });
  test('C-50: a configured port 0 never dials another home’s daemon at 7457: the dial is one that cannot answer', () => {
    expect(resolveDaemonUrl('', undefined, 0)).toBe('http://127.0.0.1:0');
  });
  test('the run record (the bind the daemon really took) beats the configured port', () => {
    expect(resolveDaemonUrl('', run, 7603)).toBe('http://127.0.0.1:7777');
  });
  test('FY_URL beats everything', () => {
    expect(resolveDaemonUrl(' http://127.0.0.1:1 ', run, 7603)).toBe('http://127.0.0.1:1');
  });
  test('nothing configured keeps the well-known default', () => {
    expect(resolveDaemonUrl('', undefined, undefined)).toBe('http://127.0.0.1:7457');
    expect(resolveDaemonUrl('', undefined)).toBe('http://127.0.0.1:7457');
  });
});

describe('an explicit FY_HOME with nothing to dial is refused, never sent to 7457 (another home’s daemon)', () => {
  const home = { home: '/tmp/private-test-home', startCommand: 'fy daemon start' };
  test('no FY_URL, no run record, no configured port: the sentence names the home and says it may still be starting', () => {
    expect(() => resolveDaemonUrl('', undefined, undefined, home)).toThrow(NoDaemonForHome);
    expect(() => resolveDaemonUrl('', undefined, undefined, home)).toThrow(
      /no daemon running for \/tmp\/private-test-home: .*still be starting.*start this home's daemon with `fy daemon start`/u,
    );
  });
  test('the refusal is a ShellError, so the router prints its sentence and exits', () => {
    const refusal = new NoDaemonForHome(home.home, home.startCommand);
    expect(refusal).toBeInstanceOf(ShellError);
    expect(refusal.name).toBe('NoDaemonForHome');
    expect(refusal.home).toBe(home.home);
  });
  test('it names the command it was given, so a renamed binary is never told to run `fy`', () => {
    expect(new NoDaemonForHome(home.home, 'ferret daemon start').message).toContain('`ferret daemon start`');
  });
  test('a ferret in its pane is told what is wrong and to tell someone, never to start a daemon or set FY_URL; the code is the same', () => {
    const pane = { ...home, ferret: true as const };
    let said: NoDaemonForHome | undefined;
    try {
      resolveDaemonUrl('', undefined, undefined, pane);
    } catch (error) {
      said = error as NoDaemonForHome;
    }
    expect(said).toBeInstanceOf(NoDaemonForHome);
    expect(said?.message).toContain('/tmp/private-test-home');
    expect(said?.message).toContain('still be starting');
    expect(said?.message).toContain('Tell your lead or the owner.');
    expect(said?.message).not.toContain('daemon start');
    expect(said?.message).not.toContain('FY_URL');
    expect(said?.code).toBe('NoDaemonForHome');
  });
  test('FY_URL still wins outright', () => {
    expect(resolveDaemonUrl('http://127.0.0.1:1', undefined, undefined, home)).toBe('http://127.0.0.1:1');
  });
  test('a run record answers with its own address', () => {
    expect(resolveDaemonUrl('', run, undefined, home)).toBe('http://127.0.0.1:7777');
  });
  test('a configured port is the home’s own daemon and is dialled, 0 included', () => {
    expect(resolveDaemonUrl('', undefined, 7603, home)).toBe('http://127.0.0.1:7603');
    expect(resolveDaemonUrl('', undefined, 0, home)).toBe('http://127.0.0.1:0');
  });
  test('the default home (no explicit home) is unchanged: it IS the daemon that binds 7457', () => {
    expect(resolveDaemonUrl('', undefined, undefined, undefined)).toBe('http://127.0.0.1:7457');
  });
});

describe('addressOrAbsence: a named home with no daemon is an answer, any other failure is not', () => {
  test('an address is passed through', async () => {
    expect(await addressOrAbsence(async () => 'http://127.0.0.1:7777')).toBe('http://127.0.0.1:7777');
  });
  test('the absence is returned as a value, naming the home', async () => {
    const absent = await addressOrAbsence(async () => {
      throw new NoDaemonForHome('/h', 'fy daemon start');
    });
    expect(absent).toBeInstanceOf(NoDaemonForHome);
  });
  test('anything else still throws', async () => {
    await expect(
      addressOrAbsence(async () => {
        throw new Error('disk gone');
      }),
    ).rejects.toThrow('disk gone');
  });
});
