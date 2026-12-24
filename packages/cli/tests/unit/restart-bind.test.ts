import { describe, expect, test } from 'bun:test';
import { decideRestartBind, movedPortLine, startupFailureReason } from '../../src/lib/daemon/restart-bind.ts';

const old = (port: number, host = '127.0.0.1') => ({ host, port, pid: 10 });

describe('where a restarted daemon binds', () => {
  test('the shell’s FY_PORT, then the home’s port, then the old daemon’s port, then the default', () => {
    const base = { shellPort: undefined, homePort: undefined, recorded: old(7873) };
    expect(decideRestartBind(base).port).toEqual({ value: 7873, source: 'the running daemon' });
    expect(decideRestartBind({ ...base, homePort: 9100 }).port).toEqual({
      value: 9100,
      source: 'config/connections.yaml direct.port',
    });
    expect(decideRestartBind({ ...base, homePort: 9100, shellPort: '9000' }).port).toEqual({
      value: 9000,
      source: 'FY_PORT in this shell',
    });
    expect(decideRestartBind({ shellPort: undefined, homePort: undefined, recorded: undefined }).port).toBeUndefined();
  });

  test('only a choice the daemon would not make by itself is handed on, and as --port, never in its environment', () => {
    const none = { shellPort: undefined, homePort: undefined };
    expect(decideRestartBind({ ...none, recorded: old(7457) }).argv).toEqual([]);
    expect(decideRestartBind({ ...none, recorded: old(7873) }).argv).toEqual(['--port', '7873']);
    expect(decideRestartBind({ ...none, homePort: 9100, recorded: old(7873) }).argv).toEqual([]);
    expect(decideRestartBind({ shellPort: '7457', homePort: 9100, recorded: old(9100) }).argv).toEqual([
      '--port',
      '7457',
    ]);
    expect(decideRestartBind({ shellPort: '9100', homePort: 9100, recorded: old(9100) }).argv).toEqual([]);
    for (const recorded of [undefined, old(7873)])
      expect(decideRestartBind({ ...none, shellPort: '9000', recorded }).environment).toEqual({});
  });

  test('FY_PORT of 0 is handed on as it is; one that is no port is refused, and nothing is guessed about either', () => {
    const any = decideRestartBind({ shellPort: '0', homePort: undefined, recorded: old(7873) });
    expect(any.environment).toEqual({ FY_PORT: '0' });
    expect(any.argv).toEqual([]);
    expect(any.port).toBeUndefined();
    expect(any.refusal).toBeUndefined();
    for (const shellPort of ['abc', '70000', '-1', '80.5']) {
      const bind = decideRestartBind({ shellPort, homePort: undefined, recorded: old(7873) });
      expect(bind.refusal).toContain('is not a port number');
      expect(bind.environment).toEqual({});
      expect(bind.movesFrom).toBeUndefined();
    }
    expect(decideRestartBind({ shellPort: ' ', homePort: undefined, recorded: old(7873) }).port?.value).toBe(7873);
  });

  test('the host is the old daemon’s, handed on only when it is not the daemon’s own default', () => {
    const none = { shellPort: undefined, homePort: undefined };
    expect(decideRestartBind({ ...none, recorded: old(7457) }).argv).toEqual([]);
    expect(decideRestartBind({ ...none, recorded: old(7873, '0.0.0.0') }).argv).toEqual([
      '--port',
      '7873',
      '--host',
      '0.0.0.0',
    ]);
    expect(decideRestartBind({ ...none, recorded: undefined }).host).toBe('127.0.0.1');
  });

  test('a move is said as old port, new port and what named it; no move says nothing', () => {
    const moved = decideRestartBind({ shellPort: '9000', homePort: undefined, recorded: old(7873) });
    expect(movedPortLine('fyd', moved)).toBe('fyd port 7873 -> 9000 (named by FY_PORT in this shell)');
    expect(
      movedPortLine('fyd', decideRestartBind({ shellPort: '7873', homePort: undefined, recorded: old(7873) })),
    ).toBe(undefined);
  });
});

describe('why a new daemon died', () => {
  test('a taken port is read out of what the start wrote; anything else is not copied', () => {
    expect(startupFailureReason('error: Failed to start server. Is port 7457 in use?\n', 1)).toEqual({
      port: 7457,
      sentence: 'port 7457 is already in use by another process',
    });
    expect(startupFailureReason('code: "EADDRINUSE"\n', 7600)?.port).toBe(7600);
    expect(startupFailureReason('secret=hunter2\n', 7600)).toBeUndefined();
    expect(startupFailureReason(undefined, 7600)).toBeUndefined();
  });
});
