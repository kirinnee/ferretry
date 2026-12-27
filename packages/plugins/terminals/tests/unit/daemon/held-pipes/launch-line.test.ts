import { describe, it } from 'bun:test';
import { HELD_PIPE_LIMITS } from '../../../../contract/held-pipes.ts';
import should from 'should';
import {
  heldSessionName,
  runScript,
  type HeldTools,
  PIPE_REFUSED_STATUS,
  shellWord,
} from '../../../../daemon/lib/held-pipes/launch-line.ts';

describe('shellWord', () => {
  it('should leave a plain word alone and quote anything the shell would read', () => {
    should(shellWord('/usr/bin/agy')).equal('/usr/bin/agy');
    should(shellWord('--model=a-b_c:1')).equal('--model=a-b_c:1');
    should(shellWord('two words')).equal("'two words'");
    should(shellWord('$HOME;rm')).equal("'$HOME;rm'");
    should(shellWord("it's")).equal(`'it'"'"'s'`);
    should(shellWord('')).equal("''");
  });

  it('should refuse a word with a NUL, which no shell line can carry', () => {
    should(() => shellWord('a\0b')).throw(/NUL/u);
  });
});

const TOOLS: HeldTools = {
  sh: '/u/sh',
  setsid: '/u/setsid',
  sleep: '/u/sleep',
  du: '/u/du',
  stat: '/u/stat',
  mv: '/u/mv',
  rm: '/u/rm',
};
const script = (over: Partial<Parameters<typeof runScript>[0]> = {}): string =>
  runScript({
    generation: 'gen1',
    work: '/work',
    argv: ['/usr/bin/agy', 'acp'],
    tools: TOOLS,
    limits: HELD_PIPE_LIMITS,
    ...over,
  });

describe('runScript', () => {
  it('should be one brace group that deletes its own file first and names no folder', () => {
    const text = script();

    should(text.startsWith('{\n/u/rm -f ./run\n__fy_held_OLDMASK=$(umask)\numask 077\n')).equal(true);
    should(text.endsWith('\n}\n')).equal(true);
    should(text).not.containEql('/state/');
    should(text).not.containEql('$DIR');
  });

  it('should keep sh as the pane process, hold the pipe both ways and guard it before opening it', () => {
    const text = script();

    should(text).containEql(`[ -p ./in ] && [ ! -L ./in ] || exit ${PIPE_REFUSED_STATUS}`);
    should(text).containEql('exec 3<>./in');
    should(text).containEql('/u/setsid /u/sh -c ');
    should(text).containEql(
      'held-child /work "$__fy_held_OLDMASK" /usr/bin/agy acp <&3 3<&- >>./out.jsonl 2>/dev/null & __fy_held_CHILD=$!',
    );
    should(text).not.containEql('err.log');
  });

  it('should record the start mark and pid before the agent runs, and drop the two names tmux put in the pane', () => {
    const text = script();

    should(text).containEql('/proc/$$/stat');
    should(text).containEql('>./start');
    should(text).containEql('>./pid');
    should(text).containEql('unset TMUX TMUX_PANE TERM_PROGRAM TERM_PROGRAM_VERSION');
    // `cd` exports the folder it left as OLDPWD: it is dropped right after; the mask the pane had comes back just before the agent runs.
    should(text).containEql('cd -- "$1" || exit 71; umask "$2"; unset OLDPWD; shift 2; exec "$@"');
    should(text).containEql('__fy_held_OLDMASK=$(umask)\numask 077\n');
  });

  it('should signal the GROUP of a proved leader, then the pid when no group exists yet, and write the status atomically', () => {
    const text = script();

    should(text).containEql('kill -s TERM -- "-$__fy_held_CHILD"');
    should(text).containEql('kill -s KILL -- "-$__fy_held_CHILD"');
    should(text).containEql('wait "$__fy_held_CHILD"');
    should(text).containEql('write_atomic() {');
    should(text).containEql('/u/mv "$1.tmp" "$1"');
    should(text.trimEnd().endsWith('write_exit\n}')).equal(true);
  });

  it('should keep a status already known when a late signal makes the stop wait a second time', () => {
    const text = script();

    should(text).containEql(
      'wait "$__fy_held_CHILD"; __fy_held_CODE=$?; [ -n "$__fy_held_STATUS" ] || __fy_held_STATUS=$__fy_held_CODE;',
    );
    should(text).containEql('__fy_held_STATUS=;');
  });

  it('should count the watcher looks and never read a clock, whatever the times', () => {
    const text = script();

    // 24 hours and 1 hour at one look a minute.
    should(text).containEql('__fy_held_NOBODY=1440');
    should(text).containEql('__fy_held_QUIET=60');
    should(text).containEql('__fy_held_EVERY=60');
    should(text).not.match(/\bdate\b/u);
    should(text).not.containEql('%Y');
  });

  it('should keep one watcher with the limits as plain numbers, ended with the agent', () => {
    const text = script({
      limits: {
        ...HELD_PIPE_LIMITS,
        maxUnreadDiskBytes: 3 * 1024 * 1024,
        nobodyAfterMs: 5_000,
        quietAfterMs: 2_001,
        watcherEveryMs: 1_000,
      },
    });

    should(text).containEql('__fy_held_MAXKB=3072');
    should(text).containEql('__fy_held_NOBODY=5');
    should(text).containEql('__fy_held_QUIET=3');
    should(text).containEql('__fy_held_EVERY=1');
    should(text).containEql('( watch ) & __fy_held_WATCHER=$!');
    // The reason is written ONCE, then the HUP is repeated at every look, each time after the parent is proved again.
    should(text).containEql('write_atomic ./ended "$__fy_held_REASON"; while :; do kill -s HUP "$__fy_held_HOLDER"');
    should(text.split('write_atomic ./ended').length - 1).equal(1);
    should(text).containEql('end_watcher');
  });

  it('should name nothing of its own without the prefix, and give the agent shell no assignment', () => {
    const text = script();
    // Every assignment of the holder own carries the prefix (a ferret may have WORK, STATUS or GRACE in its environment).
    for (const name of [
      'GRACE',
      'STATUS',
      'CHILD',
      'WATCHER',
      'HOLDER',
      'QUIET',
      'EVERY',
      'NOBODY',
      'MAXKB',
      'OLDMASK',
    ]) {
      should(text).not.match(new RegExp(`(^|[^_A-Za-z0-9])${name}=`, 'mu'));
    }
    // The agent own shell: no assignment at the top (what it computes lives in a subshell that ends before the agent runs).
    const child = / -c '((?:[^']|'"'"')*)' held-child/u.exec(text)?.[1] ?? '';
    should(child.length).be.above(0);
    should(child.replace(/^\(.*?\) >\.\/start/u, '')).not.match(/(^|[;\s])[A-Za-z_][A-Za-z_0-9]*=/u);
  });

  it('should prove the watcher is still the holder own child before it gets its TERM', () => {
    const text = script();

    should(text).containEql('/proc/$__fy_held_WATCHER/stat');
    should(text).containEql('[ "$2" = "$$" ] ); then kill -s TERM "$__fy_held_WATCHER"');
  });

  it('should quote an argument that holds spaces and quotes, never splitting it', () => {
    const text = script({ argv: ['prog', 'x y', "it's"], work: '/a b' });

    should(text).containEql(`held-child '/a b' "$__fy_held_OLDMASK" prog 'x y' 'it'"'"'s' <&3`);
  });

  it('should refuse an empty command', () => {
    should(() => script({ argv: [] })).throw(/needs a command/u);
  });
});

describe('heldSessionName', () => {
  it('should distinguish case and the whole id, including a long common prefix', () => {
    should(heldSessionName('Case')).not.equal(heldSessionName('case'));
    should(heldSessionName(`${'a'.repeat(100)}x`)).not.equal(heldSessionName(`${'a'.repeat(100)}y`));
  });
  it('should make a lowercase tmux name that a ferret session can never share', () => {
    should(heldSessionName('Abc_9.x')).match(/^held-[a-f0-9]{64}$/u);
    should(heldSessionName('a b/c')).not.equal(heldSessionName('a-b-c'));
    should(heldSessionName('')).not.equal(heldSessionName('x'));
    should(heldSessionName('a'.repeat(300)).length).equal(69);
  });
});
