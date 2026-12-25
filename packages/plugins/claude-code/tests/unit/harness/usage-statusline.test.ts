import { afterEach, beforeEach, describe, it } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { homeText } from '../../../daemon/lib/harness/launch.ts';
import {
  ownStatusLineCommand,
  USAGE_MIN_SECONDS,
  USAGE_STAMP_FILE,
  usageStatusLine,
} from '../../../daemon/lib/harness/statusline.ts';

let folder = '';
let fy = '';
let calls = '';
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'usage-statusline-'));
  fy = join(folder, 'fy-stand-in');
  calls = join(folder, 'calls');
  // A stand-in for `fy`: it notes the login it was handed and what it was asked, then runs the `--then` command with its stdin.
  writeFileSync(
    fy,
    ['#!/bin/sh', 'echo "$FY_CREDENTIAL $*" >>"$CALLS"', 'if [ "$2" = "--then" ]; then exec sh -c "$3"; fi'].join('\n'),
  );
  chmodSync(fy, 0o755);
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Runs the command as Claude does: through `sh`, the payload on stdin. */
const run = (command: string, stdin = '{}'): { out: string; code: number } => {
  const done = Bun.spawnSync(['sh', '-c', command], {
    stdin: new TextEncoder().encode(stdin),
    env: { PATH: process.env.PATH ?? '', CALLS: calls, FY_CREDENTIAL: 'another-login' },
  });
  return { out: done.stdout.toString(), code: done.exitCode };
};
const starts = (): string[] => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []);

describe('the status line a launch carries', () => {
  it('should hand the login the daemon named to fy, whatever the ferret sets', () => {
    const line = usageStatusLine({ fyCommand: fy, login: 'claude-main', stamp: join(folder, USAGE_STAMP_FILE) });

    should(run(line.command).code).equal(0);

    should(starts()).eql(['claude-main statusline']);
  });

  it('should start fy at most once in 30 seconds, and start it again after that', () => {
    const stamp = join(folder, USAGE_STAMP_FILE);
    const line = usageStatusLine({ fyCommand: fy, login: 'claude-main', stamp });

    run(line.command);
    run(line.command);
    run(line.command);
    should(starts().length).equal(1);

    const old = Math.floor(Date.now() / 1000) - USAGE_MIN_SECONDS - 1;
    writeFileSync(stamp, `${old}\n`);
    run(line.command);
    should(starts().length).equal(2);
  });

  it('should still start fy when the stamp is unreadable, damaged or from the future', () => {
    const stamp = join(folder, USAGE_STAMP_FILE);
    const line = usageStatusLine({ fyCommand: fy, login: 'claude-main', stamp });

    writeFileSync(stamp, 'not a number');
    run(line.command);
    writeFileSync(stamp, `${Math.floor(Date.now() / 1000) + 3600}\n`);
    run(line.command);

    should(starts().length).equal(2);
  });

  it('should print nothing, and read the whole input, when it is throttled and the person has no line of their own', () => {
    const line = usageStatusLine({ fyCommand: fy, login: 'claude-main', stamp: join(folder, USAGE_STAMP_FILE) });

    run(line.command);
    const second = run(line.command, 'x'.repeat(200_000));

    should(second).eql({ out: '', code: 0 });
  });

  it('should run the person\'s own line every time with the same input and keep its output and exit code', () => {
    const own = 'cat; echo " | mine"; exit 3';
    const line = usageStatusLine({ fyCommand: fy, login: 'claude-main', stamp: join(folder, USAGE_STAMP_FILE), own });

    const first = run(line.command, 'turn-json');
    const second = run(line.command, 'turn-json');

    should(first).eql({ out: 'turn-json | mine\n', code: 3 });
    should(second).eql({ out: 'turn-json | mine\n', code: 3 });
    should(starts().length).equal(1);
  });

  it('should keep a quote inside the login, the stamp path or the person\'s line from escaping its word', () => {
    const stamp = join(folder, "it's a stamp");
    const line = usageStatusLine({ fyCommand: fy, login: "a'b; touch " + join(folder, 'pwned'), stamp, own: "echo 'hi'" });

    run(line.command);

    should(existsSync(join(folder, 'pwned'))).equal(false);
    should(starts()).eql(["a'b; touch " + join(folder, 'pwned') + ' statusline --then echo \'hi\'']);
  });
});

describe('ownStatusLineCommand', () => {
  it('should read the command of a settings document, and nothing from any other shape', () => {
    should(ownStatusLineCommand({ statusLine: { type: 'command', command: 'my-line' } })).equal('my-line');
    should(ownStatusLineCommand({ statusLine: { command: '  ' } })).equal(undefined);
    should(ownStatusLineCommand({ statusLine: 'my-line' })).equal(undefined);
    should(ownStatusLineCommand(null)).equal(undefined);
    should(ownStatusLineCommand({})).equal(undefined);
  });
});

describe('the overlay of a launch', () => {
  const base = {
    folder: '/work',
    permissionMode: 'auto' as const,
    instructions: [],
    parts: [],
    settings: new Map(),
    hooks: new Map(),
    fyCommand: '/bin/fy',
  };
  const overlayOf = (extra: Record<string, unknown>): Record<string, unknown> =>
    JSON.parse(homeText({ ...base, ...extra } as never).overlay) as Record<string, unknown>;

  it('should carry the status line of the login the launch is on, stamped in the ferret\'s own home', () => {
    const overlay = overlayOf({ login: 'claude-main', home: '/homes/f1' });

    should(overlay.statusLine).eql(
      usageStatusLine({ fyCommand: '/bin/fy', login: 'claude-main', stamp: '/homes/f1/usage-stamp' }),
    );
  });

  it('should carry none without a login or without a home', () => {
    should(overlayOf({ home: '/homes/f1' }).statusLine).equal(undefined);
    should(overlayOf({ login: 'claude-main' }).statusLine).equal(undefined);
    should(overlayOf({ login: '', home: '/homes/f1' }).statusLine).equal(undefined);
  });

  it('should chain the person\'s own status line from their settings, and never write it into the settings file', () => {
    const settings = new Map([['mine', { settings: { statusLine: { type: 'command', command: 'my-line' } } }]]);
    const text = homeText({ ...base, settings, login: 'claude-main', home: '/homes/f1' } as never);

    should((JSON.parse(text.overlay) as { statusLine: { command: string } }).statusLine.command).containEql(
      "--then 'my-line'",
    );
    should((JSON.parse(text.settings) as { statusLine: unknown }).statusLine).eql({ type: 'command', command: 'my-line' });
  });
});
