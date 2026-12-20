import { describe, expect, test } from 'bun:test';
import { installLine, joinMachines, resolveMachine } from '../../contract/index.ts';
import { id, linked, registered } from '../support/machines.ts';

describe('the Machines list: registered workers joined with live links', () => {
  test('online first, then by name; an online machine carries what it can run, an offline one nothing', () => {
    const machines = joinMachines(
      [registered('a', 'Zed box'), registered('b', 'Android VM 1'), registered('c', 'Mac mini')],
      [linked('a', 'Zed box', ['browser', 'proxy']), linked('c', 'Mac mini', ['ios', 'watchos'])],
    );
    expect(machines.map(m => [m.name, m.online, m.capabilities])).toEqual([
      ['Mac mini', true, ['ios', 'watchos']],
      ['Zed box', true, ['browser', 'proxy']],
      ['Android VM 1', false, []],
    ]);
  });

  test('a browser device is not a machine, and a link with no record (just revoked) is not listed', () => {
    const machines = joinMachines([registered('a', 'Phone', 'browser')], [linked('z', 'Ghost', ['android'])]);
    expect(machines).toEqual([]);
  });
});

describe('naming one machine', () => {
  const machines = joinMachines([registered('a', 'Box'), registered('b', 'Box'), registered('c', 'Mac mini')], []);

  test('by id, or by name when exactly one machine has it', () => {
    expect(resolveMachine(machines, id('a'))).toMatchObject({ kind: 'one', machine: { id: id('a') } });
    expect(resolveMachine(machines, 'Mac mini')).toMatchObject({ kind: 'one', machine: { id: id('c') } });
  });

  test('two with one name is ambiguous, and an unknown name is none', () => {
    expect(resolveMachine(machines, 'Box')).toMatchObject({ kind: 'ambiguous' });
    expect(resolveMachine(machines, 'Nope')).toEqual({ kind: 'none' });
  });
});

describe('the install line', () => {
  test('quotes the link for a POSIX shell, so a # or ; or quote in it is not the shell’s', () => {
    expect(installLine('https://x.test/pair#v1;abc')).toBe("fyw register 'https://x.test/pair#v1;abc'");
    expect(installLine("a'b")).toBe(`fyw register 'a'\\''b'`);
  });
});
