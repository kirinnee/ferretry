import { describe, it } from 'bun:test';
import should from 'should';
import type { FormKey } from '@ferretry/core-ferrets/contract';
import {
  type ClearFrame,
  COMMAND_PROMPT_REF,
  type CommandJudgement,
  type CommandPromptInput,
  type CommandPromptRead,
  episodeOf,
  showsPrompt,
  WardenCommandPrompts,
  WardenDialogWatch,
  type WatchedDialog,
  withoutCountdown,
  yesIsSelected,
} from '../../daemon/lib/index.ts';
import { recordedCommandPrompt, ferretCommandPrompt } from '../../daemon/command-prompt.ts';

/**
 * Warden answers a Claude shell prompt: Yes on a safe command, Esc and one hint on the rest. Every case runs over a FAKE
 * frame drawn the way Claude draws it (`tests/fixtures/permission-prompts/claude-2.1.281-bash.txt`): no real pane.
 */

const ID = 'aaaaaaaaaaaaaaaa';
const QUESTION = 'Do you want to proceed?';

/** The pane Claude draws for a Bash prompt, countdown included when one is ticking. */
function paneOf(command: string, options: { readonly countdown?: string; readonly cursor?: number } = {}): string {
  const cursor = options.cursor ?? 1;
  const row = (number: number, label: string): string => `${cursor === number ? ' ❯' : '  '} ${number}. ${label}`;
  return [
    '────────────────────────────────────────────────────────────────────────',
    ' Bash command',
    '',
    ...command.split('\n').map(line => `   ${line}`),
    '   Look at it',
    '',
    ' This command requires approval',
    '',
    ` ${QUESTION}${options.countdown === undefined ? '' : ` (auto-refuse in ${options.countdown})`}`,
    row(1, 'Yes'),
    row(2, 'Yes, and don’t ask again for this command'),
    row(3, 'No'),
    '',
    ' Esc to cancel · Tab to amend',
  ].join('\n');
}

const shown = (command: string, options?: { readonly countdown?: string; readonly cursor?: number }): ClearFrame => ({
  visible: paneOf(command, options),
  blocking: 'permission',
});
const IDLE: ClearFrame = { visible: '\n ❯ \n', blocking: false };

const watched = (over: Partial<WatchedDialog> = {}): WatchedDialog => ({
  sessionId: 's1',
  name: 'builder',
  harness: 'claude',
  mode: 'auto',
  dialog: { id: ID, harness: 'claude', kind: 'permission' },
  ...over,
});

interface Setup {
  command: string | undefined;
  tool: string;
  /** The countdown now on the pane (and in the recorded question). */
  countdown?: string;
  cursor: number;
  gone: boolean;
  /** The key does not take: the prompt stays. */
  stuck: boolean;
  /** Runs just before the guarded key reads the pane (the prompt changing under us). */
  beforeKey?: (setup: Setup) => void;
  /** Runs on the second frame read (the prompt changing between the judge and the press). */
  onFrame?: (setup: Setup, read: number) => void;
  now: number;
  frameUnreadable: boolean;
}

function stand(over: Partial<Setup> = {}, extra: Partial<ConstructorParameters<typeof WardenCommandPrompts>[0]> = {}) {
  const setup: Setup = {
    command: 'ls -la',
    tool: 'Bash',
    cursor: 1,
    gone: false,
    stuck: false,
    now: 1_000_000,
    frameUnreadable: false,
    ...over,
  };
  let memory: Record<string, readonly string[]> = {};
  let reads = 0;
  let writes = 0;
  const pressed: FormKey[] = [];
  const nudges: { sessionId: string; text: string }[] = [];
  const acts: { action: string; outcome: string; detail: string }[] = [];
  const events: { type: string; data: Readonly<Record<string, string>> }[] = [];
  const currentFrame = (): ClearFrame | undefined => {
    if (setup.frameUnreadable) return undefined;
    if (setup.gone) return IDLE;
    return shown(setup.command ?? '', {
      cursor: setup.cursor,
      ...(setup.countdown === undefined ? {} : { countdown: setup.countdown }),
    });
  };
  const read = (): CommandPromptRead => ({
    id: ID,
    tool: setup.tool,
    question: `${QUESTION}${setup.countdown === undefined ? '' : ` (auto-refuse in ${setup.countdown})`}`,
    ...(setup.command === undefined ? {} : { command: setup.command }),
    detail: 'Look at it',
  });
  const prompts = new WardenCommandPrompts({
    read: async () => (setup.tool === 'none' ? undefined : read()),
    frame: async () => {
      reads += 1;
      setup.onFrame?.(setup, reads);
      return currentFrame();
    },
    key: async (_session, key, stillOn) => {
      setup.beforeKey?.(setup);
      const live = currentFrame();
      if (live === undefined || !stillOn(live)) return false;
      pressed.push(key);
      if (!setup.stuck) setup.gone = true;
      return true;
    },
    nudge: (sessionId, text) => {
      nudges.push({ sessionId, text });
    },
    sleep: async () => undefined,
    nowMs: () => setup.now,
    memory: {
      read: async () => memory,
      write: async next => {
        writes += 1;
        memory = next;
      },
    },
    acted: (_session, action, outcome, detail) => {
      acts.push({ action, outcome, detail });
    },
    record: (type, data) => {
      events.push({ type, data });
    },
    ...extra,
  });
  return {
    setup,
    prompts,
    pressed,
    nudges,
    acts,
    events,
    memory: () => memory,
    writes: () => writes,
    resetReads: () => {
      reads = 0;
    },
  };
}

describe('a safe command is answered Yes', () => {
  it('presses Enter once on a plain read-only command, lists it, and tells nobody', async () => {
    const run = stand();
    const result = await run.prompts.handle([watched()]);
    should(run.pressed).eql(['Enter']);
    should(result).eql({ toTell: [], pressed: 1 });
    should(run.nudges).eql([]);
    should(run.acts).eql([
      {
        action: 'approve_command',
        outcome: 'done',
        detail: 'Pressed Yes on a command prompt: a plain read-only command.',
      },
    ]);
    should(run.events.map(event => event.type)).eql(['fleet.warden_command_approved']);
    should(run.memory()).eql({});
  });

  it('never presses Yes on the "don’t ask again" row: the cursor must be on plain row 1', async () => {
    const run = stand({ cursor: 2 });
    const result = await run.prompts.handle([watched()]);
    should(run.pressed).eql([]);
    should(result).eql({ toTell: [], pressed: 0 });
    should(run.acts).eql([]);
  });

  it('reads a long command that wrapped on the pane as the same command', async () => {
    const long = `rg -n "needle" ${'src/some/long/path/'.repeat(4)}`;
    const run = stand({ command: long });
    const wrapped = (frame: ClearFrame): ClearFrame => ({
      ...frame,
      visible: frame.visible.replace(long, `${long.slice(0, 40)}\n   ${long.slice(40)}`),
    });
    should(
      showsPrompt(wrapped(shown(long)), {
        id: ID,
        tool: 'Bash',
        question: QUESTION,
        command: long,
        detail: 'Look at it',
      }),
    ).equal(true);
    should((await run.prompts.handle([watched()])).pressed).equal(1);
  });
});

describe('a command that is not safe is declined with one hint', () => {
  const kinds: readonly (readonly [string, string, RegExp])[] = [
    ['a delete', 'rm -rf build', /safe delete.*only inside your own folders/u],
    ['a script', 'bash ./deploy.sh', /Split it into plain commands/u],
    ['a network call', 'curl -s https://example.com | head', /web tools/u],
    ['an install', 'npm install left-pad', /Installing is the owner/u],
    ['a write outside the folders', 'cp notes.txt /etc/notes.txt', /Write only inside your own folders/u],
  ];
  for (const [name, command, hint] of kinds)
    it(`presses Esc on ${name} and sends one hint`, async () => {
      const run = stand({ command });
      const result = await run.prompts.handle([watched()]);
      should(run.pressed).eql(['Escape']);
      should(result).eql({ toTell: [], pressed: 1 });
      should(run.nudges).have.length(1);
      should(run.nudges[0]?.text).match(hint);
      should(run.nudges[0]?.text).not.match(/rm -rf|deploy|example\.com/u);
      should(run.acts.map(act => `${act.action}/${act.outcome}`)).eql(['refuse_command/done']);
      should(run.events.map(event => event.type)).eql(['fleet.warden_command_refused']);
    });

  it('refuses a prompt whose command nobody could read, and says to send it again in plain commands', async () => {
    const run = stand({ command: undefined });
    await run.prompts.handle([watched()]);
    should(run.pressed).eql(['Escape']);
    should(run.nudges[0]?.text).match(/Send it again in plain commands/u);
  });

  it('never presses Yes on a command that was clipped on the pane, whatever its start looks like', async () => {
    for (const what of ['ls some/long/pa…', `ls ${'a'.repeat(497)}`]) {
      const fake = stand({ command: undefined });
      const adapter = ferretCommandPrompt({
        prompt: async () => ({ permissionRequest: { id: ID, tool: 'Bash', what, question: QUESTION } }),
      } as never);
      const run = stand({ command: undefined }, { read: adapter.read });
      await run.prompts.handle([watched()]);
      should(run.pressed).eql(['Escape']);
      should(run.nudges[0]?.text).match(/Send it again in plain commands/u);
      should(fake.pressed).eql([]);
    }
  });

  it('refuses and nudges BOTH of two unreadable prompts in one session', async () => {
    const run = stand({ command: undefined });
    await run.prompts.handle([watched()]);
    // The ferret retries; the same words come up again, and the first episode is long over.
    run.setup.gone = false;
    await run.prompts.handle([watched()]);
    should(run.pressed).eql(['Escape', 'Escape']);
    should(run.nudges).have.length(2);
    should(run.acts.filter(act => act.action === 'refuse_command')).have.length(2);
    should(run.memory()).eql({});
  });
});

describe('the prompt must still be the one judged', () => {
  it('presses nothing when the prompt changed between the judge and the press', async () => {
    const run = stand({ command: 'ls' });
    // The recorded command was `ls`; by the press the pane shows a different command.
    run.setup.onFrame = (setup, read) => {
      if (read >= 2) setup.command = 'ls; rm -rf /';
    };
    const read = run.setup.command;
    const result = await run.prompts.handle([watched()]);
    should(read).equal('ls');
    should(run.pressed).eql([]);
    should(result).eql({ toTell: [], pressed: 0 });
    should(run.acts).eql([]);
  });

  it('presses nothing when it changes under the guarded key itself, and reports the key failed', async () => {
    const run = stand({ command: 'ls' });
    run.setup.beforeKey = setup => {
      setup.gone = true;
    };
    const result = await run.prompts.handle([watched()]);
    should(run.pressed).eql([]);
    should(result.toTell).eql([watched()]);
    should(run.acts.map(act => act.outcome)).eql(['failed']);
    should(run.events.map(event => event.type)).eql(['fleet.warden_command_prompt_failed']);
    should(run.memory().s1?.[1]).equal('failed');
  });

  it('presses nothing when the pane cannot be read, or shows no prompt', async () => {
    const unreadable = stand({ frameUnreadable: true });
    should((await unreadable.prompts.handle([watched()])).pressed).equal(0);
    const idle = stand({ gone: true });
    await idle.prompts.handle([watched()]);
    should(idle.pressed).eql([]);
    should(idle.acts).eql([]);
  });

  it('hands the prompt back once when the key did not take, and never presses it twice', async () => {
    const run = stand({ stuck: true });
    const first = await run.prompts.handle([watched()]);
    const second = await run.prompts.handle([watched()]);
    should(run.pressed).eql(['Enter']);
    should(first.toTell).eql([watched()]);
    should(second.toTell).eql([watched()]);
    should(run.acts.map(act => act.outcome)).eql(['failed']);
  });

  it('counts a key the pane refused as not pressed', async () => {
    const run = stand({}, { key: async () => false });
    const result = await run.prompts.handle([watched()]);
    should(result.toTell).eql([watched()]);
    should(run.acts[0]?.outcome).equal('failed');
  });
});

describe('only a prompt Warden may answer is answered', () => {
  it('leaves another harness, another tool, a missing record and another prompt to the notice path', async () => {
    const codex = stand();
    should((await codex.prompts.handle([watched({ harness: 'codex' })])).toTell).have.length(1);
    const edit = stand({ tool: 'Edit' });
    should((await edit.prompts.handle([watched()])).toTell).have.length(1);
    const none = stand({ tool: 'none' });
    should((await none.prompts.handle([watched()])).toTell).have.length(1);
    const screen = stand();
    should(
      (await screen.prompts.handle([watched({ dialog: { id: ID, harness: 'claude', kind: 'mcp-servers' } })])).toTell,
    ).have.length(1);
    const moved = stand();
    const result = await moved.prompts.handle([
      watched({ dialog: { id: 'bbbbbbbbbbbbbbbb', harness: 'claude', kind: 'permission' } }),
    ]);
    should(result).eql({ toTell: [], pressed: 0 });
    for (const run of [codex, edit, none, screen, moved]) should(run.pressed).eql([]);
  });
});

describe('a ferret the owner drives is never typed into', () => {
  const owner = (): WatchedDialog => watched({ mode: 'interactive' });
  const { mode: _mode, ...unknown } = watched();

  for (const [name, command] of [
    ['a safe prompt', 'ls -la'],
    ['an unsafe prompt', 'rm -rf build'],
    ['an unreadable prompt', undefined],
  ] as const)
    it(`presses, declines and nudges nothing on ${name}, and hands it to the notice path unchanged`, async () => {
      const run = stand({ command });
      for (const dialog of [owner(), unknown]) {
        const result = await run.prompts.handle([dialog]);
        should(result).eql({ toTell: [dialog], pressed: 0 });
      }
      should(run.pressed).eql([]);
      should(run.nudges).eql([]);
      should(run.acts).eql([]);
      should(run.events).eql([]);
      should(run.memory()).eql({});
      should(run.writes()).equal(0);
    });
});

describe('a counting-down prompt is one episode', () => {
  it('folds the countdown away', () => {
    should(withoutCountdown('Do you want to proceed? (auto-refuse in 1:52)')).equal(
      withoutCountdown('Do you want to proceed? (auto-refuse in 0:07)'),
    );
    should(withoutCountdown('refusing in 90s')).equal(withoutCountdown('refusing in 3s'));
    should(withoutCountdown('2 minutes left')).equal(withoutCountdown('1 minute left'));
    const read = (countdown: string): CommandPromptRead => ({
      id: countdown,
      tool: 'Bash',
      command: 'ls',
      question: `${QUESTION} (auto-refuse in ${countdown})`,
    });
    should(episodeOf(read('1:52'))).equal(episodeOf(read('0:03')));
    should(episodeOf({ ...read('1:52'), command: 'ls -la' })).not.equal(episodeOf(read('1:52')));
  });

  it('keeps one episode for two minutes of ticking: one hand-back, one Activity line, one waiting clock', async () => {
    const run = stand({ stuck: true });
    for (let second = 120; second >= 0; second -= 10) {
      run.setup.countdown = `${Math.floor(second / 60)}:${String(second % 60).padStart(2, '0')}`;
      run.setup.now += 10_000;
      await run.prompts.handle([watched()]);
    }
    should(run.pressed).eql(['Enter']);
    should(run.acts).have.length(1);
    should(run.events.filter(event => event.type === 'fleet.warden_command_prompt_failed')).have.length(1);
    should(Object.keys(run.memory())).eql(['s1']);
  });

  it('knows its own prompt by its words, countdown or not, and a different command is not it', () => {
    const read: CommandPromptRead = {
      id: ID,
      tool: 'Bash',
      question: `${QUESTION} (auto-refuse in 1:52)`,
      command: 'ls',
      detail: 'Look at it',
    };
    should(showsPrompt(shown('ls', { countdown: '0:09' }), read)).equal(true);
    should(showsPrompt(shown('ls -la'), { ...read, command: 'ls -la' })).equal(true);
    should(showsPrompt(shown('pwd'), read)).equal(false);
    // The command it was judged for is only the start of the one now shown.
    should(showsPrompt(shown('ls; rm -rf /'), read)).equal(false);
    // No dialog title above the question: not the prompt.
    should(showsPrompt({ visible: ` ${QUESTION}\n ❯ 1. Yes`, blocking: 'permission' }, read)).equal(false);
    should(showsPrompt({ visible: paneOf('ls'), blocking: false }, read)).equal(false);
    should(showsPrompt(shown('ls'), { ...read, question: '' })).equal(false);
    should(yesIsSelected(shown('ls'))).equal(true);
    should(yesIsSelected(shown('ls', { cursor: 3 }))).equal(false);
  });
});

describe('the later deciders', () => {
  it('are asked only where the rules have no opinion, with the ferret’s task', async () => {
    const asked: CommandPromptInput[] = [];
    const yes: CommandJudgement = { safe: true };
    const run = stand(
      { command: 'cargo test' },
      {
        task: async () => 'run the unit tests',
        later: async input => {
          asked.push(input);
          return yes;
        },
      },
    );
    await run.prompts.handle([watched()]);
    should(asked).eql([{ sessionId: 's1', command: 'cargo test', task: 'run the unit tests' }]);
    should(run.pressed).eql(['Enter']);
  });

  it('keep the rules’ refusal when they have none either, and are never asked about a delete or a safe command', async () => {
    const asked: string[] = [];
    const later = async (input: CommandPromptInput): Promise<CommandJudgement | undefined> => {
      asked.push(input.command);
      return undefined;
    };
    const unknown = stand({ command: 'frobnicate' }, { later });
    await unknown.prompts.handle([watched()]);
    should(unknown.pressed).eql(['Escape']);
    for (const command of ['rm -rf x', 'ls']) await stand({ command }, { later }).prompts.handle([watched()]);
    should(asked).eql(['frobnicate']);
    // No decider at all: the rules stand.
    const bare = stand({ command: 'frobnicate' });
    await bare.prompts.handle([watched()]);
    should(bare.pressed).eql(['Escape']);
  });
});

describe('the memory', () => {
  it('is written only when it changed', async () => {
    const run = stand();
    await run.prompts.handle([watched()]);
    should(run.writes()).equal(0);
    should(COMMAND_PROMPT_REF).equal('warden:command-prompt');
  });
});

describe('the recorded prompt, as the adapter reads it', () => {
  const prompt = (permissionRequest: unknown) => ({ prompt: async () => ({ permissionRequest }) });
  it('reads a Bash request and its command', async () => {
    const request = { id: ID, tool: 'Bash', what: 'ls -la', question: QUESTION };
    should(await recordedCommandPrompt(prompt(request) as never, 's1')).eql({
      id: ID,
      tool: 'Bash',
      command: 'ls -la',
      question: QUESTION,
    });
    should(await ferretCommandPrompt(prompt(request) as never).read('s1')).eql({
      id: ID,
      tool: 'Bash',
      command: 'ls -la',
      question: QUESTION,
    });
  });

  it('reads a request with no command, or a cut one, as no command', async () => {
    const bare = { id: ID, tool: 'Bash', question: QUESTION };
    should(await recordedCommandPrompt(prompt(bare) as never, 's1')).eql({ id: ID, tool: 'Bash', question: QUESTION });
    should(await recordedCommandPrompt(prompt({ ...bare, what: 'ls some/pa…' }) as never, 's1')).eql({
      id: ID,
      tool: 'Bash',
      question: QUESTION,
    });
    should(await recordedCommandPrompt(prompt({ ...bare, what: 'x'.repeat(500) }) as never, 's1')).eql({
      id: ID,
      tool: 'Bash',
      question: QUESTION,
    });
  });

  it('reads nothing from a ferret with no prompt, a prompt of another shape, or one that cannot be read', async () => {
    should(await recordedCommandPrompt({ prompt: undefined }, 's1')).equal(undefined);
    should(await recordedCommandPrompt(prompt(undefined) as never, 's1')).equal(undefined);
    should(await recordedCommandPrompt(prompt([1]) as never, 's1')).equal(undefined);
    should(await recordedCommandPrompt(prompt({ id: ID, tool: 'Bash' }) as never, 's1')).equal(undefined);
    should(await recordedCommandPrompt({ prompt: async () => Promise.reject(new Error('gone')) } as never, 's1')).equal(
      undefined,
    );
  });
});

describe('the dialog watch asks the command prompt before it tells anyone', () => {
  function watch(
    prompts:
      | { handle(dialogs: readonly WatchedDialog[]): Promise<{ readonly toTell: readonly WatchedDialog[] }> }
      | undefined,
  ) {
    const raised: string[] = [];
    const events: string[] = [];
    let memory: Record<string, readonly string[]> = {};
    const look = new WardenDialogWatch({
      dialogs: async () => [watched()],
      memory: {
        read: async () => memory,
        write: async next => {
          memory = next;
        },
      },
      notices: {
        raise: async notice => {
          raised.push(notice.dialogId);
          return 'created';
        },
        clear: async () => undefined,
      },
      ...(prompts === undefined ? {} : { prompts }),
      record: type => void events.push(type),
    });
    return { look, raised, events };
  }

  it('raises no card for a prompt it answered', async () => {
    const run = watch({ handle: async () => ({ toTell: [] }) });
    await run.look.look(true);
    should(run.raised).eql([]);
  });

  it('raises the notice for a prompt it hands back, and when it is absent', async () => {
    const back = watch({ handle: async dialogs => ({ toTell: dialogs }) });
    await back.look.look(true);
    should(back.raised).eql([ID]);
    const absent = watch(undefined);
    await absent.look.look(true);
    should(absent.raised).eql([ID]);
  });

  it('falls back to the notice, and says why, when the command prompt throws; and is not asked while the Warden is off', async () => {
    const broken = watch({
      handle: async () => {
        throw new Error('no pane');
      },
    });
    await broken.look.look(true);
    should(broken.raised).eql([ID]);
    should(broken.events).containEql('fleet.warden_command_prompt_unavailable');
    let asked = 0;
    const off = watch({
      handle: async () => {
        asked += 1;
        return { toTell: [] };
      },
    });
    await off.look.look(false);
    should(asked).equal(0);
  });
});
