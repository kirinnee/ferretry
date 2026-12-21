import { describe, it } from 'bun:test';
import should from 'should';
import { harnessPromptStamp } from '@ferretry/core-asks/contract/v2';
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
  UNREADABLE_LOOKS,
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
    clearFails: false,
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
        if (state.clearFails) throw new Error('asks refused the close');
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

describe('one raiser per wait: planning with Conversation’s ask', () => {
  const A = 'aaaaaaaaaaaaaaaa';
  const B = 'bbbbbbbbbbbbbbbb';

  it('should raise no notice for a dialog whose ask is open, close its ref, and remember it as deferred', () => {
    // Act
    const plan = planDialogNotices({
      dialogs: [watched('f1'), watched('f2')],
      memory: {},
      asks: new Map([['f1', true]]),
    });

    // Assert
    should(plan.raise.map(each => each.sessionId)).eql(['f2']);
    should(plan.resolve).eql([{ sessionId: 'f1', dialogId: A }]);
    should(plan.next).eql({ f1: [A, '0', 'asked'] });
  });

  it('should close a notice already standing by its ref, and keep the dialog deferred (never forget it before the close lands)', () => {
    // Act
    const plan = planDialogNotices({
      dialogs: [watched('f1')],
      memory: { f1: [A, '0'] },
      asks: new Map([['f1', true]]),
    });

    // Assert
    should(plan.resolve).eql([{ sessionId: 'f1', dialogId: A }]);
    should(plan.clear).eql([]);
    should(plan.next).eql({ f1: [A, '0', 'asked'] });
  });

  it('should close the OLD dialog’s notice and defer the new one whose ask is open', () => {
    // Act
    const plan = planDialogNotices({
      dialogs: [watched('f1', { id: B })],
      memory: { f1: [A, '0'] },
      asks: new Map([['f1', true]]),
    });

    // Assert
    should(plan.clear).eql([{ sessionId: 'f1', dialogId: A }]);
    should(plan.resolve).eql([{ sessionId: 'f1', dialogId: B }]);
    should(plan.raise).eql([]);
  });

  it('should raise for a new dialog when the ask is for ANOTHER dialog (a definite no for this one)', () => {
    // Act
    const plan = planDialogNotices({
      dialogs: [watched('f1', { id: B })],
      memory: { f1: [A, '0', 'asked'] },
      asks: new Map([['f1', false]]),
    });

    // Assert
    should(plan.raise.map(each => each.dialog.id)).eql([B]);
    should(plan.clear).eql([]);
  });

  it('should raise again when a deferred dialog’s ask is definitely gone while the screen stands', () => {
    // Act
    const plan = planDialogNotices({
      dialogs: [watched('f1')],
      memory: { f1: [A, '0', 'asked'] },
      asks: new Map([['f1', false]]),
    });

    // Assert
    should(plan.raise.map(each => each.sessionId)).eql(['f1']);
    should(plan.next).eql({});
  });

  it('should change nothing on an unknown ask read: a deferral stays, a notice stays', () => {
    // Act
    const deferred = planDialogNotices({ dialogs: [watched('f1')], memory: { f1: [A, '0', 'asked'] } });
    const told = planDialogNotices({ dialogs: [watched('f1')], memory: { f1: [A, '0'] } });
    const definite = planDialogNotices({
      dialogs: [watched('f1')],
      memory: { f1: [A, '0'] },
      asks: new Map([['f1', false]]),
    });

    // Assert
    should(deferred.raise).eql([]);
    should(deferred.resolve).eql([]);
    should(deferred.next).eql({ f1: [A, '0', 'asked', '1'] });
    should(told.clear).eql([]);
    should(told.next).eql({ f1: [A, '0'] });
    should(definite.next).eql({ f1: [A, '0'] });
  });

  it('should raise when a deferral’s ask stays unreadable for a second look in a row, and let a definite read start the count again', () => {
    // Act
    const second = planDialogNotices({ dialogs: [watched('f1')], memory: { f1: [A, '0', 'asked', '1'] } });
    const seen = planDialogNotices({
      dialogs: [watched('f1')],
      memory: { f1: [A, '0', 'asked', '1'] },
      asks: new Map([['f1', true]]),
    });

    // Assert
    should(UNREADABLE_LOOKS).equal(2);
    should(second.raise.map(each => each.sessionId)).eql(['f1']);
    should(second.next).eql({});
    should(seen.next).eql({ f1: [A, '0', 'asked'] });
  });

  it('should raise on a first read that is unknown with nothing raised (a wait is never silent)', () => {
    // Act
    const plan = planDialogNotices({ dialogs: [watched('f1')], memory: {} });

    // Assert
    should(plan.raise.map(each => each.sessionId)).eql(['f1']);
  });

  it('should let a deferred dialog go after GONE_LOOKS looks without closing anything (none was raised)', () => {
    // Act
    const first = planDialogNotices({ dialogs: [], memory: { f1: [A, '0', 'asked'] } });
    const last = planDialogNotices({ dialogs: [], memory: { f1: [A, String(GONE_LOOKS - 1), 'asked'] } });

    // Assert
    should(first.next).eql({ f1: [A, '1', 'asked'] });
    should(last.next).eql({});
    should(last.clear).eql([]);
  });
});

describe('one raiser per wait: the watch', () => {
  const ref = dialogNoticeRef('aaaaaaaaaaaaaaaa');

  it('should raise a notice when it has no way to read asks', async () => {
    // Arrange
    const { watch, state, log } = stand();
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);

    // Assert
    should(log.raised.map(each => each.sessionId)).eql(['f1']);
  });

  it('should raise while no ask stands, then close its notice and defer when the ask appears, then raise again when it goes', async () => {
    // Arrange
    let read: 'none' | 'open' = 'none';
    const { watch, state, log, memory } = stand({}, undefined, async () => read === 'open');
    state.dialogs = [watched('f1')];

    // Act / Assert
    await watch.look(true);
    should(log.raised.length).equal(1);
    read = 'open';
    await watch.look(true);
    should(log.cleared).eql([`f1|${ref}`]);
    should(memory()).eql({ f1: ['aaaaaaaaaaaaaaaa', '0', 'asked'] });
    read = 'none';
    await watch.look(true);
    should(log.raised.length).equal(2);
    should(memory()).eql({ f1: ['aaaaaaaaaaaaaaaa', '0'] });
  });

  it('should raise nothing for a wait that has the ask from its first look, and still close its ref every look', async () => {
    // Arrange
    const { watch, state, log, memory } = stand({}, undefined, async () => true);
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);
    await watch.look(true);

    // Assert: nothing raised; the ref is resolved on each look whatever the memory says (a notice a restart left behind)
    should(log.raised).eql([]);
    should(log.cleared).eql([`f1|${ref}`, `f1|${ref}`]);
    should(log.events).not.containEql('fleet.warden_dialog_cleared');
    should(memory()).eql({ f1: ['aaaaaaaaaaaaaaaa', '0', 'asked'] });
  });

  it('should raise its own notice when the first ask read fails, and say so; a later failed read changes nothing', async () => {
    // Arrange
    let mode: 'fail' | 'open' = 'fail';
    const { watch, state, log, memory } = stand({}, undefined, async () => {
      if (mode === 'fail') throw new Error('asks is not readable');
      return true;
    });
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);
    mode = 'open';
    await watch.look(true);
    mode = 'fail';
    await watch.look(true);

    // Assert: raised once (unknown first), closed when the ask was seen, and the failed read after it neither raised nor cleared again
    should(log.raised.length).equal(1);
    should(log.cleared.length).equal(1);
    should(log.events.filter(type => type === 'fleet.warden_dialog_ask_unreadable').length).equal(2);
    should(memory()).eql({ f1: ['aaaaaaaaaaaaaaaa', '0', 'asked', '1'] });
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

  it('should keep the episode and retry when the close fails, and raise nothing new for that ferret meanwhile', async () => {
    // Arrange: a notice for dialog A stands; B is on the screen now and has Conversation’s ask? no: B has none, but A’s close fails
    const { watch, state, log, memory } = stand({ f1: ['aaaaaaaaaaaaaaaa', '0'] }, undefined, async () => false);
    state.dialogs = [watched('f1', { id: 'bbbbbbbbbbbbbbbb' })];
    state.clearFails = true;

    // Act
    await watch.look(true);

    // Assert: the old notice is still remembered, the new dialog waits for the close
    should(log.raised).eql([]);
    should(memory()).eql({ f1: ['aaaaaaaaaaaaaaaa', '0'] });
    should(log.events).containEql('fleet.warden_dialog_clear_failed');

    // Act: the close works on the next look
    state.clearFails = false;
    await watch.look(true);

    // Assert
    should(log.cleared).eql([`f1|${ref}`]);
    should(log.raised.map(each => each.dialogId)).eql(['bbbbbbbbbbbbbbbb']);
    should(memory()).eql({ f1: ['bbbbbbbbbbbbbbbb', '0'] });
  });

  it('should keep a notice in memory when closing it for the ask fails, and close it on the next look', async () => {
    // Arrange
    const { watch, state, log, memory } = stand({ f1: ['aaaaaaaaaaaaaaaa', '0'] }, undefined, async () => true);
    state.dialogs = [watched('f1')];
    state.clearFails = true;

    // Act
    await watch.look(true);
    const kept = memory();
    state.clearFails = false;
    await watch.look(true);

    // Assert
    should(kept).eql({ f1: ['aaaaaaaaaaaaaaaa', '0'] });
    should(log.cleared).eql([`f1|${ref}`]);
    should(memory()).eql({ f1: ['aaaaaaaaaaaaaaaa', '0', 'asked'] });
  });

  it('should forget a deferral whose close failed when nothing was remembered before (the next look closes it again)', async () => {
    // Arrange
    const { watch, state, memory } = stand({}, undefined, async () => true);
    state.dialogs = [watched('f1')];
    state.clearFails = true;

    // Act
    await watch.look(true);

    // Assert
    should(memory()).eql({});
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
  const A = 'aaaaaaaaaaaaaaaa';
  const B = 'bbbbbbbbbbbbbbbb';
  type Rig = ReturnType<typeof wardenAsks>;
  /** Conversation’s ask for the wait on prompt `promptId`, under the key it writes (the stamp of the prompt, then the occurrence’s hash). */
  const conversationAsk = async (rig: Rig, ferret: string, kind: 'dialog' | 'permission', promptId: string) =>
    await rig.store.view('conversation').raise(
      {
        kind: 'task',
        title: `${ferret} needs an answer`,
        why: 'It waits.',
        raisedBy: 'daemon',
        urgency: 2,
        about: { kind: 'ferret', ref: ferret },
        from: ferret,
      },
      {
        requestId: `c-${ferret}-${promptId}`,
        raiseKey: `conversation.prompt:p:${kind}:${harnessPromptStamp(promptId)}:${'a'.repeat(40)}`,
      },
    );
  const itemsOn = async (rig: Rig, ferret: string) =>
    (await findAll(rig.asks, { in: `ferret:${ferret}`, state: ['open'] })).length;
  /** The watch over the real agenda; `state.fail` makes every ask read fail, and `dialogs` is what the fleet shows. */
  const watchOver = (rig: Rig) => {
    const agenda = new AsksWardenAgenda(rig.asks, new NoticeEntries());
    const state = { dialogs: [] as readonly WatchedDialog[], fail: false };
    const read = conversationAsked(agenda);
    let memory: Record<string, readonly string[]> = {};
    const watch = new WardenDialogWatch({
      dialogs: async () => ({ dialogs: state.dialogs, unreadable: [] }),
      memory: {
        read: async () => memory,
        write: async next => {
          memory = next;
        },
      },
      notices: agendaDialogNotices(agenda),
      asked: async each => {
        if (state.fail) throw new Error('asks is not readable');
        return await read(each);
      },
      record: () => {},
    });
    return { watch, state };
  };

  it('should leave exactly ONE item when Conversation’s ask for THIS dialog is open', async () => {
    // Arrange
    const rig = wardenAsks();
    await conversationAsk(rig, 'f1', 'dialog', A);
    const { watch, state } = watchOver(rig);
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);
    await watch.look(true);

    // Assert
    should(await itemsOn(rig, 'f1')).equal(1);
  });

  it('should leave the Warden’s one item when Conversation has none, and close it when the ask appears', async () => {
    // Arrange
    const rig = wardenAsks();
    const { watch, state } = watchOver(rig);
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);
    const alone = await itemsOn(rig, 'f1');
    await conversationAsk(rig, 'f1', 'dialog', A);
    await watch.look(true);

    // Assert
    should(alone).equal(1);
    const left = await findAll(rig.asks, { in: 'ferret:f1', state: ['open'] });
    should(left.map(each => each.raiser)).eql(['conversation']);
  });

  it('should give dialog B the Warden’s item while the ask is for dialog A, and never zero when A’s ask closes', async () => {
    // Arrange: Conversation’s ask is for A; the screen is now B
    const rig = wardenAsks();
    const askA = await conversationAsk(rig, 'f1', 'dialog', A);
    const { watch, state } = watchOver(rig);
    state.dialogs = [watched('f1', { id: B })];

    // Act
    await watch.look(true);
    const both = await findAll(rig.asks, { in: 'ferret:f1', state: ['open'] });
    await rig.store.view('conversation').close(askA, { reason: 'withdrawn' }, { requestId: 'c-close-a' });
    await watch.look(true);

    // Assert
    should(both.map(each => each.raiser).sort()).eql(['conversation', 'warden']);
    const after = await findAll(rig.asks, { in: 'ferret:f1', state: ['open'] });
    should(after.map(each => each.raiser)).eql(['warden']);
  });

  it('should leave the count at one while ask reads alternate between working and failing', async () => {
    // Arrange: Conversation’s ask for this dialog is open
    const rig = wardenAsks();
    await conversationAsk(rig, 'f1', 'dialog', A);
    const { watch, state } = watchOver(rig);
    state.dialogs = [watched('f1')];

    // Act / Assert
    for (const fail of [false, true, false, true, false, true, false]) {
      state.fail = fail;
      await watch.look(true);
      should(await itemsOn(rig, 'f1')).equal(1);
    }
  });

  it('should raise the Warden’s item by the second look when the ask is gone and every read keeps failing', async () => {
    // Arrange: deferring to an ask that then closes, while Asks cannot be read
    const rig = wardenAsks();
    const ask = await conversationAsk(rig, 'f1', 'dialog', A);
    const { watch, state } = watchOver(rig);
    state.dialogs = [watched('f1')];
    await watch.look(true);
    await rig.store.view('conversation').close(ask, { reason: 'withdrawn' }, { requestId: 'c-close' });
    state.fail = true;

    // Act
    await watch.look(true);
    const afterFirst = await itemsOn(rig, 'f1');
    await watch.look(true);

    // Assert: one failed look changes nothing; the second raises the Warden’s own
    should(afterFirst).equal(0);
    should(await itemsOn(rig, 'f1')).equal(1);
    should((await findAll(rig.asks, { in: 'ferret:f1', state: ['open'] })).map(each => each.raiser)).eql(['warden']);
  });

  it('should raise the Warden’s item when the very first ask read fails, so a wait is never silent', async () => {
    // Arrange
    const rig = wardenAsks();
    await conversationAsk(rig, 'f1', 'dialog', A);
    const { watch, state } = watchOver(rig);
    state.dialogs = [watched('f1')];
    state.fail = true;

    // Act
    await watch.look(true);

    // Assert: both stand until a read works
    should(await itemsOn(rig, 'f1')).equal(2);
    state.fail = false;
    await watch.look(true);
    should(await itemsOn(rig, 'f1')).equal(1);
  });

  it('should close a notice a restart left behind (no memory) as soon as the ask is seen', async () => {
    // Arrange: the notice was raised, then the state write was lost
    const rig = wardenAsks();
    const first = watchOver(rig);
    first.state.dialogs = [watched('f1')];
    await first.watch.look(true);
    await conversationAsk(rig, 'f1', 'dialog', A);
    const second = watchOver(rig);
    second.state.dialogs = [watched('f1')];

    // Act
    await second.watch.look(true);

    // Assert
    should((await findAll(rig.asks, { in: 'ferret:f1', state: ['open'] })).map(each => each.raiser)).eql([
      'conversation',
    ]);
  });
});

describe('reading Conversation’s ask over the real Asks', () => {
  const A = 'aaaaaaaaaaaaaaaa';
  const key = (kind: string, promptId: string) =>
    `conversation.prompt:p:${kind}:${harnessPromptStamp(promptId)}:${'c'.repeat(40)}`;
  const raiseAs = async (
    rig: ReturnType<typeof wardenAsks>,
    ferret: string,
    raiseKey: string,
    caller = 'conversation',
  ) =>
    await rig.store.view(caller).raise(
      {
        kind: 'task',
        title: 'It needs an answer',
        why: 'It waits.',
        raisedBy: 'daemon',
        urgency: 2,
        about: { kind: 'ferret', ref: ferret },
        from: ferret,
      },
      { requestId: `r-${caller}-${raiseKey}`, raiseKey },
    );

  it('should be true only for an ask of the same kind of card, on the same ferret, for the same prompt', async () => {
    // Arrange
    const rig = wardenAsks();
    const agenda = new AsksWardenAgenda(rig.asks, new NoticeEntries());
    await raiseAs(rig, 'f1', key('permission', A));
    await raiseAs(rig, 'f2', key('dialog', A));
    const asked = conversationAsked(agenda);

    // Assert
    should(await asked(watched('f1', { kind: 'permission' }))).equal(true);
    should(await asked(watched('f1', { kind: 'permission', id: 'bbbbbbbbbbbbbbbb' }))).equal(false);
    should(await asked(watched('f1'))).equal(false);
    should(await asked(watched('f2'))).equal(true);
    should(await asked(watched('f3'))).equal(false);
  });

  it('should not take another raiser’s ask, or the Warden’s own notice, for Conversation’s', async () => {
    // Arrange
    const rig = wardenAsks();
    const agenda = new AsksWardenAgenda(rig.asks, new NoticeEntries());
    await raiseAs(rig, 'f2', key('dialog', A), 'someone-else');
    await agendaDialogNotices(agenda).raise(dialogNotice(watched('f3')));
    const asked = conversationAsked(agenda);

    // Assert
    should(await asked(watched('f2'))).equal(false);
    should(await asked(watched('f3'))).equal(false);
  });

  it('should be false for an ask with this prompt’s stamp that is no longer open', async () => {
    // Arrange
    const rig = wardenAsks();
    const agenda = new AsksWardenAgenda(rig.asks, new NoticeEntries());
    const ask = await raiseAs(rig, 'f1', key('dialog', A));
    const asked = conversationAsked(agenda);
    const before = await asked(watched('f1'));

    // Act
    await rig.store.view('conversation').close(ask, { reason: 'withdrawn' }, { requestId: 'c-close' });

    // Assert
    should(before).equal(true);
    should(await asked(watched('f1'))).equal(false);
  });

  it('should THROW, never say false, when an open ask cannot be read back', async () => {
    // Arrange
    const rig = wardenAsks();
    await raiseAs(rig, 'f1', key('dialog', A));
    const blind = new Proxy(rig.asks, {
      get: (target, property) =>
        property === 'show'
          ? async () => undefined
          : (Reflect.get(target, property) as unknown) instanceof Function
            ? (Reflect.get(target, property) as (...args: unknown[]) => unknown).bind(target)
            : Reflect.get(target, property),
    });
    const asked = conversationAsked(new AsksWardenAgenda(blind, new NoticeEntries()));

    // Act / Assert
    await should(asked(watched('f1'))).be.rejectedWith('an open ask could not be read back');
  });

  it('should close a notice by its ref, none standing is fine, and THROW when Asks refuses the close', async () => {
    // Arrange
    const rig = wardenAsks();
    const agenda = new AsksWardenAgenda(rig.asks, new NoticeEntries());
    const port = agendaDialogNotices(agenda);
    const notice = dialogNotice(watched('f1'));
    await port.raise(notice);

    // Act
    await port.clear('f1', notice.ref);
    await port.clear('f1', notice.ref);

    // Assert
    should(await itemsOpen(rig)).equal(0);

    // Arrange: a close that is refused
    await port.raise(notice);
    const refusing = new Proxy(rig.asks, {
      get: (target, property) =>
        property === 'close'
          ? async () => {
              throw new Error('asks refused the close');
            }
          : (Reflect.get(target, property) as unknown) instanceof Function
            ? (Reflect.get(target, property) as (...args: unknown[]) => unknown).bind(target)
            : Reflect.get(target, property),
    });

    // Assert
    await should(
      agendaDialogNotices(new AsksWardenAgenda(refusing, new NoticeEntries())).clear('f1', notice.ref),
    ).be.rejectedWith('asks refused the close');
    should(await itemsOpen(rig)).equal(1);
  });

  const itemsOpen = async (rig: ReturnType<typeof wardenAsks>) =>
    (await findAll(rig.asks, { in: 'ferret:f1', state: ['open'] })).length;
});
