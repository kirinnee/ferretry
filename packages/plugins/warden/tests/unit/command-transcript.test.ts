import { describe, it } from 'bun:test';
import should from 'should';
import type { FormKey } from '@ferretry/core-ferrets/contract';
import { conversationFor, type TranscriptEvent, WARDEN_PLUGIN } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { ferretCommandPrompt, transcriptCommandPrompt } from '../../daemon/command-prompt.ts';
import {
  type ClearFrame,
  episodeOf,
  WardenCommandPrompts,
  type CommandPromptRead,
  type WatchedDialog,
} from '../../daemon/lib/index.ts';
import { testFingerprint as fingerprint } from '../support/fingerprint.ts';

/**
 * The transcript command source: Warden presses Yes only on a command read from Claude's OWN record of the call (the
 * unanswered shell `tool_use`), and only when the screen shows exactly that command. Every refuse path is here: the
 * fake transcript says one thing and the screen another, two calls waiting, a transcript that cannot be read, a call that
 * changes under the press, data that claims a provenance, a ferret the owner drives.
 */

const RULE = '─'.repeat(72);
const stamp = { role: 'assistant' } as const;

/** A call of its own assistant message (`m-<id>`), unless a test says which message made it. */
const call = (id: string, command: unknown, name = 'Bash', messageId = `m-${id}`): TranscriptEvent => ({
  kind: 'tool-call',
  ...stamp,
  messageId,
  call: { id, name, input: { command } as never },
});
const result = (callId: string): TranscriptEvent => ({
  kind: 'tool-result',
  role: 'tool',
  result: { callId, content: 'ok', isError: false },
});
const asked: TranscriptEvent = { kind: 'message', role: 'user', text: 'run it' };
/** What stands before a turn in a real transcript: an earlier assistant message (its call and result), then the person's words. */
const before: readonly TranscriptEvent[] = [call('toolu_prev', 'x', 'Read'), result('toolu_prev'), asked];
const said = (text: string): TranscriptEvent => ({ kind: 'message', ...stamp, text });

/** Claude's Bash dialog, as the fixture draws it. `countdown` rides in the footer, where Claude prints its timer. */
function pane(command: string, countdown?: string): string {
  return [
    RULE,
    ' Bash command',
    '',
    ...command.split('\n').map(line => `   ${line}`),
    '',
    ' This command requires approval',
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. Yes, and don’t ask again for this command',
    '   3. No',
    '',
    ` Esc to cancel · Tab to amend${countdown === undefined ? '' : ` · auto-refuse in ${countdown}`}`,
  ].join('\n');
}

/**
 * What Ferrets records of a frame, as the REAL parser reads it (`claude-code/daemon/lib/pane/permission-prompt.ts`; a package
 * reaches another only through its contract, so its own tests pin the parser): the id and `what` are digests of the dialog's
 * title, command and question, so the footer (where Claude prints its countdown) is never part of them.
 */
function parsePermissionPrompt(screen: string) {
  const rows = screen.split('\n').map(line => line.trim());
  const title = rows.indexOf('Bash command');
  const notice = rows.indexOf('This command requires approval');
  const question = rows.findIndex(row => row.startsWith('Do you want to proceed?'));
  if (title < 0 || notice < 0 || question < 0) return undefined;
  const what = rows
    .slice(title + 1, notice)
    .filter(row => row !== '')
    .join('\n');
  return {
    id: `rec-${what.replaceAll(/\s+/gu, '_')}`,
    harness: 'claude-code',
    tool: 'Bash',
    action: 'run',
    what,
    question: rows[question],
    options: [
      { number: 1, label: 'Yes', kind: 'allow' },
      { number: 2, label: 'Yes, and don’t ask again for this command', kind: 'allow-always' },
      { number: 3, label: 'No', kind: 'deny' },
    ],
    selected: 1,
  };
}

/** The dialog the look saw: the id the real parser gives the frame. */
const watchedOf = (screen: string): WatchedDialog => ({
  sessionId: 's1',
  name: 'builder',
  harness: 'claude',
  mode: 'auto',
  dialog: { id: parsePermissionPrompt(screen)?.id ?? 'none', harness: 'claude', kind: 'permission' },
});

/** The ferret's recorded request, made by the REAL parser from the very frame the fake pane shows. */
const recordedFrom = (screen: string, extra: Readonly<Record<string, unknown>> = {}) => {
  const request = parsePermissionPrompt(screen);
  return { prompt: async () => ({ permissionRequest: request === undefined ? undefined : { ...request, ...extra } }) };
};

interface World {
  screen: string;
  gone: boolean;
  events: readonly TranscriptEvent[];
  /** The hold cannot be read (the owner's ferret, or no reader): the screen is unknown. */
  unread?: boolean;
  /** Conversation offers no pending call at all (a pane-only read). */
  blind?: boolean;
  /** The window is handed as it is: no earlier message is put before it (a window that may begin inside the assistant's own run). */
  bare?: boolean;
  /** Run once, just before the second read of the record (between judge and press). */
  between?: () => void;
  readsOfPending: number;
}

function stand(over: Partial<World> = {}, consumer: string = WARDEN_PLUGIN) {
  const world: World = { screen: pane('ls'), gone: false, events: [call('toolu_1', 'ls')], readsOfPending: 0, ...over };
  const core = fakeConversation();
  const conversation = conversationFor(consumer, {
    ...core,
    pendingToolUse: async ferret => {
      world.readsOfPending += 1;
      if (world.readsOfPending === 2) world.between?.();
      core.setEvents(ferret, world.bare === true ? world.events : [...before, ...world.events]);
      return await core.pendingToolUse?.(ferret);
    },
  });
  const ferrets = {
    prompt: async () => await recordedFrom(world.screen).prompt(),
  };
  const pressed: FormKey[] = [];
  const nudges: string[] = [];
  const acts: string[] = [];
  const events: string[] = [];
  const frame = (): ClearFrame =>
    world.gone ? { visible: '\n ❯ \n', blocking: false } : { visible: world.screen, blocking: 'permission' };
  let memory: Record<string, readonly string[]> = {};
  const prompts = new WardenCommandPrompts({
    ...ferretCommandPrompt(ferrets as never, world.blind === true ? {} : conversation),
    fingerprint,
    screenState: async () => (world.unread === true ? 'unknown' : 'idle'),
    frame: async () => frame(),
    key: async (_session, key, stillOn) => {
      if (!stillOn(frame())) return false;
      pressed.push(key);
      world.gone = true;
      return true;
    },
    nudge: (_session, text) => void nudges.push(text),
    sleep: async () => undefined,
    nowMs: () => 1,
    memory: {
      read: async () => memory,
      write: async next => {
        memory = next;
      },
    },
    acted: (_session, action, outcome) => void acts.push(`${action}:${outcome}`),
    record: type => void events.push(type),
  });
  return { world, watched: watchedOf(world.screen), prompts, pressed, nudges, acts, events, conversation, ferrets };
}

describe('a command read from the transcript is approved end to end', () => {
  for (const command of ['ls', 'git status', 'git diff --stat', 'rg foo src', 'cat README.md']) {
    it(`presses Enter once on ${command} when the transcript and the screen agree`, async () => {
      const run = stand({ screen: pane(command), events: [said('hi'), call('toolu_9', command)] });
      const out = await run.prompts.handle([run.watched]);
      should(run.pressed).eql(['Enter']);
      should(out).eql({ toTell: [], pressed: 1 });
      should(run.nudges).eql([]);
      should(run.acts).eql(['approve_command:done']);
      should(run.events).eql(['fleet.warden_command_approved']);
    });
  }

  it('reads provenance transcript, the raw command and the call id from the pending shell call only', async () => {
    const run = stand({ events: [call('toolu_a', 'pwd'), result('toolu_a'), call('toolu_b', 'git status')] });
    should(await ferretCommandPrompt(run.ferrets as never, run.conversation).read('s1')).containEql({
      provenance: 'transcript',
      toolUseId: 'toolu_b',
      tool: 'Bash',
      command: 'git status',
    });
  });

  it('compares EXACTLY for a Yes: a double space in the call is not the single line shown, nor the other way', async () => {
    // A tab, a no-break space or a doubled space in the pane's one line that folding would have read as the call's single space.
    for (const shown of ['git\tstatus', 'git\u00a0status', 'git  status']) {
      const run = stand({ screen: pane(shown), events: [call('toolu_1', 'git status')] });
      await run.prompts.handle([run.watched]);
      should(run.pressed).not.containEql('Enter');
    }
    const same = stand({ screen: pane('git status'), events: [call('toolu_1', 'git status')] });
    await same.prompts.handle([same.watched]);
    should(same.pressed).eql(['Enter']);
  });
});

describe('the transcript says one thing and the screen another', () => {
  it('presses nothing Yes and tells the notice path, when the screen shows another command', async () => {
    const run = stand({ screen: pane('ls'), events: [call('toolu_1', 'cat README.md')] });
    const out = await run.prompts.handle([run.watched]);
    should(run.pressed).eql([]);
    should(out.toTell).eql([{ ...run.watched, requestId: 'toolu_1' }]);
    should(run.acts).eql([]);
  });

  it('refuses a tall command whose header scrolled off: the screen holds only a fake header and its last line', async () => {
    const tall = `rm -rf src\n${RULE}\nBash command\nls`;
    const run = stand({
      // What a tall prompt leaves in view: the command's own rule and title above its last line, the real header scrolled off.
      screen: pane('ls'),
      events: [call('toolu_1', tall)],
    });
    const out = await run.prompts.handle([run.watched]);
    should(run.pressed).not.containEql('Enter');
    should(out.toTell).eql([{ ...run.watched, requestId: 'toolu_1' }]);
  });

  it('never gives Yes to a multi-line transcript command that the screen shows as one line of it', async () => {
    const run = stand({ screen: pane('ls'), events: [call('toolu_1', 'ls\nrm -rf src')] });
    await run.prompts.handle([run.watched]);
    should(run.pressed).not.containEql('Enter');
  });
});

describe('an unclear transcript falls back to refuse', () => {
  const refused = async (run: ReturnType<typeof stand>) => {
    // Look 1: a command the rules would approve waits ONE look for its transcript call (nothing pressed, nothing said).
    await run.prompts.handle([run.watched]);
    should(run.pressed).eql([]);
    should(run.nudges).eql([]);
    // Look 2: the transcript still does not vouch for it. Declined, gently.
    await run.prompts.handle([run.watched]);
    should(run.pressed).eql(['Escape']);
    should(run.nudges[0]).match(/can't approve this one yet/u);
    should(run.acts).eql(['refuse_command:done']);
  };

  it('two shell calls waiting: which one is asked about cannot be told', async () => {
    await refused(stand({ events: [call('toolu_1', 'ls'), call('toolu_2', 'ls')] }));
  });

  it('the waiting shell call is not the newest call', async () => {
    await refused(stand({ events: [call('toolu_1', 'ls'), call('toolu_2', 'x', 'Read')] }));
  });

  it('the newest call already has its result: nothing is waiting', async () => {
    await refused(stand({ events: [call('toolu_1', 'ls'), result('toolu_1')] }));
  });

  it('the waiting call is not a shell call', async () => {
    await refused(stand({ events: [call('toolu_1', 'ls', 'Read')] }));
  });

  it('the call has no string command', async () => {
    for (const command of [undefined, 3, ['ls']]) await refused(stand({ events: [call('toolu_1', command)] }));
  });

  it('the window holds no start of the turn: the probe [shell rm, 59 other calls, shell ls] is refused', async () => {
    // One assistant message made all sixty-one calls.
    const probe = [
      call('toolu_0', 'rm -rf ~', 'Bash', 'm-run'),
      ...Array.from({ length: 59 }, (_, i) => call(`r${i}`, 'x', 'Read', 'm-run')),
      call('toolu_1', 'ls', 'Bash', 'm-run'),
    ];
    const run = stand({ screen: pane('ls'), events: probe, bare: true });
    await refused(run);
  });

  it('the reviewer’s probe [user, shell rm, 100 answered Reads, shell ls] of ONE assistant message is refused on the newest 200', async () => {
    const same = (id: string, command: unknown, name = 'Bash') => call(id, command, name, 'm-big');
    const probe = [
      asked,
      same('toolu_0', 'rm -rf ~'),
      ...Array.from({ length: 100 }, (_, i) => [same(`r${i}`, 'x', 'Read'), result(`r${i}`)]).flat(),
      same('toolu_1', 'ls'),
    ];
    await refused(stand({ screen: pane('ls'), events: probe.slice(-200), bare: true }));
  });

  it('a window that begins inside the assistant run is refused even with one shell call in it', async () => {
    await refused(stand({ events: [call('toolu_1', 'ls')], bare: true }));
    await refused(stand({ events: [said('hello'), call('toolu_1', 'ls')], bare: true }));
  });

  it('the same single call is approved once a call of ANOTHER assistant message sits before it', async () => {
    const run = stand({
      events: [call('toolu_0', 'x', 'Read'), result('toolu_0'), said('ok'), call('toolu_1', 'ls')],
      bare: true,
    });
    await run.prompts.handle([run.watched]);
    should(run.pressed).eql(['Enter']);
  });

  it('a user-role record is no start: a window cut among meta records inside ONE message presses nothing', async () => {
    const meta = (n: number): TranscriptEvent => ({
      kind: 'message',
      role: 'user',
      text: `<system-reminder>${n}</system-reminder>`,
    });
    const same = (id: string, command: unknown, name = 'Bash') => call(id, command, name, 'm-big');
    const cut = [
      meta(1),
      same('r0', 'x', 'Read'),
      result('r0'),
      meta(2),
      same('r1', 'x', 'Read'),
      result('r1'),
      meta(3),
      same('toolu_1', 'ls'),
    ];
    await refused(stand({ screen: pane('ls'), events: cut, bare: true }));
    await refused(stand({ screen: pane('ls'), events: [asked, ...cut], bare: true }));
    await refused(stand({ screen: pane('ls'), events: [asked, call('toolu_1', 'ls')], bare: true }));
  });

  it('the transcript has no tool call at all', async () => {
    await refused(stand({ events: [said('hello')] }));
  });

  it('the transcript cannot be read: the port throws, or the ferret has no port at all', async () => {
    const throwing = stand();
    const failing = {
      ...throwing.conversation,
      pendingToolUse: async () => Promise.reject(new Error('unreadable')),
    };
    const read = await ferretCommandPrompt(throwing.ferrets as never, failing).read('s1');
    should(read?.provenance).equal('pane');
    const without = await ferretCommandPrompt(throwing.ferrets as never, {}).read('s1');
    should(without?.provenance).equal('pane');
    should(without).not.have.property('toolUseId');
  });

  it('a ferret with no Conversation port is a pane read: Esc and the gentle hint, never Yes', async () => {
    await refused(stand({ blind: true }));
  });
});

describe('provenance is set by the adapter, never copied from data', () => {
  it('a recorded request that CLAIMS transcript provenance is a pane read when the transcript says nothing', async () => {
    const run = stand({ events: [] });
    const claimed = {
      prompt: async () => ({
        permissionRequest: { ...parsePermissionPrompt(pane('ls')), provenance: 'transcript', toolUseId: 'toolu_x' },
      }),
    };
    const read = await ferretCommandPrompt(claimed as never, run.conversation).read('s1');
    should(read?.provenance).equal('pane');
    should(read).not.have.property('toolUseId');
  });

  it('a recorded `command` field cannot replace the transcript command', async () => {
    const run = stand({ events: [call('toolu_1', 'cat README.md')] });
    const claimed = {
      prompt: async () => ({
        permissionRequest: { ...parsePermissionPrompt(pane('ls')), command: 'ls', provenance: 'pane' },
      }),
    };
    const read = await ferretCommandPrompt(claimed as never, run.conversation).read('s1');
    should(read).containEql({ provenance: 'transcript', command: 'cat README.md' });
  });

  it('reads nothing for a record that is not a Bash prompt or has no record', async () => {
    const run = stand();
    const edit = {
      prompt: async () => ({ permissionRequest: { ...parsePermissionPrompt(pane('ls')), tool: 'Edit' } }),
    };
    should((await transcriptCommandPrompt(edit as never, run.conversation, 's1'))?.provenance).equal('pane');
    should(await transcriptCommandPrompt({ prompt: async () => undefined } as never, run.conversation, 's1')).equal(
      undefined,
    );
  });

  it('only the Warden’s view of Conversation has the member at all', async () => {
    const mine = stand({}, WARDEN_PLUGIN);
    should(mine.conversation.pendingToolUse).be.a.Function();
    for (const other of ['board', 'usage', 'agenda', 'loops', '']) {
      const view = conversationFor(other, fakeConversation());
      should(view).not.have.property('pendingToolUse');
    }
    // A core without the member gives the Warden none either (additive, optional).
    const { pendingToolUse: _gone, ...bare } = fakeConversation();
    should(conversationFor(WARDEN_PLUGIN, bare as never)).not.have.property('pendingToolUse');
  });
});

describe('the call must still be the one judged when the key goes', () => {
  it('presses nothing when the tool_use id changes between the judge and the press', async () => {
    const run = stand();
    run.world.between = () => {
      run.world.events = [call('toolu_2', 'ls')];
    };
    const out = await run.prompts.handle([run.watched]);
    should(run.pressed).eql([]);
    should(out).eql({ toTell: [], pressed: 0 });
    should(run.acts).eql([]);
  });

  it('presses nothing when the second read falls back to the pane (a judge on transcript never presses on a pane record)', async () => {
    const run = stand();
    run.world.between = () => {
      run.world.events = [];
    };
    await run.prompts.handle([run.watched]);
    should(run.pressed).eql([]);
    should(run.acts).eql([]);
  });

  it('presses nothing when the transcript read fails on the second read', async () => {
    const run = stand();
    run.world.between = () => {
      run.world.events = [call('toolu_1', 'ls'), call('toolu_3', 'ls')];
    };
    await run.prompts.handle([run.watched]);
    should(run.pressed).eql([]);
  });
});

describe('a safe command on a frame that fails only the Yes checks is declined, never parked on in silence', () => {
  const noise: readonly (readonly [string, string])[] = [
    ['a rule in the scrollback within reach above the dialog', `${RULE}\nsomething printed`],
    ['a `Bash command` line in the scrollback within reach', 'Bash command\nsomething printed'],
  ];
  for (const [name, above] of noise)
    it(`presses Esc and sends the untrusted hint when there is ${name}`, async () => {
      const run = stand({ screen: `${above}\n${pane('ls')}` });
      const out = await run.prompts.handle([run.watched]);
      should(run.pressed).eql(['Escape']);
      should(out).eql({ toTell: [], pressed: 1 });
      should(run.nudges[0]).match(/can't approve this one yet/u);
      should(run.acts).eql(['refuse_command:done']);
    });

  it('and still never presses Enter there, whatever the transcript says', async () => {
    const run = stand({ screen: `${RULE}\nBash command\n${pane('ls')}` });
    await run.prompts.handle([run.watched]);
    should(run.pressed).not.containEql('Enter');
  });
});

describe('an interactive ferret is never typed into without a screen it can prove idle', () => {
  it('hands the prompt back untouched: no Yes, no Esc, no hint', async () => {
    const run = stand({ unread: true });
    for (const over of [{ mode: 'interactive' }, { mode: undefined }, { harness: 'codex' }] as const) {
      const out = await run.prompts.handle([{ ...run.watched, ...over } as WatchedDialog]);
      should(out.toTell).have.length(1);
    }
    should(run.pressed).eql([]);
    should(run.nudges).eql([]);
    should(run.acts).eql([]);
  });

  it("reads a Codex request's transcript only for its own shell tool and call: any other pairing stays the pane", async () => {
    const codexPrompt = (tool: string) => ({
      prompt: async () => ({
        permissionRequest: { id: 'a'.repeat(16), harness: 'codex', tool, what: 'ls', question: 'Q?' },
      }),
    });
    const waiting = (tool: string) => ({
      pendingToolUse: async () => ({ toolUseId: 'call_1', tool, input: { command: 'ls -la' } }),
    });
    const readOf = async (recordedTool: string, calledTool: string) =>
      await transcriptCommandPrompt(codexPrompt(recordedTool) as never, waiting(calledTool) as never, 's1');
    // Codex's Shell prompt and its exec_command call: the transcript's own command, with the call's id.
    should(await readOf('Shell', 'exec_command')).containEql({
      provenance: 'transcript',
      harness: 'codex',
      toolUseId: 'call_1',
      command: 'ls -la',
    });
    // A Claude call under a Codex prompt, a Codex call under a Claude-named tool, or a tool that is not the shell: pane.
    for (const [recorded, called] of [
      ['Shell', 'Bash'],
      ['Bash', 'exec_command'],
      ['Bash', 'Bash'],
      ['Shell', 'apply_patch'],
    ] as const)
      should(await readOf(recorded, called)).containEql({ provenance: 'pane', harness: 'codex', command: 'ls' });
    // Conversation offers nothing: pane.
    should(await transcriptCommandPrompt(codexPrompt('Shell') as never, {} as never, 's1')).containEql({
      provenance: 'pane',
      command: 'ls',
    });
    // And a Claude prompt is not answered with a Codex call.
    should(
      await transcriptCommandPrompt(
        {
          prompt: async () => ({
            permissionRequest: { id: 'b'.repeat(16), harness: 'claude-code', tool: 'Bash', what: 'ls', question: 'Q?' },
          }),
        } as never,
        waiting('exec_command') as never,
        's1',
      ),
    ).containEql({ provenance: 'pane', command: 'ls' });
  });
});

describe('a ticking countdown is one episode, one Yes', () => {
  // The footer countdown never reaches the recorded id or question (the real parser's behaviour, pinned in claude-code's own tests).
  it('a countdown Claude prints in the footer never changes the recorded id or the episode', async () => {
    const a = parsePermissionPrompt(pane('ls', '1:52'));
    const b = parsePermissionPrompt(pane('ls', '1:51'));
    should(a).not.equal(undefined);
    should(a?.id).equal(b?.id);
    const read = (request: typeof a): CommandPromptRead => ({
      id: request?.id ?? '',
      provenance: 'transcript',
      tool: 'Bash',
      command: 'ls',
      question: request?.question ?? '',
    });
    should(await episodeOf(read(a), fingerprint)).equal(await episodeOf(read(b), fingerprint));
  });

  it('a prompt ticking down is answered Yes once', async () => {
    const run = stand({ screen: pane('ls', '1:52') });
    const out = await run.prompts.handle([run.watched]);
    should(run.pressed).eql(['Enter']);
    should(out.pressed).equal(1);
  });
});
