import { describe, it } from 'bun:test';
import should from 'should';
import { fakeAsks, wardenAsks } from '../support/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { agendaDialogNotices, conversationAsked, ferretDialogs, ferretInventory } from '../../daemon/dialogs.ts';
import {
  type DialogNotice,
  dialogNotice,
  dialogNoticeRef,
  GONE_LOOKS,
  PROMPT_STANDING_LOOKS,
  permissionAsDialog,
  planDialogNotices,
  WardenDialogWatch,
  WatchedDialogSchema,
  type WardenFleetSession,
  type WatchedDialog,
  type WatchedDialogWords,
} from '../../daemon/lib/index.ts';

/**
 * O11 step 3: a screen no home key can answer (an MCP approval, a hooks review, a settings error, a tool prompt) stops a
 * ferret until somebody chooses. The Warden tells its owner ONCE per ferret per dialog episode — not once per look.
 */

const words = (over: Partial<WatchedDialogWords> = {}): WatchedDialogWords => ({
  id: 'aaaaaaaaaaaaaaaa',
  harness: 'claude-code',
  kind: 'mcp-servers',
  ...over,
});
const watched = (sessionId: string, over: Partial<WatchedDialogWords> = {}): WatchedDialog => ({
  sessionId,
  name: `${sessionId}-name`,
  dialog: words(over),
});

/** The watch over fakes: what the fleet shows now, what the memory holds, and every notice raised or closed. */
function stand(
  initial: Record<string, readonly string[]> = {},
  lead?: (watched: WatchedDialog, episode: string) => Promise<boolean>,
  asked?: (watched: WatchedDialog) => Promise<boolean>,
) {
  let memory: Record<string, readonly string[]> = initial;
  const log = { raised: [] as DialogNotice[], cleared: [] as string[], events: [] as string[] };
  const state = {
    dialogs: [] as readonly WatchedDialog[],
    refuse: false,
    unreadable: false,
    unreadablePrompts: [] as readonly string[],
  };
  const watch = new WardenDialogWatch({
    dialogs: async () => {
      if (state.unreadable) throw new Error('the fleet could not be read');
      return { dialogs: state.dialogs, unreadable: state.unreadablePrompts };
    },
    memory: {
      read: async () => memory,
      write: async next => {
        memory = next;
      },
    },
    notices: {
      raise: async notice => {
        if (state.refuse) return 'rejected';
        log.raised.push(notice);
        return 'created';
      },
      clear: async (sessionId, ref) => {
        log.cleared.push(`${sessionId}|${ref}`);
      },
    },
    ...(lead === undefined ? {} : { lead }),
    ...(asked === undefined ? {} : { asked }),
    record: type => {
      log.events.push(type);
    },
  });
  return { watch, state, log, memory: () => memory };
}

describe('the dialog notice', () => {
  it('should say only fixed words: the ferret, the kind, the harness, and to open its terminal', () => {
    // Act
    const notice = dialogNotice(watched('f1'));

    // Assert
    should(notice.sessionId).equal('f1');
    should(notice.ref).equal(dialogNoticeRef('aaaaaaaaaaaaaaaa'));
    should(notice.subject).equal('F1-Name is waiting on a mcp-servers prompt in Claude Code');
    should(notice.why).equal(
      'F1-Name is waiting on a mcp-servers prompt in Claude Code; open its terminal to read and choose.',
    );
    should(notice.howToResolve).containEql('never chooses');
    should(notice.howToResolve).containEql('terminal');
  });

  it('should carry NO pane text: a screen read off a ferret’s state keeps only its id, harness and kind', () => {
    // Arrange: the screen as Ferrets serves it (pane text and all)
    const dialog = WatchedDialogSchema.parse({
      id: 'aaaaaaaaaaaaaaaa',
      harness: 'claude-code',
      kind: 'mcp-servers',
      title: 'New MCP server found in this project',
      body: 'The server docs would run a command.',
      options: [
        { number: 1, label: 'Use this MCP server', grantsTrust: true },
        { number: 2, label: 'Continue without using this MCP server' },
      ],
    });

    // Act
    const everything = JSON.stringify(dialogNotice({ sessionId: 'f1', name: 'ada', dialog }));

    // Assert
    should(Object.keys(dialog).sort()).eql(['harness', 'id', 'kind']);
    for (const paneText of [
      'New MCP server found',
      'The server docs would run a command.',
      'Use this MCP server',
      'Continue without using this MCP server',
      'trusts something',
    ])
      should(everything).not.containEql(paneText);
  });

  it('should carry NO field of a permission prompt: a secret-shaped command is in no notice field', () => {
    // Arrange: a tool prompt whose command holds a bearer token
    const secret = 'Authorization: Bearer abc123SECRETtoken456';
    const dialog = permissionAsDialog({
      id: 'bbbbbbbbbbbbbbbb',
      harness: 'claude-code',
      tool: 'Bash',
      action: 'run',
      what: `curl -H "${secret}" https://example.test/x`,
      question: `Do you want to run curl with ${secret}?`,
      options: [
        { number: 1, label: `Yes, and don't ask again for ${secret}` },
        { number: 2, label: 'No' },
      ],
    }) as WatchedDialogWords;

    // Act
    const notice = dialogNotice({ sessionId: 'f1', name: 'ada', dialog });

    // Assert: nothing of the pane, in any field
    const everything = JSON.stringify(notice);
    for (const leaked of ['abc123', 'Bearer', 'curl', 'example.test', 'Bash', "don't ask again", 'Do you want'])
      should(everything).not.containEql(leaked);
    should(notice.subject).equal('Ada is waiting on a permission prompt in Claude Code');
  });

  it('should name Codex, and read a dialog with no harness', () => {
    // Act
    const notice = dialogNotice(watched('f2', { harness: 'codex' }));
    const unnamed = dialogNotice(watched('f3', { harness: undefined }));

    // Assert
    should(notice.subject).containEql('in Codex');
    should(unnamed.subject).containEql('in its harness');
  });

  it('should not let a kind that is not a plain slug into the notice', () => {
    // Act
    const notice = dialogNotice(watched('f4', { kind: 'Bearer abc123 \n rm -rf /' }));

    // Assert
    should(JSON.stringify(notice)).not.containEql('abc123');
    should(notice.subject).containEql('other prompt');
  });

  it('should read a tool-permission prompt as a dialog of kind permission with NONE of its words, and refuse what is not one', () => {
    // Act
    const read = permissionAsDialog({
      id: 'bbbbbbbbbbbbbbbb',
      harness: 'claude-code',
      tool: 'Bash',
      action: 'run',
      what: 'rm -rf build',
      question: 'Do you want to proceed?',
      options: [
        { number: 1, label: 'Yes' },
        { number: 2, label: 'No' },
      ],
    });
    const bare = permissionAsDialog({ id: 'cccccccccccccccc', tool: 'Edit', question: 'Make this edit?' });

    // Assert
    should(read).eql({ id: 'bbbbbbbbbbbbbbbb', harness: 'claude-code', kind: 'permission' });
    should(bare).eql({ id: 'cccccccccccccccc', kind: 'permission' });
    should(
      JSON.stringify(dialogNotice({ sessionId: 'f1', name: 'ada', dialog: read as WatchedDialogWords })),
    ).not.containEql('rm -rf build');
    should(permissionAsDialog({ nope: 1 })).equal(undefined);
    should(permissionAsDialog(undefined)).equal(undefined);
  });
});

describe('planning one look', () => {
  it('should raise a dialog never told about, once per ferret', () => {
    // Act
    const plan = planDialogNotices({ dialogs: [watched('f1'), watched('f2')], memory: {} });

    // Assert
    should(plan.raise.map(each => each.sessionId)).eql(['f1', 'f2']);
    should(plan.clear).eql([]);
  });

  it('should raise nothing for the same dialog on the same ferret, however many looks see it', () => {
    // Act
    const plan = planDialogNotices({ dialogs: [watched('f1')], memory: { f1: ['aaaaaaaaaaaaaaaa', '1'] } });

    // Assert
    should(plan.raise).eql([]);
    should(plan.clear).eql([]);
    should(plan.next).eql({ f1: ['aaaaaaaaaaaaaaaa', '0'] });
  });

  it('should leave the usage-limit dialog to the auto-move', () => {
    // Act
    const plan = planDialogNotices({ dialogs: [watched('f1', { kind: 'usage-limit' })], memory: {} });

    // Assert
    should(plan.raise).eql([]);
  });

  it('should close the old notice and raise the new one when ANOTHER dialog stands on the ferret', () => {
    // Act
    const plan = planDialogNotices({
      dialogs: [watched('f1', { id: 'dddddddddddddddd' })],
      memory: { f1: ['aaaaaaaaaaaaaaaa', '0'] },
    });

    // Assert
    should(plan.clear).eql([{ sessionId: 'f1', dialogId: 'aaaaaaaaaaaaaaaa' }]);
    should(plan.raise.map(each => each.dialog.id)).eql(['dddddddddddddddd']);
  });

  it('should keep the episode through a look that misses the dialog, and end it on the next miss', () => {
    // Act
    const first = planDialogNotices({ dialogs: [], memory: { f1: ['aaaaaaaaaaaaaaaa', '0'] } });
    const last = planDialogNotices({ dialogs: [], memory: { f1: ['aaaaaaaaaaaaaaaa', String(GONE_LOOKS - 1)] } });

    // Assert
    should(first.clear).eql([]);
    should(first.next).eql({ f1: ['aaaaaaaaaaaaaaaa', '1'] });
    should(last.clear).eql([{ sessionId: 'f1', dialogId: 'aaaaaaaaaaaaaaaa' }]);
    should(last.next).eql({});
  });

  it('should drop a memory entry that holds no dialog and read a missing miss count as none', () => {
    // Act
    const plan = planDialogNotices({ dialogs: [], memory: { f1: [], f2: ['eeeeeeeeeeeeeeee'] } });

    // Assert
    should(plan.next).eql({ f2: ['eeeeeeeeeeeeeeee', '1'] });
  });
});

/** A tool-permission prompt of a ferret in the given mode. */
const prompt = (sessionId: string, mode: WatchedDialog['mode'], id = 'bbbbbbbbbbbbbbbb'): WatchedDialog => ({
  ...watched(sessionId, { id, kind: 'permission' }),
  ...(mode === undefined ? {} : { mode }),
});

describe('a prompt makes no card for an autonomous ferret', () => {
  it('should hold the prompt of an auto ferret, once, and raise nothing for it', () => {
    // Act
    const first = planDialogNotices({ dialogs: [prompt('f1', 'auto')], memory: {} });
    const again = planDialogNotices({ dialogs: [prompt('f1', 'auto')], memory: first.next });

    // Assert
    should(first.raise).eql([]);
    should(first.held.map(each => each.sessionId)).eql(['f1']);
    should(first.next).eql({ f1: ['bbbbbbbbbbbbbbbb', '0', 'no-card', '1', 'bbbbbbbbbbbbbbbb', '-'] });
    should(again.held).eql([]);
    should(again.next).eql({ f1: ['bbbbbbbbbbbbbbbb', '0', 'no-card', '2', 'bbbbbbbbbbbbbbbb', '-'] });
  });

  it('should still raise the notice for an interactive ferret, and for one not known to be autonomous', () => {
    // Act
    const plan = planDialogNotices({ dialogs: [prompt('f1', 'interactive'), prompt('f2', undefined)], memory: {} });

    // Assert
    should(plan.raise.map(each => each.sessionId)).eql(['f1', 'f2']);
    should(plan.held).eql([]);
  });

  it("should never raise for an auto ferret's OTHER dialogs: a screen of another kind keeps its notice", () => {
    // Act
    const plan = planDialogNotices({ dialogs: [{ ...watched('f1'), mode: 'auto' }], memory: {} });

    // Assert
    should(plan.raise.map(each => each.sessionId)).eql(['f1']);
  });

  it('should end a held episode after the misses, with no notice to close, and keep it through one miss', () => {
    // Arrange
    const memory = { f1: ['bbbbbbbbbbbbbbbb', '0', 'no-card', '1', 'bbbbbbbbbbbbbbbb', '-'] };

    // Act
    const missed = planDialogNotices({ dialogs: [], memory });
    const gone = planDialogNotices({
      dialogs: [],
      memory: { f1: ['bbbbbbbbbbbbbbbb', String(GONE_LOOKS - 1), 'no-card', '1', 'bbbbbbbbbbbbbbbb', '-'] },
    });

    // Assert
    should(missed.next).eql({ f1: ['bbbbbbbbbbbbbbbb', '1', 'no-card', '1', 'bbbbbbbbbbbbbbbb', '-'] });
    should(gone.clear).eql([]);
    should(gone.next).eql({});
  });

  it('should keep the held mark through a look that sees the same prompt after a miss, and drop it for another dialog', () => {
    // Act
    const same = planDialogNotices({
      dialogs: [prompt('f1', 'auto')],
      memory: { f1: ['bbbbbbbbbbbbbbbb', '1', 'no-card', '2', 'bbbbbbbbbbbbbbbb', '-'] },
    });
    const other = planDialogNotices({
      dialogs: [watched('f1', { id: 'dddddddddddddddd' })],
      memory: { f1: ['bbbbbbbbbbbbbbbb', '0', 'no-card'] },
    });

    // Assert
    should(same.next).eql({ f1: ['bbbbbbbbbbbbbbbb', '0', 'no-card', '3', 'bbbbbbbbbbbbbbbb', '-'] });
    should(other.clear).eql([]);
    should(other.raise.map(each => each.dialog.id)).eql(['dddddddddddddddd']);
  });

  it('should give a new prompt with the very same words a new episode, and keep the episode while the same prompt stands', () => {
    // Arrange
    let minted = 0;
    const mint = () => {
      minted += 1;
      return `ep${minted}`;
    };

    // Act
    const first = planDialogNotices({ dialogs: [prompt('f1', 'auto')], memory: {}, mint });
    const standing = planDialogNotices({ dialogs: [prompt('f1', 'auto')], memory: first.next, mint });
    const gone = planDialogNotices({
      dialogs: [],
      memory: { f1: ['bbbbbbbbbbbbbbbb', String(GONE_LOOKS - 1), 'no-card', '4', 'ep1'] },
      mint,
    });
    const again = planDialogNotices({ dialogs: [prompt('f1', 'auto')], memory: gone.next, mint });

    // Assert
    should(first.next.f1?.[4]).equal('ep1');
    should(standing.next.f1?.[4]).equal('ep1');
    should(minted).equal(2);
    should(again.next.f1?.[4]).equal('ep2');
  });

  it('should tell the lead of BOTH when two identical screens with different request ids replace each other between looks', async () => {
    // Arrange: the pane digest is the same (same words); only the transcript's call id differs.
    const told: string[] = [];
    const { watch, state } = stand({}, async (_dialog, episode) => {
      told.push(episode);
      return true;
    });
    const first = { ...prompt('f1', 'auto'), requestId: 'toolu_1' };
    const second = { ...prompt('f1', 'auto'), requestId: 'toolu_2' };

    // Act: the first stands until the lead hears; then an identical screen of a NEW call replaces it with no miss in between.
    state.dialogs = [first];
    for (let look = 0; look < PROMPT_STANDING_LOOKS; look += 1) await watch.look(true);
    state.dialogs = [second];
    for (let look = 0; look < PROMPT_STANDING_LOOKS; look += 1) await watch.look(true);

    // Assert
    should(told).have.length(2);
    should(told[0]).not.equal(told[1]);
  });

  it('should keep one episode while the same request stands, and when a look carries no request id at all', async () => {
    // Arrange
    const told: string[] = [];
    const { watch, state } = stand({}, async (_dialog, episode) => {
      told.push(episode);
      return true;
    });

    // Act
    state.dialogs = [{ ...prompt('f1', 'auto'), requestId: 'toolu_1' }];
    await watch.look(true);
    state.dialogs = [prompt('f1', 'auto')];
    await watch.look(true);
    state.dialogs = [{ ...prompt('f1', 'auto'), requestId: 'toolu_1' }];
    for (let look = 0; look < PROMPT_STANDING_LOOKS; look += 1) await watch.look(true);

    // Assert
    should(told).have.length(1);
  });

  it('should pass the episode to the lead port, so a durable incident id is per episode', async () => {
    // Arrange
    const seen: string[] = [];
    const { watch, state } = stand({}, async (_dialog, episode) => {
      seen.push(episode);
      return true;
    });
    state.dialogs = [prompt('f1', 'auto')];

    // Act
    for (let look = 0; look < PROMPT_STANDING_LOOKS; look += 1) await watch.look(true);

    // Assert
    should(seen).eql(['bbbbbbbbbbbbbbbb']);
  });

  it('should tell the lead ONCE when a held prompt has stood for PROMPT_STANDING_LOOKS looks, never raising a card', async () => {
    // Arrange
    const told: string[] = [];
    const { watch, state, log } = stand({}, async dialog => {
      told.push(dialog.sessionId);
      return true;
    });
    state.dialogs = [prompt('f1', 'auto')];

    // Act
    for (let look = 0; look < PROMPT_STANDING_LOOKS + 3; look += 1) await watch.look(true);

    // Assert
    should(told).eql(['f1']);
    should(log.raised).eql([]);
    should(log.events.filter(type => type === 'fleet.warden_prompt_lead_told')).have.length(1);
  });

  it('should try the lead again next look when it could not be told, and never before the prompt has stood long enough', async () => {
    // Arrange
    const answers = [false, true];
    let asked = 0;
    const { watch, state, log } = stand({}, async () => {
      asked += 1;
      return answers.shift() ?? true;
    });
    state.dialogs = [prompt('f1', 'auto')];

    // Act
    for (let look = 0; look < PROMPT_STANDING_LOOKS - 1; look += 1) await watch.look(true);
    const early = asked;
    await watch.look(true);
    await watch.look(true);
    await watch.look(true);

    // Assert
    should(early).equal(0);
    should(asked).equal(2);
    should(log.events).containEql('fleet.warden_prompt_lead_untold');
    should(log.events.filter(type => type === 'fleet.warden_prompt_lead_told')).have.length(1);
  });

  it('should leave a held prompt alone when there is no way to tell a lead, and when telling throws', async () => {
    // Arrange
    const none = stand();
    none.state.dialogs = [prompt('f1', 'auto')];
    const broken = stand({}, async () => {
      throw new Error('mailbox down');
    });
    broken.state.dialogs = [prompt('f1', 'auto')];

    // Act
    for (let look = 0; look < PROMPT_STANDING_LOOKS + 1; look += 1) {
      await none.watch.look(true);
      await broken.watch.look(true);
    }

    // Assert
    should(none.log.events).containEql('fleet.warden_prompt_lead_untold');
    should(broken.log.events).containEql('fleet.warden_prompt_lead_untold');
    should(none.log.raised).eql([]);
    should(broken.log.raised).eql([]);
  });

  it('should record the unanswered prompt once and write no notice across many looks', async () => {
    // Arrange
    const { watch, state, log } = stand();
    state.dialogs = [prompt('f1', 'auto')];

    // Act
    for (let look = 0; look < 4; look += 1) await watch.look(true);

    // Assert
    should(log.raised).eql([]);
    should(log.cleared).eql([]);
    should(log.events.filter(type => type === 'fleet.warden_prompt_unanswered')).have.length(1);
  });
});

describe('the dialog watch', () => {
  it('should raise ONE notice per ferret per dialog episode across many looks', async () => {
    // Arrange
    const { watch, state, log } = stand();
    state.dialogs = [watched('f1'), watched('f2', { id: 'ffffffffffffffff' })];

    // Act
    for (let look = 0; look < 5; look += 1) await watch.look(true);

    // Assert
    should(log.raised.map(notice => notice.sessionId)).eql(['f1', 'f2']);
    should(log.events.filter(type => type === 'fleet.warden_dialog_raised')).have.length(2);
  });

  it('should not raise again after the owner closes the notice while the same dialog stands', async () => {
    // Arrange: the notice port itself reports `unchanged` for a notice that stands or was closed
    const { watch, state, log } = stand({ f1: ['aaaaaaaaaaaaaaaa', '0'] });
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);

    // Assert
    should(log.raised).eql([]);
  });

  it('should close the notice when the dialog is gone for good, and raise a new one when it comes back', async () => {
    // Arrange
    const { watch, state, log } = stand();
    state.dialogs = [watched('f1')];
    await watch.look(true);
    state.dialogs = [];

    // Act: gone for GONE_LOOKS looks, then back
    for (let look = 0; look < GONE_LOOKS; look += 1) await watch.look(true);
    state.dialogs = [watched('f1')];
    await watch.look(true);

    // Assert
    should(log.cleared).eql([`f1|${dialogNoticeRef('aaaaaaaaaaaaaaaa')}`]);
    should(log.raised).have.length(2);
  });

  it('should try again next look when the agenda refused the notice, and record it', async () => {
    // Arrange
    const { watch, state, log, memory } = stand();
    state.dialogs = [watched('f1')];
    state.refuse = true;

    // Act
    await watch.look(true);
    const remembered = memory();
    state.refuse = false;
    await watch.look(true);

    // Assert
    should(remembered).eql({});
    should(log.events).containEql('fleet.warden_dialog_notice_failed');
    should(log.raised).have.length(1);
  });

  it('should start or end nothing when the fleet cannot be read', async () => {
    // Arrange
    const { watch, state, log } = stand({ f1: ['aaaaaaaaaaaaaaaa', '0'] });
    state.unreadable = true;

    // Act
    const plan = await watch.look(true);

    // Assert
    should(plan).equal(undefined);
    should(log.cleared).eql([]);
    should(log.events).eql(['fleet.warden_dialog_unreadable']);
  });

  it('should raise nothing and close what stands while the Warden is off', async () => {
    // Arrange
    const { watch, state, log } = stand({ f1: ['aaaaaaaaaaaaaaaa', String(GONE_LOOKS - 1)] });
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(false);

    // Assert
    should(log.raised).eql([]);
    should(log.cleared).eql([`f1|${dialogNoticeRef('aaaaaaaaaaaaaaaa')}`]);
  });
});

const fleetOf = (...sessions: readonly Partial<WardenFleetSession>[]) =>
  sessions.map(
    (session, index) =>
      ({
        config: { id: `f${index}`, mode: 'auto', ...session.config },
        state: { status: 'running', ...session.state },
        hasLiveMonitor: true,
      }) as unknown as WardenFleetSession,
  );

describe('reading the ferrets that are parked on a dialog', () => {
  const dialog = { ...words(), harness: 'claude-code' };
  const prompts: Record<string, unknown> = {
    f0: { dialog },
    f1: { permissionRequest: { id: 'bbbbbbbbbbbbbbbb', tool: 'Bash', question: 'Do you want to proceed?' } },
    f2: { dialog },
    f3: { dialog },
    f4: {},
    f5: { dialog: { nonsense: true } },
    f6: 'throws',
  };
  const ferrets = {
    prompt: async (id: string) => {
      const prompt = prompts[id];
      if (prompt === 'throws') throw new Error('unreadable');
      return prompt;
    },
  } as unknown as Pick<FerretsApi, 'prompt'>;

  it('should read a screen, a tool prompt, and skip a finished, a warden’s, a quiet, a garbled and an unreadable ferret', async () => {
    // Arrange
    const fleet = fleetOf(
      { config: { teammate: 'ada' } as WardenFleetSession['config'] },
      { config: { label: 'review' } as WardenFleetSession['config'] },
      { state: { status: 'completed' } as WardenFleetSession['state'] },
      { config: { label: 'fleet-warden' } as WardenFleetSession['config'] },
      {},
      {},
      {},
    );

    // Act
    const found = await ferretDialogs(ferrets, async () => fleet);

    // Assert
    should(found.map(each => [each.sessionId, each.name, each.dialog.kind])).eql([
      ['f0', 'ada', 'mcp-servers'],
      ['f1', 'review', 'permission'],
    ]);
  });

  it('should carry the REGISTERED family of each ferret (none for a key the family table has no row for)', async () => {
    // Arrange
    const fleet = fleetOf(
      { config: { harness: 'claude' } as WardenFleetSession['config'] },
      { config: { harness: 'codex' } as WardenFleetSession['config'] },
      {},
    );

    // Act
    const found = await ferretDialogs(ferrets, async () => fleet);

    // Assert
    should(found.map(each => each.harness)).eql(['claude', 'codex', undefined]);
  });

  it('should name a ferret whose prompt read failed apart from one that showed none', async () => {
    // Arrange
    const fleet = fleetOf({}, {});
    const [broken, quiet] = fleet.map(session => session.config.id);
    const prompts = {
      prompt: async (id: string) => {
        if (id === broken) throw new Error('state unreadable');
        return undefined;
      },
    } as unknown as Pick<FerretsApi, 'prompt'>;

    // Act
    const inventory = await ferretInventory(prompts, async () => fleet);

    // Assert
    should(inventory.dialogs).eql([]);
    should(inventory.unreadable).eql([broken]);
    should(inventory.unreadable).not.containEql(quiet);
  });

  it('should read none from a Ferrets that offers no prompt read', async () => {
    // Act
    const found = await ferretDialogs({} as Pick<FerretsApi, 'prompt'>, async () => fleetOf({}));

    // Assert
    should(found).eql([]);
  });
});

describe('the dialog notice over the Warden agenda', () => {
  it('should raise one plain notice on the ferret’s own board, leave a standing one alone, and close it with its episode', async () => {
    // Arrange
    const asks = fakeAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    const port = agendaDialogNotices(agenda);
    const notice = dialogNotice(watched('f1'));

    // Act
    const first = await port.raise(notice);
    const again = await port.raise(notice);
    const standing = (await agenda.board('f1'))?.items.map(item => item.sourceRef);
    await port.clear('f1', notice.ref);
    const after = (await agenda.board('f1'))?.items;

    // Assert
    should(first).equal('created');
    should(again).equal('unchanged');
    should(standing).eql([notice.ref]);
    should(after).eql([]);
  });
});

describe('the dialog notice names the ferret the way a person does', () => {
  it('should say the display name, and "A ferret" for one whose name is its own id', () => {
    // Act
    const named = dialogNotice({ sessionId: 'f1', name: 'derron', dialog: words() });
    const unnamed = dialogNotice({ sessionId: 'f1', name: 'f1', dialog: words() });
    const blank = dialogNotice({ sessionId: 'f1', name: '  ', dialog: words() });

    // Assert
    should(named.subject).startWith('Derron is waiting on');
    should(named.context).equal('Harness dialog (mcp-servers) seen on Derron.');
    should(unnamed.subject).startWith('A ferret is waiting on');
    should(blank.subject).startWith('A ferret is waiting on');
  });
});

describe('one raiser per wait: Conversation’s ask stands, so the Warden raises none', () => {
  it('should raise no notice for a ferret whose wait has Conversation’s ask, and remember nothing of it', () => {
    // Act
    const plan = planDialogNotices({
      dialogs: [watched('f1'), watched('f2')],
      memory: {},
      asked: new Set(['f1']),
    });

    // Assert
    should(plan.raise.map(each => each.sessionId)).eql(['f2']);
    should(Object.keys(plan.next)).eql([]);
  });

  it('should close a notice already standing for the wait, and forget it so it comes back if the ask goes', () => {
    // Act
    const plan = planDialogNotices({
      dialogs: [watched('f1')],
      memory: { f1: ['aaaaaaaaaaaaaaaa', '0'] },
      asked: new Set(['f1']),
    });

    // Assert
    should(plan.clear).eql([{ sessionId: 'f1', dialogId: 'aaaaaaaaaaaaaaaa' }]);
    should(plan.next).eql({});
    should(plan.raise).eql([]);
  });

  it('should still close the old dialog’s notice when ANOTHER dialog stands that has the ask, and raise nothing for it', () => {
    // Act
    const plan = planDialogNotices({
      dialogs: [watched('f1', { id: 'bbbbbbbbbbbbbbbb' })],
      memory: { f1: ['aaaaaaaaaaaaaaaa', '0'] },
      asked: new Set(['f1']),
    });

    // Assert
    should(plan.clear).eql([{ sessionId: 'f1', dialogId: 'aaaaaaaaaaaaaaaa' }]);
    should(plan.raise).eql([]);
  });

  it('should raise nothing and read no ask for a wait that is not asked at all (no port)', async () => {
    // Arrange
    const { watch, state, log } = stand();
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);

    // Assert
    should(log.raised.map(each => each.sessionId)).eql(['f1']);
  });

  it('should raise nothing while the ask stands, then close its own if the ask only appears on a later look', async () => {
    // Arrange: the Warden's notice goes up first (no ask yet), then Conversation's ask appears
    let open = false;
    const { watch, state, log, memory } = stand({}, undefined, async () => open);
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);
    const raisedFirst = log.raised.length;
    open = true;
    await watch.look(true);

    // Assert
    should(raisedFirst).equal(1);
    should(log.cleared).eql([`f1|${dialogNoticeRef('aaaaaaaaaaaaaaaa')}`]);
    should(memory()).eql({});

    // Act: the ask goes while the screen is still there: the wait is never silent
    open = false;
    await watch.look(true);

    // Assert
    should(log.raised.length).equal(2);
    should(memory()).eql({ f1: ['aaaaaaaaaaaaaaaa', '0'] });
  });

  it('should write nothing at all for a wait that has the ask from its first look', async () => {
    // Arrange
    const { watch, state, log, memory } = stand({}, undefined, async () => true);
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);
    await watch.look(true);

    // Assert
    should(log.raised).eql([]);
    should(log.cleared).eql([]);
    should(memory()).eql({});
  });

  it('should raise its own notice when the ask cannot be read (unknown is not "asked"), and say so', async () => {
    // Arrange
    const { watch, state, log } = stand({}, undefined, async () => {
      throw new Error('asks is not readable');
    });
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);

    // Assert
    should(log.raised.map(each => each.sessionId)).eql(['f1']);
    should(log.events).containEql('fleet.warden_dialog_ask_unreadable');
  });

  it('should keep a standing notice when the ask cannot be read', async () => {
    // Arrange
    const { watch, state, log, memory } = stand({ f1: ['aaaaaaaaaaaaaaaa', '0'] }, undefined, async () => {
      throw new Error('asks is not readable');
    });
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);

    // Assert
    should(log.cleared).eql([]);
    should(memory()).eql({ f1: ['aaaaaaaaaaaaaaaa', '0'] });
  });

  it('should read no ask for a usage-limit screen, a held prompt of an autonomous ferret, or while the Warden is off', async () => {
    // Arrange
    const read: string[] = [];
    const { watch, state } = stand({}, undefined, async each => {
      read.push(each.sessionId);
      return true;
    });
    state.dialogs = [
      watched('f1', { kind: 'usage-limit' }),
      { ...watched('f2', { kind: 'permission' }), mode: 'auto' },
      watched('f3'),
    ];

    // Act
    await watch.look(true);
    await watch.look(false);

    // Assert
    should(read).eql(['f3']);
  });
});

describe('one wait is one Inbox item (the real Asks, Conversation’s ask beside the Warden’s)', () => {
  const conversationAsk = async (asks: ReturnType<typeof wardenAsks>, ferret: string, kind: 'dialog' | 'permission') =>
    await asks.store.view('conversation').raise(
      {
        kind: 'task',
        title: `${ferret} needs an answer`,
        why: 'It waits.',
        raisedBy: 'daemon',
        urgency: 2,
        about: { kind: 'ferret', ref: ferret },
        from: ferret,
      },
      { requestId: `c-${ferret}-${kind}`, raiseKey: `conversation.prompt:p:${kind}:${'a'.repeat(40)}` },
    );
  const itemsOn = async (asks: ReturnType<typeof wardenAsks>, ferret: string) =>
    (await findAll(asks.asks, { in: `ferret:${ferret}`, state: ['open'] })).length;
  const watchOver = (asks: ReturnType<typeof wardenAsks>, dialogs: readonly WatchedDialog[], unreadable = false) => {
    const agenda = new AsksWardenAgenda(asks.asks, new NoticeEntries());
    let memory: Record<string, readonly string[]> = {};
    return new WardenDialogWatch({
      dialogs: async () => ({ dialogs, unreadable: [] }),
      memory: {
        read: async () => memory,
        write: async next => {
          memory = next;
        },
      },
      notices: agendaDialogNotices(agenda),
      asked: unreadable
        ? async () => {
            throw new Error('asks is not readable');
          }
        : conversationAsked(agenda),
      record: () => {},
    });
  };

  it('should leave exactly ONE item when Conversation’s ask is open for the wait', async () => {
    // Arrange
    const asks = wardenAsks();
    await conversationAsk(asks, 'f1', 'dialog');

    // Act
    await watchOver(asks, [watched('f1')]).look(true);

    // Assert
    should(await itemsOn(asks, 'f1')).equal(1);
  });

  it('should leave the Warden’s one item when Conversation has none, and one when the ask appears after it', async () => {
    // Arrange
    const asks = wardenAsks();
    const watch = watchOver(asks, [watched('f1')]);

    // Act
    await watch.look(true);
    const alone = await itemsOn(asks, 'f1');
    await conversationAsk(asks, 'f1', 'dialog');
    await watch.look(true);

    // Assert
    should(alone).equal(1);
    should(await itemsOn(asks, 'f1')).equal(1);
    const [left] = await findAll(asks.asks, { in: 'ferret:f1', state: ['open'] });
    should(left?.raiser).equal('conversation');
  });

  it('should leave the Warden’s one item when the ask cannot be read', async () => {
    // Arrange
    const asks = wardenAsks();
    await conversationAsk(asks, 'f1', 'dialog');

    // Act
    await watchOver(asks, [watched('f1')], true).look(true);

    // Assert: both stand: a wait is never silent
    should(await itemsOn(asks, 'f1')).equal(2);
  });

  it('should count only Conversation’s ask for the SAME kind of card on the SAME ferret', async () => {
    // Arrange
    const asks = wardenAsks();
    const agenda = new AsksWardenAgenda(asks.asks, new NoticeEntries());
    await conversationAsk(asks, 'f1', 'permission');
    await conversationAsk(asks, 'f2', 'dialog');
    const asked = conversationAsked(agenda);

    // Assert
    should(await asked(watched('f1', { kind: 'permission' }))).equal(true);
    should(await asked(watched('f1'))).equal(false);
    should(await asked(watched('f2'))).equal(true);
    should(await asked(watched('f3'))).equal(false);
  });

  it('should not take the Warden’s own notice for Conversation’s ask', async () => {
    // Arrange
    const asks = wardenAsks();
    const agenda = new AsksWardenAgenda(asks.asks, new NoticeEntries());
    await agendaDialogNotices(agenda).raise(dialogNotice(watched('f1')));

    // Act / Assert
    should(await conversationAsked(agenda)(watched('f1'))).equal(false);
  });
});
