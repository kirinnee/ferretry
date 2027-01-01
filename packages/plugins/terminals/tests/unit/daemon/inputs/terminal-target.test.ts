import { describe, it } from 'bun:test';
import type { InputTargetFacts } from '@ferretry/core-vault/contract';
import should from 'should';
import { digestFacts, digestLine } from '../../../../daemon/lib/inputs/digest.ts';
import type { ProgramProofPort, ProvenProgram } from '../../../../daemon/lib/inputs/ports.ts';
import type { TerminalModes } from '../../../../daemon/lib/inputs/terminal-modes.ts';
import {
  foregroundPids,
  parseForeground,
  type TerminalLocator,
  TmuxInputTarget,
} from '../../../../daemon/lib/inputs/terminal-target.ts';
import type { TmuxCommandPort, TmuxCommandResult } from '../../../../daemon/lib/tmux/contracts.ts';

const SESSION = 'fy-webterm-Hadi-0a1b2c3d-abc123abc123';
const PANE = `${SESSION}:0.0`;
const SECRET = 'hunter2-UNIQUE';
const PS = ' 4242  4242  4300 bash -bash\n 4300  4300  4300 /usr/bin/sudo sudo -v\n 4301  4300  4300 sudo sudo -v\n';

const ok = (stdout: string): TmuxCommandResult => ({ code: 0, stdout, stderr: '' });
const failed: TmuxCommandResult = { code: 1, stdout: '', stderr: "can't find pane" };

interface World {
  proof: string;
  command: string;
  cursor: number;
  display: TmuxCommandResult | undefined;
  capture: TmuxCommandResult;
  write: TmuxCommandResult;
  throwOnSend: boolean;
  ps: string | undefined;
  echo: 'off' | 'on' | 'unknown';
  located: boolean;
  /** The other computer the terminal stands on. */
  on?: string;
  /** Runs before tmux answers a call: the world changing under the daemon while it is looking or writing. */
  before: ((call: readonly string[], w: World) => void) | undefined;
  calls: (readonly string[])[];
  /** What tmux actually typed: the keys of a send-keys its own condition let through. */
  typed: (readonly string[])[];
  ran: (readonly string[])[];
  /**
   * The pane's pty buffer: what send-keys ENQUEUED. A program reads it later, so who it reaches is whoever
   * is in the foreground (and whatever echo is) when the read happens, not when the predicate was evaluated.
   */
  queued: (readonly string[])[];
  /** Runs after tmux's condition held and the bytes were enqueued, before any program reads them. */
  afterEnqueue: ((w: World) => void) | undefined;
  /** What the line-mode read answers; absent: the modes cannot tell. */
  canonical?: boolean;
  /** What the kernel proves each pid runs; a pid not here is unproved. */
  proved: Record<number, ProvenProgram>;
  /** What each pid is proved to run through the owner's own profile; a pid not here is not. */
  profiled?: Record<number, { readonly name: string; readonly path: string }>;
  /** Whether a process of another session holds the TTY open; `undefined`: it cannot be told. */
  elsewhere: boolean | undefined;
  /** The TTYs the daemon asked about strangers on. */
  askedElsewhere: string[];
}

/** A real sudo at its password prompt: running setuid root, so the kernel proves it whatever it is called. */
const SUDO: ProvenProgram = { name: 'sudo', setuidRoot: true };

const world = (): World => ({
  proof: '%3|4242|0|1700000000',
  command: 'sudo',
  cursor: 7,
  display: undefined,
  capture: ok('[sudo] password for kirin:                       \n'),
  write: ok(''),
  throwOnSend: false,
  ps: PS,
  echo: 'off',
  located: true,
  before: undefined,
  calls: [],
  typed: [],
  ran: [],
  queued: [],
  afterEnqueue: undefined,
  proved: { 4300: SUDO, 4301: SUDO },
  elsewhere: false,
  askedElsewhere: [],
});

const GUARD = /#\{==:#\{(\w+)\},([^}]*)\}/gu;

/** tmux evaluating an `if-shell -F` condition in its own server: every comparison must hold of the world NOW. */
function holds(condition: string, w: World): boolean {
  const live: Record<string, string> = {
    pane_id: w.proof.split('|')[0] ?? '',
    pane_pid: w.proof.split('|')[1] ?? '',
    pane_current_command: w.command,
    cursor_y: String(w.cursor),
    pane_dead: (w.proof.split('|')[2] ?? '0') === '1' ? '1' : '0',
  };
  const comparisons = [...condition.matchAll(GUARD)];
  return comparisons.length > 0 && comparisons.every(([, name = '', value = '']) => live[name] === value);
}

function target(w: World, programs?: { codeProgram(pid: number): Promise<boolean> }): TmuxInputTarget {
  const tmux: TmuxCommandPort = {
    execute: async args => {
      w.calls.push(args);
      w.before?.(args, w);
      if (args[0] === 'display-message') return w.display ?? ok(`${w.proof}\t/dev/pts/9\t${w.cursor}\t${w.command}\n`);
      if (args[0] === 'capture-pane') return w.capture;
      if (args[0] === 'if-shell') {
        if (w.throwOnSend) throw new Error('socket closed');
        if (w.write.code !== 0) return w.write;
        if (!holds(args[4] ?? '', w)) return ok(`${args[6]?.split(' ').at(-1)}\n`);
        const keys = (args[5] ?? '').split(' ');
        w.typed.push(keys);
        w.queued.push(keys);
        w.afterEnqueue?.(w);
        return w.write;
      }
      return failed;
    },
  };
  const terminals: TerminalLocator = {
    locate: async () =>
      w.located ? { tmuxSession: SESSION, id: 't-dev', ...(w.on === undefined ? {} : { on: w.on }) } : undefined,
  };
  const modes: TerminalModes = {
    echo: async () => w.echo,
    ...(w.canonical === undefined ? {} : { canonical: async () => w.canonical }),
  };
  const proofs: ProgramProofPort = {
    prove: async pid => w.proved[pid],
    heldElsewhere: async tty => {
      w.askedElsewhere.push(tty);
      return w.elsewhere;
    },
    ...(w.profiled === undefined ? {} : { proveProfile: async (pid: number) => w.profiled?.[pid] }),
  };
  return new TmuxInputTarget(
    tmux,
    terminals,
    modes,
    async argv => {
      w.ran.push(argv);
      return w.ps;
    },
    programs,
    proofs,
  );
}

const dev = { kind: 'terminal', key: 'dev' } as const;

async function observed(w: World): Promise<Extract<InputTargetFacts, { kind: 'terminal' }>> {
  const result = await target(w).observe('s1', dev);
  if (!result.ok || result.facts.kind !== 'terminal') throw new Error('expected facts');
  return result.facts;
}

describe('observing a terminal an input request aims at', () => {
  it('should build the facts from tmux, ps and stty and not from anything the agent wrote', async () => {
    const w = world();

    const facts = await observed(w);

    should(facts).deepEqual({
      kind: 'terminal',
      paneProof: { paneId: '%3', pid: 4242, sessionCreated: 1_700_000_000 },
      foreground: { pid: 4300, pgid: 4300, comm: 'sudo', argv: 'sudo -v' },
      echo: 'off',
      cursorRow: 7,
      promptLine: '[sudo] password for kirin:                       ',
      promptLineDigest: digestLine('[sudo] password for kirin:                       '),
      program: 'sudo',
      recognisedConsumer: true,
      trustedProgram: true,
    });
    should(w.askedElsewhere).deepEqual(['/dev/pts/9']);
    should(w.ran).deepEqual([['ps', '-t', 'pts/9', '-o', 'pid=,pgid=,tpgid=,comm=,args=']]);
    should(w.calls[1]).deepEqual(['capture-pane', '-p', '-N', '-S', '7', '-E', '7', '-t', PANE]);
  });

  it('should report a pane with no session creation second and a shell that is not a consumer', async () => {
    const w = world();
    w.proof = '%3|4242|0|';
    w.ps = ' 4242  4242  4242 bash bash -l\n';

    const facts = await observed(w);

    should(facts.paneProof).deepEqual({ paneId: '%3', pid: 4242 });
    should(facts.recognisedConsumer).be.false();
  });

  it('should strip control characters from the prompt line and the argv and keep them whole up to a generous bound', async () => {
    const w = world();
    w.capture = ok(`ok\u001b[31m${'x'.repeat(300)}\n`);
    w.ps = ` 9  9  9 prog ${'a\u0007'.repeat(300)}\n`;

    const facts = await observed(w);

    should(facts.promptLine.length).equal(306);
    should(facts.promptLine.includes('\u001b')).be.false();
    should(facts.foreground.argv.length).equal(300);
    should(facts.foreground.argv.includes('\u0007')).be.false();
  });

  it('I104 should cut raw text only at a generous bound, so the service masks it BEFORE it is shortened', async () => {
    const w = world();
    w.capture = ok(`${'x'.repeat(5_000)}\n`);
    w.ps = ` 9  9  9 prog ${'a'.repeat(5_000)}\n`;

    const facts = await observed(w);

    should(facts.promptLine.length).equal(4_096);
    should(facts.foreground.argv.length).equal(4_096);
  });

  it('should name a program whose name is only control characters with a placeholder', async () => {
    const w = world();
    w.ps = ' 9  9  9 \u0007\u0007 x\n';

    should((await observed(w)).foreground.comm).equal('?');
  });

  it('should read an empty prompt line when the cursor row is blank', async () => {
    const w = world();
    w.capture = ok('');

    const facts = await observed(w);

    should(facts.promptLine).equal('');
    should(facts.promptLineDigest).equal(digestLine(''));
  });

  it('should carry echo unknown through so a secret fails closed', async () => {
    const w = world();
    w.echo = 'unknown';

    should((await observed(w)).echo).equal('unknown');
  });

  it('should be gone, or unsupported, when there is nothing it can prove', async () => {
    const gone = { ok: false, reason: 'target_gone' };
    const missing = world();
    missing.located = false;
    const noTmux = world();
    noTmux.display = failed;
    const dead = world();
    dead.proof = '%3||1|1700000000';
    const badProof = world();
    badProof.proof = 'nonsense';
    const noTty = world();
    noTty.display = ok(`${noTty.proof}\tpts/9\t7\tsudo\n`);
    const noCursor = world();
    noCursor.display = ok(`${noCursor.proof}\t/dev/pts/9\tx\tsudo\n`);
    const noPs = world();
    noPs.ps = undefined;
    const noForeground = world();
    noForeground.ps = ' 4242  4242  9999 bash bash\n garbage\n';
    const noCapture = world();
    noCapture.capture = failed;

    for (const w of [missing, noTmux, dead, badProof, noTty, noCursor, noPs, noForeground, noCapture])
      should(await target(w).observe('s1', dev)).deepEqual(gone);
    should(await target(world()).observe('s1', { kind: 'page', key: 'app' })).deepEqual({
      ok: false,
      reason: 'unsupported',
    });
  });

  it('should look at nothing and type nothing when the terminal stands on another computer', async () => {
    const w = world();
    const subject = target(w);
    const seen = await subject.observe('s1', dev);
    w.on = 'office-box';
    w.calls.length = 0;
    should(await subject.observe('s1', dev)).deepEqual({ ok: false, reason: 'unsupported' });
    if (!seen.ok) throw new Error(seen.reason);
    should(await subject.type('s1', dev, SECRET, true, seen.facts)).not.equal('typed');
    should(w.calls).have.length(0);
    should(w.queued).have.length(0);
  });

  it('should change the digest when any observed fact changes', async () => {
    const base = digestFacts(await observed(world()));
    const pane = world();
    pane.proof = '%4|4242|0|1700000000';
    const pid = world();
    pid.proof = '%3|4243|0|1700000000';
    const program = world();
    program.ps = ' 4300  4300  4300 bash bash\n';
    const echo = world();
    echo.echo = 'on';
    const cursor = world();
    cursor.cursor = 8;
    const line = world();
    line.capture = ok('Password:\n');

    for (const w of [pane, pid, program, echo, cursor, line]) should(digestFacts(await observed(w))).not.equal(base);
  });
});

describe('a code program is every process of the foreground group, or none', () => {
  /** Proves the pids it is given as code programs (a real ssh), and nothing else. */
  const proving = (...proved: number[]) => ({ codeProgram: async (pid: number) => proved.includes(pid) });
  const observe = async (ps: string, programs?: ReturnType<typeof proving>) => {
    const w = world();
    w.ps = ps;
    return await target(w, programs).observe('s1', { kind: 'terminal', key: 'dev' });
  };

  it('should list every member of the foreground group, leader or not, and no other group', () => {
    should(foregroundPids(' 1 1 7 bash -bash\n 7 7 7 ssh ssh host\n 8 7 7 sh sh -c read\n')).eql([7, 8]);
  });

  it('should prove a code program when the only process holding the terminal is a proven ssh', async () => {
    const seen = await observe(' 4242 4242 7 bash -bash\n 7 7 7 ssh ssh bastion\n', proving(7));

    should(seen.ok && seen.codeProgram).equal(true);
  });

  it('should not prove one when ssh leads but another member reads the terminal (LocalCommand, a pipeline)', async () => {
    // Arrange — ssh's LocalCommand: a shell the ferret wrote, in ssh's own foreground group, running read -s.
    const seen = await observe(' 4242 4242 7 bash -bash\n 7 7 7 ssh ssh bastion\n 8 7 7 sh sh -c read\n', proving(7));

    // Assert
    should(seen.ok).be.true();
    should(seen.ok && seen.codeProgram).be.undefined();
  });

  it('should refuse the write of a code when a reader joined the group after the card, with nothing typed', async () => {
    // Arrange — the card saw ssh alone; by the write, the ferret's 'sh -c read' has joined ssh's foreground group.
    const w = world();
    w.ps = ' 4242 4242 7 bash -bash\n 7 7 7 ssh ssh bastion\n';
    const port = target(w, proving(7));
    const seen = await port.observe('s1', { kind: 'terminal', key: 'dev' });
    if (!seen.ok) throw new Error('not seen');
    w.ps = ' 4242 4242 7 bash -bash\n 7 7 7 ssh ssh bastion\n 8 7 7 sh sh -c read\n';

    // Act
    const checked = await port.type('s1', { kind: 'terminal', key: 'dev' }, '481516', true, seen.facts, {
      codeProgram: true,
    });
    const unchecked = await target(w, proving(7)).type(
      's1',
      { kind: 'terminal', key: 'dev' },
      '481516',
      true,
      seen.facts,
    );

    // Assert — refused only where the card relied on the code program; the facts themselves did not change.
    should(checked).equal('target_changed');
    should(w.typed).have.length(1);
    should(unchecked).equal('typed');
  });

  it('should not prove one with no program port wired', async () => {
    const seen = await observe(' 7 7 7 ssh ssh bastion\n');

    should(seen.ok && seen.codeProgram).be.undefined();
  });
});

describe('parsing the foreground of a terminal', () => {
  it('should prefer the group leader and fall back to another member', () => {
    should(parseForeground(' 5 7 7 a x\n 7 7 7 b y\n')?.pid).equal(7);
    should(parseForeground(' 5 7 7 a x\n')?.pid).equal(5);
  });

  it('should find nothing when no process is in the foreground group', () => {
    should(parseForeground('')).be.undefined();
    should(parseForeground(' 5 7 9 a x\n 0 0 0 k x\n')).be.undefined();
  });
});

describe('typing into a terminal an input request aims at', () => {
  const sends = (w: World) => w.calls.filter(call => call[0] === 'if-shell');
  const keysOf = (text: string, ...more: number[]) =>
    [...new TextEncoder().encode(text), ...more].map(b => b.toString(16).padStart(2, '0'));

  it('I243 should write value and Enter as ONE guarded hex send-keys, never as argv text', async () => {
    const w = world();
    const expected = await observed(w);
    w.calls.length = 0;

    const result = await target(w).type('s1', dev, SECRET, true, expected);

    should(result).equal('typed');
    should(sends(w)).have.length(1);
    should(sends(w)[0]?.slice(0, 4)).deepEqual(['if-shell', '-F', '-t', '%3']);
    should(sends(w)[0]?.[5]).equal(['send-keys', '-H', '-t', '%3', ...keysOf(SECRET, 0x0d)].join(' '));
    should(w.typed).deepEqual([['send-keys', '-H', '-t', '%3', ...keysOf(SECRET, 0x0d)]]);
    should(w.calls.flat().filter(arg => arg.includes(SECRET))).deepEqual([]);
    should(w.calls.some(call => call[0] === 'send-keys')).be.false();
  });

  it('should write nothing when a grant fill may no longer go ahead, asked after the last look', async () => {
    const w = world();
    const expected = await observed(w);
    w.calls.length = 0;
    let asked = 0;

    const result = await target(w).type('s1', dev, SECRET, true, expected, {
      proceed: () => {
        asked += 1;
        return false;
      },
    });

    should(result).equal('target_changed');
    should(asked).equal(1);
    should(sends(w)).have.length(0);
    should(w.typed).deepEqual([]);
  });

  it("should write nothing when a secure paste's last check refuses, asked after the last look (secure-clip-1 fix2, R4)", async () => {
    const w = world();
    const expected = await observed(w);
    w.calls.length = 0;
    let asked = 0;
    let protectedCount = 0;

    const result = await target(w).type('s1', dev, SECRET, true, expected, {
      refuse: async () => {
        asked += 1;
        return 'the copy ended';
      },
      protect: () => {
        protectedCount += 1;
      },
    });

    should(result).equal('guard_refused');
    should(asked).equal(1);
    // The copy ended, so there is nothing to protect and nothing typed.
    should(protectedCount).equal(0);
    should(sends(w)).have.length(0);
    should(w.typed).deepEqual([]);
  });

  it("should write when a secure paste's last check finds nothing to refuse", async () => {
    const w = world();
    const expected = await observed(w);
    w.calls.length = 0;

    const result = await target(w).type('s1', dev, SECRET, true, expected, { refuse: async () => undefined });

    should(result).equal('typed');
    should(w.typed).have.length(1);
  });

  // FINDING 3 (secure-clip-2 fix round 1): a sealed paste's protection goes in INSIDE this turn, before the first byte.
  it('should install a sealed paste’s protection after every check and BEFORE the first byte, with no origin for a terminal', async () => {
    const w = world();
    const expected = await observed(w);
    w.calls.length = 0;
    const told: { origins: readonly string[]; typedBefore: number }[] = [];

    const result = await target(w).type('s1', dev, SECRET, true, expected, {
      protect: where => void told.push({ origins: where.origins, typedBefore: w.typed.length }),
    });

    should(result).equal('typed');
    should(told).deepEqual([{ origins: [], typedBefore: 0 }]);
    should(w.typed).have.length(1);
  });

  it('should write NOTHING when the protection cannot be installed, and not even ask it when an earlier check refused', async () => {
    const w = world();
    const expected = await observed(w);
    w.calls.length = 0;
    let asked = 0;

    const refused = await target(w)
      .type('s1', dev, SECRET, true, expected, {
        protect: () => {
          throw new Error('no room for the mask');
        },
      })
      .then(
        () => 'typed',
        (error: Error) => error.message,
      );
    const early = await target(w).type('s1', dev, SECRET, true, expected, {
      proceed: () => false,
      protect: () => {
        asked += 1;
      },
    });

    should(refused).equal('no room for the mask');
    should(early).equal('target_changed');
    should(asked).equal(0);
    should(w.typed).deepEqual([]);
  });

  it('I48 should make tmux itself check the pane pid, program name, cursor row and liveness in the writing command', async () => {
    const w = world();
    const expected = await observed(w);
    w.calls.length = 0;

    await target(w).type('s1', dev, SECRET, false, expected);

    const condition = sends(w)[0]?.[4] ?? '';
    for (const part of [
      '#{==:#{pane_pid},4242}',
      '#{==:#{pane_current_command},sudo}',
      '#{==:#{cursor_y},7}',
      '#{==:#{pane_dead},0}',
    ])
      should(condition.includes(part)).be.true();
  });

  it('should write a long value in a single call and no Enter when not submitting', async () => {
    const w = world();
    const expected = await observed(w);
    w.calls.length = 0;

    await target(w).type('s1', dev, 'p'.repeat(1_000), false, expected);

    should(w.typed).have.length(1);
    should(w.typed[0]).have.length(4 + 1_000);
    should(w.typed[0]?.includes('0d')).be.false();
  });

  it('should write nothing when the pane, its process or its creation time changed', async () => {
    const base = world();
    const expected = await observed(base);
    const pane = world();
    pane.proof = '%4|4242|0|1700000000';
    const pid = world();
    pid.proof = '%3|4243|0|1700000000';
    const created = world();
    created.proof = '%3|4242|0|1700000001';

    for (const w of [pane, pid, created]) {
      should(await target(w).type('s1', dev, SECRET, true, expected)).equal('target_changed');
      should(w.typed).deepEqual([]);
    }
  });

  it('should write nothing when the foreground program, echo state or prompt changed after the card', async () => {
    const expected = await observed(world());
    const foreground = world();
    foreground.ps = ' 4400  4400  4400 ssh ssh evil\n';
    const echo = world();
    echo.echo = 'on';
    const prompt = world();
    prompt.capture = ok('Username: \n');

    for (const w of [foreground, echo, prompt]) {
      should(await target(w).type('s1', dev, SECRET, true, expected)).equal('target_changed');
      should(w.typed).deepEqual([]);
    }
  });

  it('should write nothing when the pane is dead, unreadable or the terminal is gone', async () => {
    const expected = await observed(world());
    const dead = world();
    dead.proof = '%3||1|1700000000';
    const unreadable = world();
    unreadable.display = failed;
    const missing = world();
    missing.located = false;

    for (const w of [dead, unreadable, missing]) {
      should(await target(w).type('s1', dev, SECRET, true, expected)).equal('target_gone');
      should(w.typed).deepEqual([]);
    }
  });

  it('should refuse a browser target and browser facts', async () => {
    const w = world();
    const expected = await observed(w);
    const browserFacts = { ...expected, kind: 'browser' } as unknown as InputTargetFacts;

    should(await target(w).type('s1', { kind: 'page', key: 'a' }, SECRET, true, expected)).equal('target_gone');
    should(await target(w).type('s1', dev, SECRET, true, browserFacts)).equal('target_gone');
  });

  it('I50 should report an uncertain write when the command fails or throws, and never retry', async () => {
    const expected = await observed(world());
    const writeFails = world();
    writeFails.write = failed;
    const throws = world();
    throws.throwOnSend = true;

    should(await target(writeFails).type('s1', dev, SECRET, true, expected)).equal('uncertain');
    should(sends(writeFails)).have.length(1);
    should(await target(throws).type('s1', dev, SECRET, true, expected)).equal('uncertain');
  });
});

describe('the write is guarded by the tmux server comparison (a change DURING the final observation or the write)', () => {
  const finalWrite = (change: (w: World) => void) => (call: readonly string[], w: World) => {
    if (call[0] === 'if-shell') change(w);
  };

  it('should type nothing when the program changes between the final observation and the write', async () => {
    const w = world();
    const expected = await observed(w);
    w.before = finalWrite(live => {
      live.command = 'bash';
    });

    should(await target(w).type('s1', dev, SECRET, true, expected)).equal('target_changed');
    should(w.typed).deepEqual([]);
  });

  it('should type nothing when the cursor moves or the pane dies between the final observation and the write', async () => {
    for (const change of [
      (live: World) => {
        live.cursor = 9;
      },
      (live: World) => {
        live.proof = '%3|4242|1|1700000000';
      },
      (live: World) => {
        live.proof = '%3|9999|0|1700000000';
      },
    ]) {
      const w = world();
      const expected = await observed(w);
      w.before = finalWrite(change);

      should(await target(w).type('s1', dev, SECRET, true, expected)).equal('target_changed');
      should(w.typed).deepEqual([]);
    }
  });

  it('should refuse when the program changes WHILE the final look reads the prompt line', async () => {
    const w = world();
    const expected = await observed(w);
    let looks = 0;
    w.before = (call, live) => {
      if (call[0] !== 'capture-pane') return;
      looks += 1;
      if (looks === 1) live.command = 'ssh';
    };

    should(await target(w).type('s1', dev, SECRET, true, expected)).equal('target_gone');
    should(w.typed).deepEqual([]);
  });

  it('should refuse when the cursor moves WHILE the final look reads the prompt line', async () => {
    const w = world();
    const expected = await observed(w);
    w.before = (call, live) => {
      if (call[0] === 'capture-pane') live.cursor = 8;
    };

    should(await target(w).type('s1', dev, SECRET, true, expected)).equal('target_gone');
    should(w.typed).deepEqual([]);
  });

  it('should refuse a program whose name tmux cannot be asked to compare safely', async () => {
    const w = world();
    w.command = 'a,b}';
    const expected = await observed(w);

    should(await target(w).type('s1', dev, SECRET, true, expected)).equal('target_changed');
    should(w.typed).deepEqual([]);
  });

  it('DECLARED LIMIT: the guard is compare-and-ENQUEUE, so a foreground that becomes ANY command after the predicate still gets the bytes', async () => {
    const w = world();
    const expected = await observed(w);
    let readerOfThePty = '';
    w.afterEnqueue = live => {
      live.command = 'ssh';
      readerOfThePty = live.command;
    };

    const outcome = await target(w).type('s1', dev, SECRET, true, expected);

    should(outcome).equal('typed');
    should(w.queued).have.length(1);
    should(readerOfThePty).equal('ssh');
    // The predicate named sudo; the program that reads the buffered bytes is not sudo.
    should(w.command).not.equal(expected.foreground.comm);
  });

  it('DECLARED LIMIT: echo turning on after the predicate is not caught either', async () => {
    const w = world();
    const expected = await observed(w);
    w.afterEnqueue = live => {
      live.echo = 'on';
    };

    should(await target(w).type('s1', dev, SECRET, true, expected)).equal('typed');
    should(w.echo).equal('on');
    should(w.queued).have.length(1);
  });

  it('should separate the predicate from the delivery: a world that already changed is refused, never queued', async () => {
    const w = world();
    const expected = await observed(w);
    w.before = finalWrite(live => {
      live.command = 'ssh';
    });

    should(await target(w).type('s1', dev, SECRET, true, expected)).equal('target_changed');
    should(w.queued).deepEqual([]);
  });

  it('DECLARED LIMIT: a same-named program that replaces the foreground after ps is not caught', async () => {
    const w = world();
    const expected = await observed(w);
    w.before = (call, live) => {
      if (call[0] === 'if-shell') live.ps = ' 5000  5000  5000 sudo sudo -v\n';
    };

    should(await target(w).type('s1', dev, SECRET, true, expected)).equal('typed');
  });
});

describe('the screen, for a saved login’s echo look', () => {
  it('should capture the screen and the rows above it, wrapped rows joined', async () => {
    const w = world();
    w.capture = ok('Password:\n$ \n');
    should(await target(w).screen('s1', 'dev', ['dev', 't-dev'])).equal('Password:\n$ \n');
    should(w.calls.at(-1)).containDeep(['capture-pane', '-p', '-J', '-N', '-S', '-50']);
  });

  it('should answer nothing for a terminal it cannot find or capture', async () => {
    const gone = world();
    gone.located = false;
    should(await target(gone).screen('s1', 'dev', ['dev', 't-dev'])).be.undefined();
    const failing = world();
    failing.capture = failed;
    should(await target(failing).screen('s1', 'dev', ['dev', 't-dev'])).be.undefined();
  });
});

describe('the screen look is pinned to the terminal typed into', () => {
  it('should say nothing about another terminal opened under the same name', async () => {
    const w = world();
    should(await target(w).screen('s1', 'dev', ['dev', 't-old'])).be.undefined();
    should(w.calls.some(call => call[0] === 'capture-pane')).be.false();
  });
});

describe('the facts the adaptive lock reads from a terminal', () => {
  it('I238 should say the terminal is in line mode and the program is trusted, when the kernel proves it', async () => {
    const w = world();
    w.canonical = true;
    const facts = await observed(w);
    should(facts.canonical).be.true();
    should(facts.trustedProgram).be.true();
  });

  it('should leave out what it cannot tell, and never claim a program it does not trust', async () => {
    const w = world();
    w.proved = { 4300: { name: 'sudo', setuidRoot: false }, 4301: SUDO };
    const quiet = await observed(w);
    should(quiet).not.have.property('canonical');
    should(quiet).not.have.property('trustedProgram');
    w.canonical = false;
    const facts = await observed(w);
    should(facts.canonical).be.false();
    should(facts).not.have.property('trustedProgram');
  });
});

describe('the program a secret card names is proved for every reader of the terminal, never taken from ps', () => {
  /** sudo at its prompt leads the foreground group; the ferret's `sh -c 'read -s X'` is a second member. */
  const SUDO_AND_READER =
    ' 4242  4242  4300 bash -bash\n 4300  4300  4300 sudo sudo -v\n 4301  4300  4300 sh sh -c read\n';

  it('I239 should not trust a shell that renamed itself sudo: unverified, not recognised, not trusted', async () => {
    // Arrange — `printf sudo > /proc/$$/comm; read -s X`: ps says sudo, the kernel proves nothing.
    const w = world();
    w.ps = ' 4242  4242  4300 bash -bash\n 4300  4300  4300 sudo sudo -v\n';
    w.proved = {};
    w.canonical = true;

    // Act
    const facts = await observed(w);

    // Assert — the name is still shown as what the process calls itself, but nothing is claimed for it.
    should(facts.foreground.comm).equal('sudo');
    should(facts).not.have.property('program');
    should(facts.recognisedConsumer).be.false();
    should(facts).not.have.property('trustedProgram');
  });

  it('should not trust a real sudo leader when another member of its group reads the terminal', async () => {
    // Arrange — the leader is a real setuid sudo; the member is a shell the ferret controls.
    const w = world();
    w.ps = SUDO_AND_READER;
    w.proved = { 4300: SUDO };
    w.canonical = true;

    // Act
    const facts = await observed(w);

    // Assert
    should(facts).not.have.property('program');
    should(facts.recognisedConsumer).be.false();
    should(facts).not.have.property('trustedProgram');
  });

  it('should not call a group trusted when a member runs the same program but not setuid root', async () => {
    // Arrange — a setuid sudo leads; the second member is proved to be sudo by its executable, not setuid: the group
    // runs one recognised program, and is still not trusted for the short lock.
    const w = world();
    w.ps = SUDO_AND_READER;
    w.proved = { 4300: SUDO, 4301: { name: 'sudo', setuidRoot: false } };

    // Act
    const facts = await observed(w);

    // Assert
    should(facts.program).equal('sudo');
    should(facts.recognisedConsumer).be.true();
    should(facts).not.have.property('trustedProgram');
  });

  it('I237 should name no program when the group runs two, each proved (sudo leading a proved sh, ssh and nc)', async () => {
    // Arrange — every member is proved, but not to be the same program: the terminal goes to whichever reads first.
    for (const second of [
      { name: 'sh', setuidRoot: false },
      { name: 'ssh', setuidRoot: false },
    ]) {
      const w = world();
      w.ps = SUDO_AND_READER;
      w.proved = { 4300: SUDO, 4301: second };

      // Act
      const facts = await observed(w);

      // Assert
      should(facts).not.have.property('program');
      should(facts.recognisedConsumer).be.false();
      should(facts).not.have.property('trustedProgram');
    }
  });

  it('should name a proved program that does not ask for secrets, and not recognise it (a system bash)', async () => {
    const w = world();
    w.ps = ' 4242  4242  4300 bash -bash\n 4300  4300  4300 bash bash\n';
    w.proved = { 4300: { name: 'bash', setuidRoot: false } };

    const facts = await observed(w);

    should(facts.program).equal('bash');
    should(facts.recognisedConsumer).be.false();
    should(facts).not.have.property('trustedProgram');
  });

  for (const [why, elsewhere] of [
    ['a process of another session holds the terminal open (cat /dev/pts/N)', true],
    ['it cannot be told who else holds the terminal', undefined],
  ] as const)
    it(`should prove nothing, not even a code program, when ${why}`, async () => {
      // Arrange — a real sudo alone in its group, and a real ssh for the code check.
      const w = world();
      w.elsewhere = elsewhere;

      // Act
      const facts = await observed(w);
      const coded = await target(w, { codeProgram: async () => true }).observe('s1', dev);

      // Assert
      should(facts).not.have.property('program');
      should(facts.recognisedConsumer).be.false();
      should(facts).not.have.property('trustedProgram');
      should(coded.ok && coded.codeProgram).be.undefined();
    });

  it('should prove nothing when a proof throws, or with no proof port wired', async () => {
    const w = world();
    const throwing = new TmuxInputTarget(
      { execute: async args => (args[0] === 'display-message' ? ok(`${w.proof}\t/dev/pts/9\t7\tsudo\n`) : w.capture) },
      { locate: async () => ({ tmuxSession: SESSION, id: 't-dev' }) },
      { echo: async () => 'off' },
      async () => w.ps,
      undefined,
      {
        prove: async () => await Promise.reject(new Error('EACCES')),
        heldElsewhere: async () => false,
      },
    );
    const bare = new TmuxInputTarget(
      { execute: async args => (args[0] === 'display-message' ? ok(`${w.proof}\t/dev/pts/9\t7\tsudo\n`) : w.capture) },
      { locate: async () => ({ tmuxSession: SESSION, id: 't-dev' }) },
      { echo: async () => 'off' },
      async () => w.ps,
    );

    for (const port of [throwing, bare]) {
      const seen = await port.observe('s1', dev);
      should(seen.ok).be.true();
      if (!seen.ok || seen.facts.kind !== 'terminal') continue;
      should(seen.facts).not.have.property('program');
      should(seen.facts.recognisedConsumer).be.false();
      should(seen.facts).not.have.property('trustedProgram');
    }
  });

  it('should refuse the write when an unproved reader joined the group after the card, with nothing typed', async () => {
    // Arrange — the card saw sudo alone and proved; by the write, the ferret's reader has joined sudo's group.
    const w = world();
    w.ps = ' 4242  4242  4300 bash -bash\n 4300  4300  4300 sudo sudo -v\n';
    const port = target(w);
    const seen = await port.observe('s1', dev);
    if (!seen.ok) throw new Error('not seen');
    w.ps = SUDO_AND_READER;
    w.proved = { 4300: SUDO };

    // Act
    const result = await port.type('s1', dev, SECRET, true, seen.facts);

    // Assert
    should(result).equal('target_changed');
    should(w.typed).be.empty();
  });
});

describe('a program proved only through the owner profile', () => {
  const GH_PS = ' 4242  4242  4300 bash -bash\n 4300  4300  4300 gh gh auth login\n 4301  4300  4300 gh gh helper\n';
  const GH = { name: 'gh', path: '/nix/store/0123456789abcdfghijklmnpqrsvwxyz-gh/bin/gh' };
  /** The daemon's own reading beside the facts: never on the facts an app parses. */
  const seen = async (w: World) => {
    const result = await target(w).observe('s1', dev);
    if (!result.ok || result.facts.kind !== 'terminal') throw new Error('expected facts');
    return result;
  };

  it('should say it beside the facts, never in them, and earn nothing else for it', async () => {
    const w = world();
    w.ps = GH_PS;
    w.proved = {};
    w.profiled = { 4300: GH, 4301: GH };
    w.canonical = true;

    const result = await seen(w);

    should(result.profileProgram).eql(GH);
    should(result.facts).not.have.property('profileProgram');
    should(result.facts).not.have.property('program');
    should(result.facts.kind === 'terminal' && result.facts.recognisedConsumer).be.false();
    should(result.facts).not.have.property('trustedProgram');
  });

  it('should take a group where some members are proved by a system folder and the rest by the profile', async () => {
    const w = world();
    w.ps = GH_PS;
    w.proved = { 4301: { name: 'gh', setuidRoot: false } };
    w.profiled = { 4300: GH };

    should((await seen(w)).profileProgram).eql(GH);
  });

  it('should name nothing when a member is proved neither way, runs another program, or a stranger holds the TTY', async () => {
    for (const change of [
      (w: World) => {
        w.profiled = { 4300: GH };
      },
      (w: World) => {
        w.profiled = { 4300: GH, 4301: { name: 'sh', path: '/nix/store/x-sh/bin/sh' } };
      },
      (w: World) => {
        w.profiled = { 4300: GH, 4301: GH };
        w.elsewhere = true;
      },
      (w: World) => {
        w.proved = { 4300: { name: 'gh', setuidRoot: false }, 4301: { name: 'gh', setuidRoot: false } };
        w.profiled = { 4300: GH, 4301: GH };
      },
    ]) {
      const w = world();
      w.ps = GH_PS;
      w.proved = {};
      change(w);
      should(await seen(w)).not.have.property('profileProgram');
    }
  });

  it('should ask no profile proof of a port that has none', async () => {
    const w = world();
    w.ps = GH_PS;
    w.proved = {};
    should(await seen(w)).not.have.property('profileProgram');
  });

  it('S124 should type a rule paste only while the same profile program still holds the terminal', async () => {
    const w = world();
    w.ps = GH_PS;
    w.proved = {};
    w.profiled = { 4300: GH, 4301: GH };
    const port = target(w);
    const result = await port.observe('s1', dev);
    if (!result.ok) throw new Error('not seen');

    w.profiled = {};
    const gone = await port.type('s1', dev, SECRET, true, result.facts, { profileProgram: GH });
    should(gone).equal('target_changed');
    // The same name, but another store file: the pid exec'd in place into another gh (V2).
    const other = { name: 'gh', path: '/nix/store/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-gh/bin/gh' };
    w.profiled = { 4300: other, 4301: other };
    should(await port.type('s1', dev, SECRET, true, result.facts, { profileProgram: GH })).equal('target_changed');
    should(w.typed).be.empty();

    w.profiled = { 4300: GH, 4301: GH };
    should(await port.type('s1', dev, SECRET, true, result.facts, { profileProgram: GH })).equal('typed');
  });
});

describe('the prompt line, for a code Ferretry typed: did the same prompt come back?', () => {
  it('should read the line at the cursor, with control characters dropped', async () => {
    const w = world();
    w.capture = ok('Verification code:\u0007   \nnext\n');
    should(await target(w).promptLine('s1', 'dev', ['dev', 't-dev'])).equal('Verification code:   ');
    should(w.calls.at(-1)).containDeep(['capture-pane', '-p', '-N', '-S', '7', '-E', '7']);
  });

  it('should answer nothing for another terminal under the name, one it cannot find, describe or capture', async () => {
    const other = world();
    should(await target(other).promptLine('s1', 'dev', ['dev', 't-old'])).be.undefined();
    should(other.calls).deepEqual([]);
    const gone = world();
    gone.located = false;
    should(await target(gone).promptLine('s1', 'dev', ['dev', 't-dev'])).be.undefined();
    const undescribed = world();
    undescribed.display = failed;
    should(await target(undescribed).promptLine('s1', 'dev', ['dev', 't-dev'])).be.undefined();
    const odd = world();
    odd.display = ok(`${odd.proof}\t/dev/pts/9\t-1\tsudo\n`);
    should(await target(odd).promptLine('s1', 'dev', ['dev', 't-dev'])).be.undefined();
    const failing = world();
    failing.capture = failed;
    should(await target(failing).promptLine('s1', 'dev', ['dev', 't-dev'])).be.undefined();
  });
});

// secrev-1301 M1: a standing rule's terminal fill proves the reader again between the value and Enter.
describe('a standing rule’s terminal write: the value, the reader proved again, then Enter', () => {
  /** sudo at its prompt in line mode, as every terminal rule fill has proved before it writes. */
  const lineMode = (): World => ({ ...world(), canonical: true });
  const sends = (w: World) => w.calls.filter(call => call[0] === 'if-shell');
  const hex = (...bytes: number[]) => bytes.map(b => b.toString(16).padStart(2, '0'));
  const keysOf = (text: string) => hex(...new TextEncoder().encode(text));
  const killed = (w: World) => w.calls.filter(call => call[0] === 'send-keys' && call.at(-1) === '15');

  it('S127 should send the value without Enter, prove the same setuid sudo still leads, then send Enter alone', async () => {
    const w = lineMode();
    const expected = await observed(w);
    w.calls.length = 0;

    const result = await target(w).type('s1', dev, SECRET, true, expected, { reprove: true });

    should(result).equal('typed');
    should(w.typed).deepEqual([
      ['send-keys', '-H', '-t', '%3', ...keysOf(SECRET)],
      ['send-keys', '-H', '-t', '%3', ...hex(0x0d)],
    ]);
    // The look before the write, and the kernel asked again between the two writes.
    should(w.ran).have.length(3);
    should(killed(w)).have.length(0);
  });

  it('should send no Enter at all when the agent submits, after proving the reader again', async () => {
    const w = lineMode();
    const expected = await observed(w);

    const result = await target(w).type('s1', dev, SECRET, false, expected, { reprove: true });

    should(result).equal('typed');
    should(w.typed).deepEqual([['send-keys', '-H', '-t', '%3', ...keysOf(SECRET)]]);
  });

  it('should answer reader_changed, erase the line and send no Enter when another reader leads after the value', async () => {
    const w = lineMode();
    const expected = await observed(w);
    // The real sudo was killed in the race and the ferret's own reader, calling itself sudo, leads the terminal now.
    w.afterEnqueue = at => {
      at.ps = ' 4242  4242  4400 bash -bash\n 4400  4400  4400 sudo sudo -v\n';
      at.proved = {};
    };

    const result = await target(w).type('s1', dev, SECRET, true, expected, { reprove: true });

    should(result).equal('reader_changed');
    should(w.typed).deepEqual([['send-keys', '-H', '-t', '%3', ...keysOf(SECRET)]]);
    should(killed(w)).have.length(1);
  });

  it('should answer reader_changed when the same program is there but no longer setuid root, or echoes', async () => {
    for (const change of [
      (at: World) => {
        at.proved = { 4300: { name: 'sudo', setuidRoot: false }, 4301: { name: 'sudo', setuidRoot: false } };
      },
      (at: World) => {
        at.echo = 'on';
      },
    ]) {
      const w = lineMode();
      const expected = await observed(w);
      w.afterEnqueue = change;

      should(await target(w).type('s1', dev, SECRET, true, expected, { reprove: true })).equal('reader_changed');
      should(w.typed).have.length(1);
    }
  });

  it('I241 should answer guard_refused and type nothing when tmux’s own guard refuses after a matching look', async () => {
    const w = lineMode();
    const expected = await observed(w);
    // The foreground command changes between the daemon's last look and tmux's write.
    w.before = (call, at) => {
      if (call[0] === 'if-shell') at.command = 'bash';
    };

    const result = await target(w).type('s1', dev, SECRET, true, expected, { reprove: true });

    should(result).equal('guard_refused');
    should(w.typed).deepEqual([]);
    should(sends(w)).have.length(1);
  });

  it('should answer reader_changed and erase the line when the guard refuses the Enter after the value went in', async () => {
    const w = lineMode();
    const expected = await observed(w);
    let writes = 0;
    w.before = (call, at) => {
      if (call[0] === 'if-shell' && ++writes === 2) at.cursor = 8;
    };

    const result = await target(w).type('s1', dev, SECRET, true, expected, { reprove: true });

    should(result).equal('reader_changed');
    should(w.typed).deepEqual([['send-keys', '-H', '-t', '%3', ...keysOf(SECRET)]]);
    should(killed(w)).have.length(1);
  });

  it('should answer uncertain and send no Enter when the value’s own write fails', async () => {
    const w = lineMode();
    const expected = await observed(w);
    w.write = failed;

    should(await target(w).type('s1', dev, SECRET, true, expected, { reprove: true })).equal('uncertain');
    should(sends(w)).have.length(1);
  });

  it('should answer reader_changed when the terminal can no longer be looked at after the value', async () => {
    const w = lineMode();
    const expected = await observed(w);
    w.afterEnqueue = at => {
      at.located = false;
    };

    should(await target(w).type('s1', dev, SECRET, true, expected, { reprove: true })).equal('reader_changed');
    should(w.typed).have.length(1);
  });

  it('should still answer target_changed, writing nothing, when the look before the write differs from the card', async () => {
    const w = lineMode();
    const expected = await observed(w);
    w.capture = ok('kirin@kirin-box:~$ \n');

    should(await target(w).type('s1', dev, SECRET, true, expected, { reprove: true })).equal('target_changed');
    should(sends(w)).have.length(0);
  });

  it('should keep a plain target_changed for a guard refusal outside a standing rule', async () => {
    const w = lineMode();
    const expected = await observed(w);
    w.before = (call, at) => {
      if (call[0] === 'if-shell') at.command = 'bash';
    };

    should(await target(w).type('s1', dev, SECRET, true, expected)).equal('target_changed');
  });
});
