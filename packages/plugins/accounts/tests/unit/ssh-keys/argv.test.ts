import { describe, expect, test } from 'bun:test';
import { destinationOf, forbiddenOption, readSshArgv, safeOptionArgs } from '../../../daemon/lib/ssh-keys/argv.ts';

const read = (...argv: string[]) => {
  const parsed = readSshArgv(argv);
  if (parsed === undefined) throw new Error('unreadable');
  return parsed;
};

describe('reading what a ferret typed after ssh', () => {
  test('finds the destination after flags that take a word, and keeps the remote command whole', () => {
    const parsed = read('-p', '2222', '-v', 'deploy@box', 'ls', '-la', '/srv');
    expect(parsed.destination).toBe('deploy@box');
    expect(parsed.command).toEqual(['ls', '-la', '/srv']);
    expect(parsed.options).toEqual([{ flag: 'p', word: '2222' }, { flag: 'v' }]);
  });

  test('reads a cluster of flags and a flag whose word is glued on (-vp22, -ldeploy)', () => {
    expect(read('-vp22', 'box').options).toEqual([{ flag: 'v' }, { flag: 'p', word: '22' }]);
    expect(read('-ldeploy', 'box').options).toEqual([{ flag: 'l', word: 'deploy' }]);
  });

  test('a word after -- is the destination even when it looks like a flag; nothing after it is read as an option', () => {
    const parsed = read('--', 'deploy@box', '-oProxyCommand=x');
    expect(parsed.destination).toBe('deploy@box');
    expect(parsed.command).toEqual(['-oProxyCommand=x']);
  });

  test('an option cut short, or a flag ssh does not have, is unreadable', () => {
    expect(readSshArgv(['-p'])).toBeUndefined();
    expect(readSshArgv(['-Z', 'box'])).toBeUndefined();
    expect(readSshArgv(['-vp'])).toBeUndefined();
  });

  test('no destination at all is still readable (plain ssh prints its usage)', () => {
    expect(read('-v').destination).toBeUndefined();
    expect(read().destination).toBeUndefined();
    expect(destinationOf(read('-v'))).toBeUndefined();
  });
});

describe('where the destination says to connect', () => {
  test('user@host, -l and -p, lower-cased, port 22 written as absent', () => {
    expect(destinationOf(read('Deploy@Box.Example'))).toEqual({ user: 'Deploy', host: 'box.example' });
    expect(destinationOf(read('-l', 'ops', '-p', '22', 'box'))).toEqual({ user: 'ops', host: 'box' });
    expect(destinationOf(read('-p', '2200', 'a@box'))).toEqual({ user: 'a', host: 'box', port: 2200 });
  });

  test('an ssh:// address carries its own port, and -p wins over it', () => {
    expect(destinationOf(read('ssh://a@box:2022/'))).toEqual({ user: 'a', host: 'box', port: 2022 });
    expect(destinationOf(read('-p', '2200', 'ssh://a@box:2022'))).toEqual({ user: 'a', host: 'box', port: 2200 });
  });

  test('a host that is not a plain name, or a port that is not a number, is nobody’s server', () => {
    expect(destinationOf(read('a@[::1]'))).toBeUndefined();
    expect(destinationOf(read('a@-oProxyCommand=x'))).toBeUndefined();
    expect(destinationOf(read('-p', 'x', 'a@box'))).toBeUndefined();
  });

  test('no user anywhere reads as no user', () => {
    expect(destinationOf(read('box'))).toEqual({ host: 'box' });
    expect(destinationOf(read('-l', '', 'box'))).toEqual({ host: 'box' });
  });
});

describe('the options a connection that uses a Ferretry key allows', () => {
  test('-p, -l and the harmless list pass, and are passed on as typed', () => {
    const parsed = read('-p', '2222', '-l', 'ops', '-q', '-o', 'ConnectTimeout=5', '-o', 'BatchMode yes', 'box');
    expect(forbiddenOption(parsed)).toBeUndefined();
    expect(safeOptionArgs(parsed)).toEqual(['-q', '-o', 'ConnectTimeout=5', '-o', 'BatchMode yes']);
  });

  test('anything that could reroute the key or the connection is named back to the ferret', () => {
    expect(forbiddenOption(read('-A', 'box'))).toBe('-A');
    expect(forbiddenOption(read('-i', '/tmp/key', 'box'))).toBe('-i /tmp/key');
    expect(forbiddenOption(read('-J', 'jump', 'box'))).toBe('-J jump');
    expect(forbiddenOption(read('-F', 'x', 'box'))).toBe('-F x');
    expect(forbiddenOption(read('-L', '1:2:3', 'box'))).toBe('-L 1:2:3');
    expect(forbiddenOption(read('-o', 'ProxyCommand=nc x', 'box'))).toBe('-o ProxyCommand=nc x');
    expect(forbiddenOption(read('-o', 'ServerAliveInterval=5 ProxyCommand=nc', 'box'))).toBe(
      '-o ServerAliveInterval=5 ProxyCommand=nc',
    );
    expect(forbiddenOption(read('-oStrictHostKeyChecking=no', 'box'))).toBe('-o StrictHostKeyChecking=no');
    expect(forbiddenOption(read('-o', '', 'box'))).toBe('-o');
  });
});
