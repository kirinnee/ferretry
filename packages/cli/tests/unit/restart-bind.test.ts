import { describe, expect, test } from 'bun:test';
import {
  bindRefusedSentence,
  decideRestartBind,
  incumbentBindOf,
  movedPortLine,
  restartBindOf,
  startupFailureReason,
  wayBackBind,
} from '../../src/lib/daemon/restart-bind.ts';

const old = (port: number, host = '127.0.0.1', pid = 10) => ({ host, port, pid });

describe('where a restarted daemon binds', () => {
  test('the shell’s FY_PORT, then the home’s port, then the old daemon’s port, then nothing named', () => {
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

  test('a known port is ALWAYS named as --port, the default included, and never put in the new daemon’s environment', () => {
    const none = { shellPort: undefined, homePort: undefined };
    expect(decideRestartBind({ ...none, recorded: old(7457) }).argv).toEqual(['--port', '7457']);
    expect(decideRestartBind({ ...none, recorded: old(7873) }).argv).toEqual(['--port', '7873']);
    expect(decideRestartBind({ ...none, homePort: 9100, recorded: old(7873) }).argv).toEqual(['--port', '9100']);
    expect(decideRestartBind({ shellPort: '7457', homePort: 9100, recorded: old(9100) }).argv).toEqual([
      '--port',
      '7457',
    ]);
    expect(decideRestartBind({ ...none, recorded: undefined }).argv).toEqual([]);
    for (const recorded of [undefined, old(7873)])
      expect(decideRestartBind({ ...none, shellPort: '9000', recorded }).environment).toEqual({});
  });

  test('FY_PORT of 0 goes on as the variable it is; blank is not set; no port at all is refused', () => {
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
    for (const blank of [' ', '', '\t']) {
      const bind = decideRestartBind({ shellPort: blank, homePort: undefined, recorded: old(7873) });
      expect(bind.port?.value).toBe(7873);
      expect(bind.refusal).toBeUndefined();
      expect(bind.environment).toEqual({});
    }
  });

  test('a yaml port of 0 names nothing: the daemon asks the OS itself', () => {
    expect(decideRestartBind({ shellPort: undefined, homePort: 0, recorded: old(7873) }).argv).toEqual([]);
  });

  test('the host is the old daemon’s, handed on only when it is not the daemon’s own default', () => {
    const none = { shellPort: undefined, homePort: undefined };
    expect(decideRestartBind({ ...none, recorded: old(7457) }).argv).toEqual(['--port', '7457']);
    expect(decideRestartBind({ ...none, recorded: old(7873, '0.0.0.0') }).argv).toEqual([
      '--port',
      '7873',
      '--host',
      '0.0.0.0',
    ]);
    expect(decideRestartBind({ ...none, recorded: undefined }).host).toBe('127.0.0.1');
  });

  test('the recorded bind counts only for the daemon that answers: a crashed daemon’s record says nothing', () => {
    const facts = { shellPort: undefined, homePort: undefined, recorded: old(7873, '127.0.0.1', 10) };
    expect(restartBindOf(facts, 10).port?.value).toBe(7873);
    expect(restartBindOf(facts, 11).port).toBeUndefined();
    expect(restartBindOf(facts, undefined).port).toBeUndefined();
    // With no daemon to replace, the port that was once in effect is not named: the file may have dropped it since, and fyd reads it.
    expect(restartBindOf({ ...facts, homePort: 9100 }, undefined).argv).toEqual([]);
    expect(restartBindOf({ ...facts, homePort: 9100 }, 10).argv).toEqual(['--port', '9100']);
    expect(restartBindOf({ ...facts, homePort: 9100, shellPort: '9000' }, undefined).argv).toEqual(['--port', '9000']);
    expect(incumbentBindOf(facts, 10)).toEqual(old(7873));
    expect(incumbentBindOf(facts, 11)).toBeUndefined();
    expect(incumbentBindOf(facts, undefined)).toBeUndefined();
  });

  test('the way back is the old daemon’s own address, whatever the shell and the configuration say now', () => {
    const back = wayBackBind(old(7873, '0.0.0.0'));
    expect(back.argv).toEqual(['--port', '7873', '--host', '0.0.0.0']);
    expect(back.environment).toEqual({});
    expect(back.movesFrom).toBeUndefined();
    expect(back.refusal).toBeUndefined();
  });

  test('a move is said as old port, new port and what named it; no move says nothing', () => {
    const moved = decideRestartBind({ shellPort: '9000', homePort: undefined, recorded: old(7873) });
    expect(movedPortLine('fyd', moved)).toBe('fyd port 7873 -> 9000 (named by FY_PORT in this shell)');
    expect(
      movedPortLine('fyd', decideRestartBind({ shellPort: '7873', homePort: undefined, recorded: old(7873) })),
    ).toBe(undefined);
    expect(
      movedPortLine('fyd', decideRestartBind({ shellPort: undefined, homePort: undefined, recorded: undefined })),
    ).toBe(undefined);
  });

  test('a refused bind names the port, what named it, the reason, and that the old daemon keeps running', () => {
    const moved = decideRestartBind({ shellPort: '9000', homePort: undefined, recorded: old(7873) });
    expect(bindRefusedSentence('fyd', moved, 'is already in use by another process')).toBe(
      'port 9000 (named by FY_PORT in this shell) is already in use by another process, so nothing was changed: fyd keeps running on port 7873',
    );
    expect(bindRefusedSentence('fyd', moved, 'cannot be used: this user is not allowed to bind it')).toContain(
      'port 9000 (named by FY_PORT in this shell) cannot be used: this user is not allowed to bind it, so nothing was changed',
    );
  });
});

describe('why a new daemon died', () => {
  test('a taken port is read out of what the start wrote; anything else is not copied', () => {
    expect(startupFailureReason('error: Failed to start server. Is port 7457 in use?\n', 1)).toEqual({
      port: 7457,
      sentence: 'port 7457 is already in use by another process',
    });
    expect(startupFailureReason('code: "EADDRINUSE"\n', 7600)?.port).toBe(7600);
    expect(startupFailureReason('code: "EADDRINUSE"\n', undefined)?.sentence).toBe(
      'port it was told to use is already in use by another process',
    );
    expect(startupFailureReason('secret=hunter2\n', 7600)).toBeUndefined();
    expect(startupFailureReason(undefined, 7600)).toBeUndefined();
  });
});
