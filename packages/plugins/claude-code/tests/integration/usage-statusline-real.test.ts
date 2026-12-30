import { afterEach, beforeEach, describe, it } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { USAGE_MIN_SECONDS, usageStampFile, usageStatusLine } from '../../daemon/lib/harness/statusline.ts';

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
const TURN = '{"rate_limits":{"five_hour":{"used_percentage":96}}}';
const run = (command: string, stdin = TURN): { out: string; code: number } => {
  const done = Bun.spawnSync(['sh', '-c', command], {
    stdin: new TextEncoder().encode(stdin),
    env: { PATH: process.env.PATH ?? '', CALLS: calls, FY_CREDENTIAL: 'another-login' },
  });
  return { out: done.stdout.toString(), code: done.exitCode };
};
const starts = (): string[] => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []);

describe('the status line a launch carries', () => {
  it('should hand the login the daemon named to fy, whatever the ferret sets', () => {
    const line = usageStatusLine({
      fyCommand: fy,
      login: 'claude-main',
      stamp: join(folder, usageStampFile('claude-main')),
    });

    should(run(line.command).code).equal(0);

    should(starts()).eql(['claude-main statusline']);
  });

  it('should start fy at most once in 30 seconds, and start it again after that', () => {
    const stamp = join(folder, usageStampFile('claude-main'));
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

  it('should start fy for the first number of another login, however short ago it was started', () => {
    for (const login of ['claude-main', 'claude-second', 'claude-second'])
      run(usageStatusLine({ fyCommand: fy, login, stamp: join(folder, usageStampFile(login)) }).command);

    should(starts()).eql(['claude-main statusline', 'claude-second statusline']);
  });

  it('should still start fy when the stamp is unreadable, damaged or from the future', () => {
    const stamp = join(folder, usageStampFile('claude-main'));
    const line = usageStatusLine({ fyCommand: fy, login: 'claude-main', stamp });

    writeFileSync(stamp, 'not a number');
    run(line.command);
    writeFileSync(stamp, `${Math.floor(Date.now() / 1000) + 3600}\n`);
    run(line.command);

    should(starts().length).equal(2);
  });

  it('should print nothing, and read the whole input, when it is throttled and the person has no line of their own', () => {
    const line = usageStatusLine({
      fyCommand: fy,
      login: 'claude-main',
      stamp: join(folder, usageStampFile('claude-main')),
    });

    run(line.command);
    const second = run(line.command, `${TURN}${'x'.repeat(200_000)}`);

    should(second).eql({ out: '', code: 0 });
  });

  it("should run the person's own line every time with the same input and keep its output and exit code", () => {
    const own = 'cat; echo " | mine"; exit 3';
    const line = usageStatusLine({
      fyCommand: fy,
      login: 'claude-main',
      stamp: join(folder, usageStampFile('claude-main')),
      own,
    });

    const first = run(line.command, `${TURN} turn-json`);
    const second = run(line.command, `${TURN} turn-json`);

    should(first).eql({ out: `${TURN} turn-json | mine\n`, code: 3 });
    should(second).eql({ out: `${TURN} turn-json | mine\n`, code: 3 });
    should(starts().length).equal(1);
  });

  it("should keep a quote inside the login, the stamp path or the person's line from escaping its word", () => {
    const stamp = join(folder, "it's a stamp");
    const line = usageStatusLine({
      fyCommand: fy,
      login: "a'b; touch " + join(folder, 'pwned'),
      stamp,
      own: "echo 'hi'",
    });

    run(line.command);

    should(existsSync(join(folder, 'pwned'))).equal(false);
    should(starts()).eql(["a'b; touch " + join(folder, 'pwned') + " statusline --then echo 'hi'"]);
  });

  it('should spend the 30 second stamp only on a call that carries a number: the call at the start of a session has none', () => {
    const stamp = join(folder, usageStampFile('claude-main'));
    const line = usageStatusLine({ fyCommand: fy, login: 'claude-main', stamp });
    const start = '{"session_id":"s1","model":{"id":"m"}}';

    // Claude runs the line at its start with no number in it, twice in two seconds, before any answer.
    run(line.command, start);
    run(line.command, start);
    should(starts()).eql([]);
    should(existsSync(stamp)).equal(false);

    // The first call that carries the number still starts fy, at once.
    run(line.command);
    should(starts()).eql(['claude-main statusline']);
  });

  it("should still run the person's own line with the same input and exit code on a call without a number", () => {
    const own = 'cat; echo " | mine"; exit 3';
    const line = usageStatusLine({
      fyCommand: fy,
      login: 'claude-main',
      stamp: join(folder, usageStampFile('claude-main')),
      own,
    });

    const start = run(line.command, 'no-number-json');

    should(start).eql({ out: 'no-number-json | mine\n', code: 3 });
    should(starts()).eql([]);
  });

  it('should read the whole input of a call without a number when the person has no line of their own', () => {
    const line = usageStatusLine({
      fyCommand: fy,
      login: 'claude-main',
      stamp: join(folder, usageStampFile('claude-main')),
    });

    should(run(line.command, 'x'.repeat(200_000))).eql({ out: '', code: 0 });
  });

  it("should give the person's own line the input exactly as Claude sent it, its last newline included", () => {
    // A line that reads its input with `while read` sees nothing at all when the input has lost its final newline.
    const own = 'while read -r l; do echo "$l"; done';
    const line = usageStatusLine({
      fyCommand: fy,
      login: 'claude-main',
      stamp: join(folder, usageStampFile('claude-main')),
      own,
    });

    const first = run(line.command, `${TURN}\n`);
    const second = run(line.command, `${TURN}\n`);

    should(first).eql({ out: `${TURN}\n`, code: 0 });
    should(second).eql({ out: `${TURN}\n`, code: 0 });
  });
});
