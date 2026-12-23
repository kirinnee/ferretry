import { NETWORKS, offlineGate } from '../support/offline.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { teachSentence } from '../../daemon/lib/dialog-teach.ts';
import { fakeAsks, wardenAsks } from '../support/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { agendaDialogNotices, dialogWait, ferretDialogs, ferretInventory } from '../../daemon/dialogs.ts';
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
  type OpenNotice,
  type WaitRead,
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

/** The names a test gives what a look read of a wait, and the read each stands for. */
type WaitName = 'asked' | 'open' | 'dismissed' | 'none';
const toRead = (name: WaitName): WaitRead =>
  name === 'asked' ? { asked: true, notice: 'none' } : { asked: false, notice: name };
const nameOf = (read: WaitRead): WaitName => (read.asked ? 'asked' : read.notice);

/** The watch over fakes: what the fleet shows now, what the memory holds, and every notice raised or closed. */
function stand(
  initial: Record<string, readonly string[]> = {},
  lead?: (watched: WatchedDialog, episode: string) => Promise<boolean>,
  wait?: (watched: WatchedDialog) => Promise<WaitName>,
  openNotices?: () => Promise<readonly OpenNotice[]>,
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
  const ports: ConstructorParameters<typeof WardenDialogWatch>[0] = {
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
    ...(wait === undefined ? {} : { wait: async (each: WatchedDialog) => toRead(await wait(each)) }),
    ...(openNotices === undefined ? {} : { openNotices }),
    record: type => {
      log.events.push(type);
    },
  };
  const watch = new WardenDialogWatch(ports);
  return {
    ports,
    watch,
    state,
    log,
    memory: () => memory,
    setMemory: (next: Record<string, readonly string[]>) => {
      memory = next;
    },
  };
}

describe('the dialog notice', () => {
  it('should say only fixed words: the ferret, the kind, the harness, and to open its terminal', () => {
    // Act
    const notice = dialogNotice(watched('f1'));

    // Assert
    should(notice.sessionId).equal('f1');
    should(notice.ref).equal(dialogNoticeRef('aaaaaaaaaaaaaaaa'));
    should(notice.subject).equal('F1-Name is waiting for your choice');
    should(notice.why).equal('F1-Name is stopped on a screen. Open its terminal, read it and choose.');
    should(notice.context).equal(
      [
        'Screen: `mcp-servers`',
        'Program: Claude Code',
        'Ferretry never chooses for you.',
        'This notice closes itself when the screen is gone.',
      ].join('\n'),
    );
    should(notice.howToResolve).containEql('terminal');
    checkNoticeWords({
      title: notice.subject,
      why: notice.why,
      context: notice.context,
      howToResolve: notice.howToResolve,
    });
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
    should(notice.subject).equal('Ada is waiting for permission');
    should(notice.context).startWith('Screen: `permission`');
  });

  it('should name Codex, and read a dialog with no harness', () => {
    // Act
    const notice = dialogNotice(watched('f2', { harness: 'codex' }));
    const unnamed = dialogNotice(watched('f3', { harness: undefined }));

    // Assert
    should(notice.context).containEql('Program: Codex');
    should(unnamed.context).containEql('Program: its program');
  });

  it('should not let a kind that is not a plain slug into the notice', () => {
    // Act
    const notice = dialogNotice(watched('f4', { kind: 'Bearer abc123 \n rm -rf /' }));

    // Assert
    should(JSON.stringify(notice)).not.containEql('abc123');
    should(notice.context).startWith('Screen: `other`');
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
    const plan = planDialogNotices({
      dialogs: [watched('f1')],
      memory: { f1: ['aaaaaaaaaaaaaaaa', '1'] },
      waits: new Map([['f1', toRead('open')]]),
    });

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

  it('should name a ferret whose state Ferrets could not read ({ unreadable: true }) apart from one that showed none', async () => {
    // Arrange
    const fleet = fleetOf({}, {});
    const [flagged, quiet] = fleet.map(session => session.config.id);
    const prompts = {
      prompt: async (id: string) => (id === flagged ? { unreadable: true } : {}),
    } as unknown as Pick<FerretsApi, 'prompt'>;

    // Act
    const inventory = await ferretInventory(prompts, async () => fleet);

    // Assert
    should(inventory.dialogs).eql([]);
    should(inventory.unreadable).eql([flagged]);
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
    should(named.subject).equal('Derron is waiting for your choice');
    should(named.context).startWith('Screen: `mcp-servers`');
    should(unnamed.subject).equal('A ferret is waiting for your choice');
    should(blank.subject).equal('A ferret is waiting for your choice');
  });
});

describe('one raiser per wait: planning from what was read', () => {
  const A = 'aaaaaaaaaaaaaaaa';
  const B = 'bbbbbbbbbbbbbbbb';
  const read = (value: WaitName) => new Map<string, WaitRead>([['f1', toRead(value)]]);
  const openOf = (...ids: string[]) => ids.map(dialogId => ({ sessionId: 'f1', dialogId }));
  const plan = (
    memory: Record<string, readonly string[]>,
    waits?: ReadonlyMap<string, WaitRead>,
    id = A,
    open?: readonly OpenNotice[],
  ) =>
    planDialogNotices({
      dialogs: [watched('f1', { id })],
      memory,
      ...(waits === undefined ? {} : { waits }),
      ...(open === undefined ? {} : { open }),
    });

  it('should raise no notice for a dialog whose ask is open, and close the Warden’s ref by ref whatever the memory says', () => {
    // Act
    const fresh = plan({}, read('asked'));
    const told = plan({ f1: [A, '0'] }, read('asked'));

    // Assert
    for (const each of [fresh, told]) {
      should(each.raise).eql([]);
      should(each.resolve).eql([{ sessionId: 'f1', dialogId: A }]);
      should(each.clear).eql([]);
      should(each.next).eql({ f1: [A, '0'] });
    }
  });

  it('should close the OLD dialog’s notice and the new dialog’s ref when the ask is for the new one', () => {
    // Act
    const next = plan({ f1: [A, '0'] }, read('asked'), B);

    // Assert
    should(next.clear).eql([{ sessionId: 'f1', dialogId: A }]);
    should(next.resolve).eql([{ sessionId: 'f1', dialogId: B }]);
    should(next.raise).eql([]);
  });

  it('should raise on the first look that reads no ask even when the memory says it was told (a close that was lost)', () => {
    // Act
    const stale = plan({ f1: [A, '0'] }, read('none'));
    const fresh = plan({}, read('none'));

    // Assert
    should(stale.raise.map(each => each.sessionId)).eql(['f1']);
    should(fresh.raise.map(each => each.sessionId)).eql(['f1']);
  });

  it('should leave an open notice alone, and one the owner closed in this episode, but raise one for a new episode', () => {
    // Act
    const open = plan({ f1: [A, '0'] }, read('open'));
    const dismissed = plan({ f1: [A, '0'] }, read('dismissed'));
    const comesBack = plan({}, read('dismissed'));

    // Assert
    should(open.raise).eql([]);
    should(open.next).eql({ f1: [A, '0'] });
    should(dismissed.raise).eql([]);
    should(dismissed.next).eql({ f1: [A, '0', '0', 'dismissed'] });
    should(comesBack.raise.map(each => each.sessionId)).eql(['f1']);
  });

  it('should remember an owner’s dismissal for the episode: no read raises it again, and it survives looks that read nothing', () => {
    // Act
    const marked = plan({ f1: [A, '0'] }, read('dismissed'));
    const unknown = plan({ f1: [A, '0', '0', 'dismissed'] });
    const none = plan({ f1: [A, '0', '0', 'dismissed'] }, read('none'));
    const asked = plan({ f1: [A, '0', '0', 'dismissed'] }, read('asked'));
    const flicker = planDialogNotices({ dialogs: [], memory: { f1: [A, '0', '0', 'dismissed'] } });

    // Assert
    for (const each of [marked, unknown, none, asked]) {
      should(each.raise).eql([]);
      should(each.next).eql({ f1: [A, '0', '0', 'dismissed'] });
    }
    should(asked.resolve).eql([{ sessionId: 'f1', dialogId: A }]);
    should(flicker.next).eql({ f1: [A, '1', '0', 'dismissed'] });
  });

  it('should close every open notice of a ferret for a dialog that is not the one on screen, from what Asks says, not the memory', () => {
    // Act
    const stale = plan({}, read('none'), A, openOf('old-1', A, 'old-2'));
    const same = planDialogNotices({
      dialogs: [watched('f1', { id: B })],
      memory: { f1: [A, '0'] },
      waits: read('none'),
      open: openOf(A),
    });
    const unread = plan({}, undefined, A, openOf('old-1'));

    // Assert
    should(stale.clear).eql([
      { sessionId: 'f1', dialogId: 'old-1' },
      { sessionId: 'f1', dialogId: 'old-2' },
    ]);
    should(same.clear).eql([{ sessionId: 'f1', dialogId: A }]);
    should(unread.clear).eql([]);
  });

  it('should sweep an open notice whose dialog is not on screen even when no dialog stands anywhere, but not an unreadable ferret’s or one the memory still holds', () => {
    // Act
    const orphan = planDialogNotices({ dialogs: [], memory: {}, open: openOf(A) });
    const unreadable = planDialogNotices({ dialogs: [], memory: {}, open: openOf(A), unreadable: ['f1'] });
    const held = planDialogNotices({ dialogs: [], memory: { f1: [A, '0'] }, open: openOf(A) });
    const unread = plan({}, undefined, B, openOf(A));
    const heldPrompt = planDialogNotices({
      dialogs: [{ ...watched('f1', { kind: 'permission' }), mode: 'auto' }],
      memory: {},
      open: openOf(B),
    });

    // Assert
    should(orphan.clear).eql([{ sessionId: 'f1', dialogId: A }]);
    should(unreadable.clear).eql([]);
    should(held.clear).eql([]);
    should(unread.clear).eql([]);
    should(heldPrompt.clear).eql([{ sessionId: 'f1', dialogId: B }]);
  });

  it('should remember a dismissal even when the ask is open: the two facts are read apart', () => {
    // Act
    const both = planDialogNotices({
      dialogs: [watched('f1')],
      memory: { f1: [A, '0'] },
      waits: new Map([['f1', { asked: true, notice: 'dismissed' as const }]]),
    });
    const later = plan({ f1: [A, '0', '0', 'dismissed'] });

    // Assert
    should(both.raise).eql([]);
    should(both.resolve).eql([{ sessionId: 'f1', dialogId: A }]);
    should(both.next).eql({ f1: [A, '0', '0', 'dismissed'] });
    should(later.raise).eql([]);
  });

  it('should keep a dismissal, and an open notice, through looks whose ask could not be read, and count only when neither stands', () => {
    // Act
    const unread = (notice: 'open' | 'dismissed' | 'none') =>
      new Map<string, WaitRead>([['f1', { asked: undefined, notice }]]);
    const dismissed = plan({ f1: [A, '0'] }, unread('dismissed'));
    const open = plan({ f1: [A, '0'] }, unread('open'));
    const none = plan({ f1: [A, '0'] }, unread('none'));
    const noneTwice = plan({ f1: [A, '0', '1'] }, unread('none'));

    // Assert
    should(dismissed.raise).eql([]);
    should(dismissed.next).eql({ f1: [A, '0', '0', 'dismissed'] });
    should(open.raise).eql([]);
    should(open.next).eql({ f1: [A, '0'] });
    should(none.raise).eql([]);
    should(none.next).eql({ f1: [A, '0', '1'] });
    should(noneTwice.raise.map(each => each.sessionId)).eql(['f1']);
  });

  it('should count a look that read nothing, raise on the second in a row, and start again after a read', () => {
    // Act
    const first = plan({ f1: [A, '0'] });
    const second = plan({ f1: [A, '0', '1'] });
    const seen = plan({ f1: [A, '0', '1'] }, read('asked'));
    const nothingYet = plan({});

    // Assert
    should(UNREADABLE_LOOKS).equal(2);
    should(first.raise).eql([]);
    should(first.clear).eql([]);
    should(first.next).eql({ f1: [A, '0', '1'] });
    should(second.raise.map(each => each.sessionId)).eql(['f1']);
    should(second.next).eql({});
    should(seen.next).eql({ f1: [A, '0'] });
    should(nothingYet.raise.map(each => each.sessionId)).eql(['f1']);
  });

  it('should let an episode go after GONE_LOOKS looks without closing anything when it has no notice to close', () => {
    // Act
    const first = planDialogNotices({ dialogs: [], memory: { f1: [A, '0'] } });
    const last = planDialogNotices({ dialogs: [], memory: { f1: [A, String(GONE_LOOKS - 1)] } });

    // Assert
    should(first.next).eql({ f1: [A, '1'] });
    should(last.next).eql({});
    should(last.clear).eql([{ sessionId: 'f1', dialogId: A }]);
  });
});

describe('one raiser per wait: the watch', () => {
  const A = 'aaaaaaaaaaaaaaaa';
  const ref = dialogNoticeRef(A);

  it('should take the memory for the truth when it has no way to read asks (the notice stands as remembered)', async () => {
    // Arrange
    const { watch, state, log } = stand();
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);
    await watch.look(true);

    // Assert
    should(log.raised.length).equal(1);
  });

  it('should raise, close its notice when the ask appears, and raise again on the first look after the ask went', async () => {
    // Arrange
    let truth: WaitName = 'none';
    const { watch, state, log, memory } = stand({}, undefined, async () => truth);
    state.dialogs = [watched('f1')];

    // Act / Assert
    await watch.look(true);
    should(log.raised.length).equal(1);
    truth = 'asked';
    await watch.look(true);
    should(log.cleared).eql([`f1|${ref}`]);
    truth = 'none';
    await watch.look(true);
    should(log.raised.length).equal(2);
    should(memory()).eql({ f1: [A, '0'] });
  });

  it('should heal from a lost memory write: the ask closed again, the first healthy look puts the notice back', async () => {
    // Arrange: told, then the ask took over and the write of that look was lost (memory still says "told")
    let truth: WaitName = 'asked';
    const { watch, state, log, setMemory } = stand({ f1: [A, '0'] }, undefined, async () => truth);
    state.dialogs = [watched('f1')];
    await watch.look(true);
    setMemory({ f1: [A, '0'] });
    truth = 'none';

    // Act
    await watch.look(true);

    // Assert
    should(log.cleared).eql([`f1|${ref}`]);
    should(log.raised.map(each => each.dialogId)).eql([A]);
  });

  it('should close the ref every look while the ask stands, and say nothing of a close that closed nothing', async () => {
    // Arrange
    const { watch, state, log } = stand({}, undefined, async () => 'asked');
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);
    await watch.look(true);

    // Assert
    should(log.raised).eql([]);
    should(log.cleared).eql([`f1|${ref}`, `f1|${ref}`]);
    should(log.events).not.containEql('fleet.warden_dialog_cleared');
  });

  it('should raise nothing again for a notice the owner closed in this episode', async () => {
    // Arrange
    const { watch, state, log } = stand({ f1: [A, '0'] }, undefined, async () => 'dismissed');
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);
    await watch.look(true);

    // Assert
    should(log.raised).eql([]);
  });

  it('should leave a standing notice for one unreadable look and raise on the second in a row, saying so', async () => {
    // Arrange
    const { watch, state, log, memory } = stand({ f1: [A, '0'] }, undefined, async () => {
      throw new Error('asks is not readable');
    });
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);
    const afterFirst = { raised: log.raised.length, memory: memory() };
    await watch.look(true);

    // Assert
    should(afterFirst).eql({ raised: 0, memory: { f1: [A, '0', '1'] } });
    should(log.raised.length).equal(1);
    should(log.cleared).eql([]);
    should(log.events.filter(type => type === 'fleet.warden_dialog_wait_unreadable').length).equal(2);
  });

  it('should raise at once when nothing is remembered and the first read fails (a wait is never silent)', async () => {
    // Arrange
    const { watch, state, log } = stand({}, undefined, async () => {
      throw new Error('asks is not readable');
    });
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);

    // Assert
    should(log.raised.length).equal(1);
  });

  it('should close an older dialog’s notice found on Asks with nothing remembered, and retry it when the close fails', async () => {
    // Arrange
    const { watch, state, log } = stand(
      {},
      undefined,
      async () => 'none',
      async () => [
        { sessionId: 'f1', dialogId: 'old-1' },
        { sessionId: 'f1', dialogId: A },
      ],
    );
    state.dialogs = [watched('f1')];
    state.clearFails = true;

    // Act
    await watch.look(true);
    const failed = [...log.cleared];
    state.clearFails = false;
    await watch.look(true);

    // Assert
    should(failed).eql([]);
    should(log.cleared).eql([`f1|${dialogNoticeRef('old-1')}`]);
  });

  it('should sweep the notice of a dialog that cleared while nothing was remembered, on the first look, and not a ferret whose prompt could not be read', async () => {
    // Arrange
    const { watch, state, log } = stand({}, undefined, undefined, async () => [{ sessionId: 'f1', dialogId: A }]);
    state.unreadablePrompts = ['f1'];

    // Act
    await watch.look(true);
    const whileUnreadable = [...log.cleared];
    state.unreadablePrompts = [];
    await watch.look(true);

    // Assert
    should(whileUnreadable).eql([]);
    should(log.cleared).eql([`f1|${ref}`]);
  });

  it('should close nothing, and say so, when the open notices cannot be read', async () => {
    // Arrange
    const { watch, state, log } = stand(
      {},
      undefined,
      async () => 'none',
      async () => {
        throw new Error('asks is not readable');
      },
    );
    state.dialogs = [watched('f1')];

    // Act
    await watch.look(true);

    // Assert
    should(log.cleared).eql([]);
    should(log.events).containEql('fleet.warden_dialog_notices_unreadable');
    should(log.raised.length).equal(1);
  });

  it('should keep the episode and retry when closing the old notice fails, and raise nothing new for that ferret meanwhile', async () => {
    // Arrange: dialog A’s notice stands and B is on screen now; closing A is refused
    const { watch, state, log, memory } = stand({ f1: [A, '0'] }, undefined, async () => 'none');
    state.dialogs = [watched('f1', { id: 'bbbbbbbbbbbbbbbb' })];
    state.clearFails = true;

    // Act
    await watch.look(true);

    // Assert
    should(log.raised).eql([]);
    should(memory()).eql({ f1: [A, '0'] });
    should(log.events).containEql('fleet.warden_dialog_clear_failed');

    // Act: the close works on the next look
    state.clearFails = false;
    await watch.look(true);

    // Assert
    should(log.cleared).eql([`f1|${ref}`]);
    should(log.raised.map(each => each.dialogId)).eql(['bbbbbbbbbbbbbbbb']);
    should(memory()).eql({ f1: ['bbbbbbbbbbbbbbbb', '0'] });
  });

  it('should keep its memory when closing the ref for the ask fails, and close it on the next look', async () => {
    // Arrange
    const { watch, state, log, memory } = stand({ f1: [A, '0'] }, undefined, async () => 'asked');
    state.dialogs = [watched('f1')];
    state.clearFails = true;

    // Act
    await watch.look(true);
    const kept = memory();
    state.clearFails = false;
    await watch.look(true);

    // Assert
    should(kept).eql({ f1: [A, '0'] });
    should(log.cleared).eql([`f1|${ref}`]);
  });

  it('should forget a deferral whose first close failed when nothing was remembered before', async () => {
    // Arrange
    const { watch, state, memory } = stand({}, undefined, async () => 'asked');
    state.dialogs = [watched('f1')];
    state.clearFails = true;

    // Act
    await watch.look(true);

    // Assert
    should(memory()).eql({});
  });

  it('should read nothing for a usage-limit screen, a held prompt of an autonomous ferret, or while the Warden is off', async () => {
    // Arrange
    const reads: string[] = [];
    const { watch, state } = stand({}, undefined, async each => {
      reads.push(each.sessionId);
      return 'none';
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
    should(reads).eql(['f3']);
  });
});

describe('one wait is one Inbox item (the real Asks, Conversation’s ask beside the Warden’s)', () => {
  const A = 'aaaaaaaaaaaaaaaa';
  const B = 'bbbbbbbbbbbbbbbb';
  type Rig = ReturnType<typeof wardenAsks>;
  /** Conversation’s ask for the wait on prompt `promptId`, under the key it writes (the occurrence’s hash, then the prompt’s own id). */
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
        raiseKey: `conversation.prompt:p:${kind}:${'a'.repeat(40)}:${promptId}`,
      },
    );
  const openOn = async (rig: Rig, ferret: string) =>
    await findAll(rig.asks, { in: `ferret:${ferret}`, state: ['open'] });
  const itemsOn = async (rig: Rig, ferret: string) => (await openOn(rig, ferret)).length;
  /** The watch over the real agenda; `state.fail` makes every read fail, `dialogs` is what the fleet shows, `forget` loses the memory. */
  const watchOver = (rig: Rig) => {
    const state = { dialogs: [] as readonly WatchedDialog[], fail: false, boardDown: false };
    // A board search that fails (Conversation's ask cannot be read) while every read by key still works.
    const asks = new Proxy(rig.asks, {
      get: (target, property) => {
        if (property === 'find')
          return async (query: Parameters<AsksApiV2['find']>[0]) => {
            if (state.boardDown && query.in !== undefined) throw new Error('the board search is down');
            return await target.find(query);
          };
        const value = Reflect.get(target, property) as unknown;
        return value instanceof Function ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    }) as AsksApiV2;
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    const read = dialogWait(agenda);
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
      wait: async each => {
        if (state.fail) throw new Error('asks is not readable');
        return await read(each);
      },
      openNotices: async () => await agenda.openDialogNotices(),
      record: () => {},
    });
    return {
      watch,
      state,
      setMemory: (next: Record<string, readonly string[]>) => {
        memory = next;
      },
    };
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
    should((await openOn(rig, 'f1')).map(each => each.raiser)).eql(['conversation']);
  });

  it('should give dialog B the Warden’s item while the ask is for dialog A, and never zero when A’s ask closes', async () => {
    // Arrange: Conversation’s ask is for A; the screen is now B
    const rig = wardenAsks();
    const askA = await conversationAsk(rig, 'f1', 'dialog', A);
    const { watch, state } = watchOver(rig);
    state.dialogs = [watched('f1', { id: B })];

    // Act
    await watch.look(true);
    const both = await openOn(rig, 'f1');
    await rig.store.view('conversation').close(askA, { reason: 'withdrawn' }, { requestId: 'c-close-a' });
    await watch.look(true);

    // Assert
    should(both.map(each => each.raiser).sort()).eql(['conversation', 'warden']);
    should((await openOn(rig, 'f1')).map(each => each.raiser)).eql(['warden']);
  });

  it('should put the Warden’s item back on the first healthy look after warden -> conversation -> a lost write -> the ask closes', async () => {
    // Arrange: the Warden raises, Conversation’s ask appears and the Warden closes its own, but that look’s memory write is lost
    const rig = wardenAsks();
    const { watch, state, setMemory } = watchOver(rig);
    state.dialogs = [watched('f1')];
    await watch.look(true);
    const ask = await conversationAsk(rig, 'f1', 'dialog', A);
    await watch.look(true);
    setMemory({ f1: [A, '0'] });
    await rig.store.view('conversation').close(ask, { reason: 'withdrawn' }, { requestId: 'c-close' });

    // Act
    await watch.look(true);

    // Assert
    should((await openOn(rig, 'f1')).map(each => each.raiser)).eql(['warden']);
  });

  it('should close an older dialog’s notice and raise the new one’s when the memory of it is gone', async () => {
    // Arrange: a notice for dialog A was raised by an earlier run; this run remembers nothing and the screen is B now
    const rig = wardenAsks();
    const first = watchOver(rig);
    first.state.dialogs = [watched('f1')];
    await first.watch.look(true);
    const second = watchOver(rig);
    second.state.dialogs = [watched('f1', { id: B })];

    // Act
    await second.watch.look(true);

    // Assert: one item, and it is B’s
    const keys = await Promise.all(
      (await openOn(rig, 'f1')).map(async each => String((await rig.asks.show(each.id))?.raiseKey)),
    );
    should(keys).eql([`f.f1.warden-dialog:${B}`]);
  });

  it('should close the notice of a dialog that cleared before a restart, on the first healthy look, with nothing remembered', async () => {
    // Arrange
    const rig = wardenAsks();
    const first = watchOver(rig);
    first.state.dialogs = [watched('f1')];
    await first.watch.look(true);
    const restarted = watchOver(rig);

    // Act: no dialog stands anywhere now
    await restarted.watch.look(true);

    // Assert
    should(await itemsOn(rig, 'f1')).equal(0);
  });

  it('should never raise again after raise -> dismiss -> two failed ask reads straight away, nor on the healthy looks after', async () => {
    // Arrange
    const rig = wardenAsks();
    const { watch, state } = watchOver(rig);
    state.dialogs = [watched('f1')];
    await watch.look(true);
    const [notice] = await openOn(rig, 'f1');
    await rig.store.view('warden').close(notice?.id as never, { reason: 'dismissed' }, { requestId: 'owner-close' });

    // Act: the board search is down for two looks, with no healthy look between the dismissal and them
    state.boardDown = true;
    await watch.look(true);
    await watch.look(true);
    const during = await itemsOn(rig, 'f1');
    state.boardDown = false;
    await watch.look(true);
    await watch.look(true);

    // Assert
    should(during).equal(0);
    should(await itemsOn(rig, 'f1')).equal(0);
  });

  it('should never raise again after dismiss -> Conversation asks -> two failed reads', async () => {
    // Arrange
    const rig = wardenAsks();
    const { watch, state } = watchOver(rig);
    state.dialogs = [watched('f1')];
    await watch.look(true);
    const [notice] = await openOn(rig, 'f1');
    await rig.store.view('warden').close(notice?.id as never, { reason: 'dismissed' }, { requestId: 'owner-close' });
    await conversationAsk(rig, 'f1', 'dialog', A);

    // Act: one healthy look sees both, then Asks fails twice
    await watch.look(true);
    state.fail = true;
    await watch.look(true);
    await watch.look(true);

    // Assert
    should((await openOn(rig, 'f1')).map(each => each.raiser)).eql(['conversation']);
  });

  it('should not raise again after the owner closed the Warden’s notice, even through looks that cannot read it', async () => {
    // Arrange
    const rig = wardenAsks();
    const { watch, state } = watchOver(rig);
    state.dialogs = [watched('f1')];
    await watch.look(true);
    const [notice] = await openOn(rig, 'f1');
    await rig.store.view('warden').close(notice?.id as never, { reason: 'dismissed' }, { requestId: 'owner-close' });

    // Act
    await watch.look(true);
    state.fail = true;
    await watch.look(true);
    await watch.look(true);
    await watch.look(true);
    state.fail = false;
    await watch.look(true);

    // Assert
    should(await itemsOn(rig, 'f1')).equal(0);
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
    should((await openOn(rig, 'f1')).map(each => each.raiser)).eql(['warden']);
  });

  it('should raise the Warden’s item when the very first ask read fails, and close it on the next healthy look', async () => {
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
    should((await openOn(rig, 'f1')).map(each => each.raiser)).eql(['conversation']);
  });
});

describe('reading a dialog’s wait over the real Asks', () => {
  const A = 'aaaaaaaaaaaaaaaa';
  const key = (kind: string, promptId: string) => `conversation.prompt:p:${kind}:${'c'.repeat(40)}:${promptId}`;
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
  const itemsOpen = async (rig: ReturnType<typeof wardenAsks>) =>
    (await findAll(rig.asks, { in: 'ferret:f1', state: ['open'] })).length;
  /** Wraps Asks so that one method answers by `replace` and every other works as it did. */
  const withMethod = (real: AsksApiV2, name: string, replace: () => Promise<unknown>): AsksApiV2 =>
    new Proxy(real, {
      get: (target, property) =>
        property === name
          ? replace
          : (Reflect.get(target, property) as unknown) instanceof Function
            ? (Reflect.get(target, property) as (...args: unknown[]) => unknown).bind(target)
            : Reflect.get(target, property),
    });

  it('should read asked only for an ask of the same kind of card, on the same ferret, for the same prompt', async () => {
    // Arrange
    const rig = wardenAsks();
    const wait = dialogWait(new AsksWardenAgenda(rig.asks, new NoticeEntries()));
    await raiseAs(rig, 'f1', key('permission', A));
    await raiseAs(rig, 'f2', key('dialog', A));

    // Assert
    should(nameOf(await wait(watched('f1', { kind: 'permission' })))).equal('asked');
    should(nameOf(await wait(watched('f1', { kind: 'permission', id: 'bbbbbbbbbbbbbbbb' })))).equal('none');
    should(nameOf(await wait(watched('f1')))).equal('none');
    should(nameOf(await wait(watched('f2')))).equal('asked');
    should(nameOf(await wait(watched('f3')))).equal('none');
  });

  it('should not take another raiser’s ask, or the Warden’s own notice, for Conversation’s', async () => {
    // Arrange
    const rig = wardenAsks();
    const agenda = new AsksWardenAgenda(rig.asks, new NoticeEntries());
    await raiseAs(rig, 'f2', key('dialog', A), 'someone-else');
    await agendaDialogNotices(agenda).raise(dialogNotice(watched('f3')));
    const wait = dialogWait(agenda);

    // Assert
    should(nameOf(await wait(watched('f2')))).equal('none');
    should(nameOf(await wait(watched('f3')))).equal('open');
  });

  it('should read an ask for this prompt that is no longer open as no ask', async () => {
    // Arrange
    const rig = wardenAsks();
    const wait = dialogWait(new AsksWardenAgenda(rig.asks, new NoticeEntries()));
    const ask = await raiseAs(rig, 'f1', key('dialog', A));
    const before = nameOf(await wait(watched('f1')));

    // Act
    await rig.store.view('conversation').close(ask, { reason: 'withdrawn' }, { requestId: 'c-close' });

    // Assert
    should(before).equal('asked');
    should(nameOf(await wait(watched('f1')))).equal('none');
  });

  it('should still read the notice by its key when the ask cannot be read', async () => {
    // Arrange
    const rig = wardenAsks();
    const asks = new Proxy(rig.asks, {
      get: (target, property) =>
        property === 'find'
          ? async (query: Parameters<AsksApiV2['find']>[0]) => {
              if (query.in !== undefined) throw new Error('the board search is down');
              return await target.find(query);
            }
          : (Reflect.get(target, property) as unknown) instanceof Function
            ? (Reflect.get(target, property) as (...args: unknown[]) => unknown).bind(target)
            : Reflect.get(target, property),
    }) as AsksApiV2;
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    await agendaDialogNotices(agenda).raise(dialogNotice(watched('f1')));

    // Assert
    should(await dialogWait(agenda)(watched('f1'))).eql({ asked: undefined, notice: 'open' });
  });

  it('should read an owner’s dismissal and an open ask as two facts', async () => {
    // Arrange
    const rig = wardenAsks();
    const agenda = new AsksWardenAgenda(rig.asks, new NoticeEntries());
    const notice = dialogNotice(watched('f1'));
    await agendaDialogNotices(agenda).raise(notice);
    const [open] = await findAll(rig.asks, { in: 'ferret:f1', state: ['open'] });
    await rig.store.view('warden').close(open?.id as never, { reason: 'dismissed' }, { requestId: 'owner-close' });
    await raiseAs(rig, 'f1', key('dialog', A));

    // Assert
    should(await dialogWait(agenda)(watched('f1'))).eql({ asked: true, notice: 'dismissed' });
  });

  it('should tell a notice that is open, one the Warden closed, and one the owner closed apart', async () => {
    // Arrange
    const rig = wardenAsks();
    const agenda = new AsksWardenAgenda(rig.asks, new NoticeEntries());
    const port = agendaDialogNotices(agenda);
    const notice = dialogNotice(watched('f1'));
    const states: string[] = [];

    // Act
    states.push(await agenda.noticeStanding('f1', notice.ref));
    await port.raise(notice);
    states.push(await agenda.noticeStanding('f1', notice.ref));
    await port.clear('f1', notice.ref);
    states.push(await agenda.noticeStanding('f1', notice.ref));
    await port.raise(notice);
    const [open] = await findAll(rig.asks, { in: 'ferret:f1', state: ['open'] });
    await rig.store.view('warden').close(open?.id as never, { reason: 'dismissed' }, { requestId: 'owner-close' });
    states.push(await agenda.noticeStanding('f1', notice.ref));

    // Assert
    should(states).eql(['none', 'open', 'none', 'dismissed']);
  });

  it('should list every open Warden dialog notice on the machine from Asks, and no other kind of notice', async () => {
    // Arrange
    const rig = wardenAsks();
    const agenda = new AsksWardenAgenda(rig.asks, new NoticeEntries());
    const port = agendaDialogNotices(agenda);
    await port.raise(dialogNotice(watched('f1')));
    await port.raise(dialogNotice(watched('f1', { id: 'bbbbbbbbbbbbbbbb' })));
    await port.raise(dialogNotice(watched('f2')));
    await port.clear('f1', dialogNoticeRef('bbbbbbbbbbbbbbbb'));
    await agenda.raise('f1', {
      sourceRef: 'warden:flag:stuck',
      subject: 'It is stuck',
      why: 'It is.',
      howToResolve: 'Look.',
      context: 'x',
    } as never);

    // Assert
    const listed = [...(await agenda.openDialogNotices())].sort((x, y) => x.sessionId.localeCompare(y.sessionId));
    should(listed).eql([
      { sessionId: 'f1', dialogId: A },
      { sessionId: 'f2', dialogId: A },
    ]);
  });

  it('should THROW, never answer, when a closed notice or an open notice cannot be read back', async () => {
    // Arrange
    const rig = wardenAsks();
    await raiseAs(rig, 'f1', key('dialog', A));
    const blind = new AsksWardenAgenda(
      withMethod(rig.asks, 'show', async () => undefined),
      new NoticeEntries(),
    );
    const agenda = new AsksWardenAgenda(rig.asks, new NoticeEntries());
    const notice = dialogNotice(watched('f2'));
    await agendaDialogNotices(agenda).raise(notice);
    await agendaDialogNotices(agenda).clear('f2', notice.ref);

    // Assert
    await should(blind.noticeStanding('f2', notice.ref)).be.rejectedWith('a notice could not be read back');
    await agendaDialogNotices(agenda).raise(dialogNotice(watched('f4')));
    await should(blind.openDialogNotices()).be.rejectedWith('an open notice could not be read back');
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
    const refusing = withMethod(rig.asks, 'close', async () => {
      throw new Error('asks refused the close');
    });

    // Assert
    await should(
      agendaDialogNotices(new AsksWardenAgenda(refusing, new NoticeEntries())).clear('f1', notice.ref),
    ).be.rejectedWith('asks refused the close');
    should(await itemsOpen(rig)).equal(1);
  });
});

for (const network of NETWORKS)
  it('offline dialog notice: ' + network, async () => {
    const h = stand();
    Object.assign(h.ports, { offlineNow: offlineGate(network) });
    h.state.dialogs = [{ sessionId: 's1', name: 'builder', mode: 'interactive', dialog: { id: 'd1', kind: 'other' } }];
    await h.watch.look(true);
    should(h.log.raised.length).equal(network === 'refused' ? 0 : 1);
    if (network === 'refused') should(h.memory()).eql({});
  });
it('holds notice closes and memory cleanup during an outage', async () => {
  const h = stand({ s1: ['old', '1'] });
  Object.assign(h.ports, { offlineNow: offlineGate('refused') });
  await h.watch.look(false);
  should(h.log.cleared).eql([]);
  should(h.memory()).eql({ s1: ['old', '1'] });
});

it('records nothing and keeps no receipt if the final notice inventory read observes an outage', async () => {
  let down = false;
  const h = stand({}, undefined, undefined, async () => {
    down = true;
    return [];
  });
  h.state.dialogs = [{ ...watched('f1', { kind: 'permission' }), mode: 'auto' }];
  Object.assign(h.ports, { offlineNow: async () => down });
  await h.watch.look(true);
  should(h.log.events).eql([]);
  should(h.memory()).eql({});
});

it('keeps the receipt of a notice it raised when the link drops before the look ends', async () => {
  let down = false;
  const h = stand();
  h.state.dialogs = [watched('f1'), watched('f2')];
  Object.assign(h.ports, { offlineNow: async () => down });
  const raise = h.ports.notices.raise.bind(h.ports.notices);
  h.ports.notices.raise = async notice => {
    const written = await raise(notice);
    down = true;
    return written;
  };
  await h.watch.look(true);
  const kept = h.memory();
  should(Object.keys(kept)).have.length(1);
  down = false;
  const events = h.log.events.length;
  await h.watch.look(true);
  should(h.log.events.slice(events).filter(each => each === 'fleet.warden_dialog_raised')).have.length(1);
});

describe('the dialog notice words, worst input', () => {
  it('should keep the title short for a very long name, and say nothing a person cannot read', () => {
    // Arrange
    const longName = 'aurelia-the-second-of-her-name-queen-of-the-long-names';

    // Act
    const notice = dialogNotice({ sessionId: 'mxko2u9z-c3d4b16d', name: longName, dialog: words() });
    const how = `${notice.howToResolve} ${teachSentence('mxko2u9z-c3d4b16d')}`;

    // Assert
    should(notice.subject.length).be.belowOrEqual(50);
    should(notice.subject).endWith('is waiting for your choice');
    should(notice.why.split('\n')[0]?.length).be.belowOrEqual(160);
    checkNoticeWords({ title: notice.subject, why: notice.why, context: notice.context, howToResolve: how });
  });

  it('should name an unnamed ferret "A ferret", never its id', () => {
    // Act
    const notice = dialogNotice({ sessionId: 'mxko2u9z-c3d4b16d', name: 'mxko2u9z-c3d4b16d', dialog: words() });

    // Assert
    should(notice.subject).equal('A ferret is waiting for your choice');
    checkNoticeWords({ title: notice.subject, why: notice.why, context: notice.context });
  });
});
