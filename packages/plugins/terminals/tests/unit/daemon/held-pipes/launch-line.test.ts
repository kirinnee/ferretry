import { describe, it } from 'bun:test';
import should from 'should';
import {
  HELD_FILES,
  heldSessionName,
  launchLine,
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

describe('launchLine', () => {
  it('should keep sh as the pane process, hold the pipe both ways and guard it before opening it', () => {
    const line = launchLine('/state/held-pipes/f1', ['/usr/bin/agy', 'acp']);

    should(line).startWith('umask 077; DIR=/state/held-pipes/f1; ');
    should(line).containEql(`[ -p "$DIR/in" ] && [ ! -L "$DIR/in" ] || exit ${PIPE_REFUSED_STATUS}`);
    should(line).containEql('exec 3<>"$DIR/in"');
    should(line).containEql(
      'held-child "$DIR" /usr/bin/agy acp <&3 3<&- >>"$DIR/out.jsonl" 2>>"$DIR/err.log" & CHILD=$!',
    );
    should(line).not.containEql('exec /usr/bin');
  });

  it('should write the pid, wait for the child and write its status atomically', () => {
    const line = launchLine('/d', ['x']);

    should(line).containEql('/proc/$$/stat');
    should(line).containEql('$DIR/start');
    should(line).containEql(`$DIR/${HELD_FILES.pid}`);
    should(line).containEql('wait "$CHILD"');
    should(line).containEql('mv "$DIR/exit.tmp" "$DIR/exit"');
    should(line).endWith('write_exit');
  });

  it('should quote a folder and an argument that hold spaces and quotes, never splitting them', () => {
    const line = launchLine("/a b/it's", ['prog', 'x y']);

    should(line).containEql(`DIR='/a b/it'"'"'s'`);
    should(line).containEql("prog 'x y' <&3");
  });

  it('should refuse an empty command', () => {
    should(() => launchLine('/d', [])).throw(/needs a command/u);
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
