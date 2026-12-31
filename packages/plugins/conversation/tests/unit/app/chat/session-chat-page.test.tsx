import { nextTurn, pageClock } from '../../../support/app/page-clock.ts';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import {
  createLiveActivityHub,
  deviceControls,
  FerretWorkspace,
  PanelReplace,
  PanelSlot,
  ReferenceSurfaceProvider,
  type ReferenceProofKind,
  referenceProofHookName,
  LiveMarkdownEditor,
  writeMdComposePref,
} from '@ferretry/app';
import { ensureDom, render, run, runAsync, runUntil, WithAppHooks } from '@ferretry/app/testing';
import { FERRETS_FILE_OPEN_HOOK, FerretsChanged, type FerretLiveActivity } from '@ferretry/core-ferrets/contract';
import type { ComponentProps, ReactElement } from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import {
  CONVERSATION_ABOVE_COMPOSER_SLOT,
  CONVERSATION_COMPOSER_SLOT,
  CONVERSATION_RESTING_SLOT,
} from '../../../../contract/index.ts';
import { HandoffSourceProvider } from '../../../../app/chat/handoff-message.tsx';
import { unreadChatSession } from '../../../../app/chat/chat-session.ts';
import { SessionChatPage } from '../../../../app/chat/session-chat-page.tsx';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { DockWorkPlace } from '../../../../app/chat/dock-work-place.tsx';
import { LiveActivityLine } from '../../../../app/transcript/live-activity.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { TranscriptUnboundNotice } from '../../../../app/chat/transcript-unbound-notice.tsx';
import { NotSentNotice } from '../../../../app/chat/not-sent-notice.tsx';
import { LazyNoticeHost } from '../../../../app/lazy-notice-host.tsx';
import { Composer } from '../../../../app/composer/composer.tsx';
import { aboutOf, referencesOf } from '../../../../app/composer/seam.ts';
import { QuestionDrawer } from '../../../../app/questions/question-drawer.tsx';
import { QuestionForm } from '../../../../app/questions/question-form.tsx';
import { ModesMenu } from '../../../../app/toolbar/modes-menu.tsx';
import { type FakeClient, fakeClient } from '../../../support/app/fake-client.ts';
import { withClient } from '../../../support/app/composer-host.tsx';
import { ferretView } from '../../../support/app/ferret-view.ts';

import * as realSharedDraft from '../../../../app/composer/use-shared-draft.ts';

ensureDom();

/**
 * The shared draft's clear can take up to a second to come back while this device's last keystroke is answered. A case
 * holds it open here (a gate it releases itself); every other case goes straight to the real hook.
 */
// Taken before the mock replaces the module's binding, or the mock would call itself.
const { useSharedDraft: realUseSharedDraft, ...otherSharedDraftExports } = realSharedDraft;
const realSharedDraftExports = { ...realSharedDraft };
const clearGate: { current: Promise<undefined> | undefined } = { current: undefined };
mock.module('../../../../app/composer/use-shared-draft.ts', () => ({
  ...otherSharedDraftExports,
  useSharedDraft: (...args: Parameters<typeof realUseSharedDraft>) => {
    const real = realUseSharedDraft(...args);
    return {
      ...real,
      sendClear: (...rest: Parameters<typeof real.sendClear>) => {
        return clearGate.current ?? real.sendClear(...rest);
      },
    };
  },
}));

// Every unit file shares one process: the real module is put back after this file, or every later file gets the gated hook.
afterAll(() => {
  mock.module('../../../../app/composer/use-shared-draft.ts', () => realSharedDraftExports);
});

/**
 * THE CHAT: one ferret's conversation and the slots the rest of its screen is drawn in. Today's suite drove the whole
 * workspace (top bar, Info, Actions, the deck, the agenda); those parts are other plugins' panels on 5.0 and their
 * cases moved with them. What is left is the conversation's own: the transcript, the hand-off reader, the question form
 * or the composer, the issue line, the unbound notice, the search, and the slots.
 */

const HANDOFF = 'GET /v1/ferrets/:ferretId/handoffs/:name';
const ANSWER = 'POST /v1/ferrets/:ferretId/answer';

type PageProps = ComponentProps<typeof SessionChatPage>;

const mounted: Array<{ unmount: () => void }> = [];
afterEach(() => {
  for (const page of mounted.splice(0)) run(() => page.unmount());
  // The device controls are one shared store: leave every choice at its default for the next case.
  deviceControls().setControls('alpha', {
    composerEnterKey: null,
    composerPhoneEnterKey: null,
    composerVimMode: false,
    suggestionKeys: 'ladder',
    skillSuggestions: true,
  });
});

const draw = (overrides: Partial<PageProps> = {}, client: FakeClient = fakeClient({})) => {
  const props: PageProps = {
    client,
    daemonId: 'alpha',
    entries: [],
    session: ferretView('shared'),
    ...overrides,
  };
  const page = render(<SessionChatPage {...props} />);
  mounted.push(page);
  return page;
};

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('');

const QUESTION = {
  toolUseId: 'ask-1',
  questions: [{ question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false }],
};

const clock = pageClock();

/** Types into the box as the live editor reports it. */
const typeWords = (page: ReturnType<typeof draw>, value: string): void =>
  run(() =>
    page.root
      .findByType(LiveMarkdownEditor)
      .props.onChange({ currentTarget: { value, selectionStart: value.length, selectionEnd: value.length } }),
  );

describe('the account the composer’s tools are given', () => {
  const accountOf = (config: Record<string, unknown>, state: Record<string, unknown> = {}) =>
    draw({ session: ferretView('shared', { config, state } as never) }).root.findByType(Composer).props.account;

  test('is the ferret’s LOGIN (the name Usage’s feed is keyed by), never its runtime’s name', () => {
    expect(accountOf({ login: 'team1', runtime: 'claude-team1' })).toEqual({ agent: 'team1' });
  });

  test('carries the usage the ferret’s own monitor stamped, with or without a login', () => {
    expect(accountOf({ login: 'team1' }, { usage5hPercent: 12, usageWeeklyPercent: 38 })).toEqual({
      agent: 'team1',
      usage: { usage5hPercent: 12, usageWeeklyPercent: 38 },
    });
    expect(accountOf({}, { usage5hPercent: 12 })).toEqual({ usage: { usage5hPercent: 12 } });
  });

  test('is nothing for a ferret with neither: no login to look up and no usage to show', () => {
    expect(accountOf({})).toBeUndefined();
  });
});

/** The page's clock, moved by hand: what is drawn has stood still for half a second once this has been advanced by 600. */
let skew = 0;
const stillClock = Object.getOwnPropertyDescriptor(performance, 'now');
const clockNow = performance.now.bind(performance);
beforeEach(() => {
  skew = 0;
  Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => clockNow() + skew });
});
afterEach(() => {
  skew = 0;
  if (stillClock === undefined) Reflect.deleteProperty(performance, 'now');
  else Object.defineProperty(performance, 'now', stillClock);
});

describe('SessionChatPage', () => {
  test('draws the transcript and the composer on this daemon, with the slots the ferret screen is drawn in', () => {
    const page = draw({
      entries: [{ id: 'one', kind: 'assistant', label: 'Assistant', text: 'The daemon answered.' }],
      session: ferretView('shared', { config: { teammate: 'Alpha Agent' } }),
    });

    expect(page.root.findByType(Transcript).props.daemonId).toBe('alpha');
    expect(page.root.findByType(Transcript).props.entries[0].text).toBe('The daemon answered.');
    expect(page.root.findAllByType(Composer)).toHaveLength(1);
    // The ferret screen's own slots, and each row's (an assistant row offers its actions and what other halves add).
    expect(page.root.findAllByType(PanelSlot).map(slot => [slot.props.slot, slot.props.subject])).toEqual([
      ['ferret.toolbar', 'shared'],
      ['conversation.row-actions', 'shared'],
      ['conversation.row', 'shared'],
      ['conversation.above-composer', 'shared'],
      // `ferret.side` is not drawn: the page opens on the chat and the composer, and the workspace mounts the side column
      // only once the reader opens it (`ferret-workspace.tsx`).
    ]);
  });

  test('embedded under an agenda item: only the conversation and composer — no toolbar, no side panels (no terminal, no passkey ask)', () => {
    const page = draw({ embedded: true, session: ferretView('shared') });

    expect(page.root.findByType(Transcript).props.daemonId).toBe('alpha');
    expect(page.root.findAllByType(Composer)).toHaveLength(1);
    const slots = page.root.findAllByType(PanelSlot).map(slot => slot.props.slot);
    expect(slots).not.toContain('ferret.toolbar');
    expect(slots).not.toContain('ferret.side');
    expect(slots).toContain('conversation.above-composer');
  });

  test("offers the above-composer slot for this ferret, in the input column, then the dock's work place, then the composer slot", () => {
    const page = draw();

    const column = page.root.findByProps({ className: 'fy-chat-input__column' });
    const drawn = column.children.filter((child): child is ReactTestInstance => typeof child !== 'string');
    // The notice row a failed dialog (the fork form) says so in comes first: a row in the flow, covering no control.
    // The work line stands under every notice and touches the box: above-composer panels, the work place, the box.
    expect(drawn.map(child => child.type)).toEqual([LazyNoticeHost, PanelSlot, DockWorkPlace, PanelReplace]);
    expect(drawn[0]?.props).toMatchObject({ ferret: 'shared' });
    expect(drawn[1]?.props).toMatchObject({
      daemon: 'alpha',
      slot: CONVERSATION_ABOVE_COMPOSER_SLOT,
      subject: 'shared',
    });
  });

  test('the composer is drawn through the conversation.composer slot: the panels of that slot stand in front of it, and with none it is the composer itself', () => {
    const page = draw();
    const replace = page.root.findByType(PanelReplace);
    expect(replace.props).toMatchObject({
      daemon: 'alpha',
      slot: CONVERSATION_COMPOSER_SLOT,
      subject: 'shared',
      props: { turn: { live: true } },
    });
    expect((replace.props.fallback as ReactElement).type).toBe(Composer);
    expect(page.root.findAllByType(Composer)).toHaveLength(1);
  });

  test('under an agenda item the reply box is NOT offered to voice mode: it answers the item, not the ferret', () => {
    const page = draw({ ask: { id: 'A6' } });
    expect(page.root.findAllByType(PanelReplace)).toHaveLength(0);
    expect(page.root.findAllByType(Composer)).toHaveLength(1);
  });

  const aboveComposerProps = (page: ReturnType<typeof draw>) =>
    page.root.findAll(node => node.type === PanelSlot && node.props.slot === CONVERSATION_ABOVE_COMPOSER_SLOT)[0]?.props
      .props;

  test('tells the above-composer slot which item the box answers, and nothing of one in the ferret’s own chat', () => {
    const props = (page: ReturnType<typeof draw>) =>
      page.root.findAll(node => node.type === PanelSlot && node.props.slot === CONVERSATION_ABOVE_COMPOSER_SLOT)[0]
        ?.props.props;
    expect(props(draw({ ask: { id: 'A6' } }))).toMatchObject({ item: 'A6', turn: {} });
    expect(props(draw())).not.toHaveProperty('item');
  });

  test('hands the above-composer slot the rows, the turn, what the ferret waits on and the send ledger ids', () => {
    const page = draw({
      entries: [
        {
          id: 'u1',
          kind: 'user',
          label: 'You',
          text: 'read this',
          send: {
            sendId: 's1',
            acceptedAt: '2026-11-04T11:00:00.000Z',
            message: 'read this',
            attachmentIds: [],
            fate: 'delivered',
          },
        },
        { id: 'a1', kind: 'assistant', label: 'Assistant', text: 'Done.' },
      ] as unknown as TranscriptEntry[],
      question: QUESTION,
      sends: [{ sendId: 's1', acceptedAt: '2026-11-04T11:00:00.000Z', message: 'read this' }] as unknown as NonNullable<
        PageProps['sends']
      >,
      session: ferretView('shared', { state: { status: 'awaiting_question', turnState: 'needs-input' } }),
    });

    expect(aboveComposerProps(page)).toEqual({
      rows: [
        { id: 'u1', kind: 'user', label: 'You', text: 'read this', send: { sendId: 's1' } },
        { id: 'a1', kind: 'assistant', label: 'Assistant', text: 'Done.' },
      ],
      turn: { state: 'needs-input', live: true },
      needsInput: {
        question: {
          questions: [{ question: 'Ship it?', multiSelect: false, options: [{ label: 'Yes' }, { label: 'No' }] }],
        },
      },
      // The ledger's words stay in Conversation: only the id and the daemon's acceptance instant are offered.
      sends: [{ sendId: 's1', acceptedAt: '2026-11-04T11:00:00.000Z' }],
      itemAtBox: expect.any(Function),
    });
  });

  test('a page given no ledger offers no sends', () => {
    expect(aboveComposerProps(draw()).sends).toEqual([]);
  });

  test('the turn is live only when the ferret was read from the daemon and the latest refresh did not fail', () => {
    // Read, no failure: live.
    expect(aboveComposerProps(draw()).turn.live).toBe(true);
    // Read, but the latest refresh failed: the turn on screen may be stale, so it is not live.
    expect(aboveComposerProps(draw({ refreshError: 'Conversation issue: offline' })).turn.live).toBe(false);
    // Never read (the page is drawn from the id alone): not live, and it claims no turn.
    const unread = aboveComposerProps(draw({ session: unreadChatSession('shared') }));
    expect(unread.turn).toEqual({ state: null, live: false });
  });

  test('an ended ferret offers nothing it was waiting on', () => {
    const page = draw({
      question: QUESTION,
      session: ferretView('shared', { state: { status: 'completed' } }),
    });
    expect(aboveComposerProps(page).needsInput).toEqual({});
  });

  test('keeps the slot above a pending question’s form too: a permission card is not hidden by a question', () => {
    const page = draw({
      question: QUESTION,
      session: ferretView('shared', { state: { status: 'awaiting_question' } }),
    });

    const column = page.root.findByProps({ className: 'fy-chat-input__column' });
    const drawn = column.children.filter((child): child is ReactTestInstance => typeof child !== 'string');
    expect(drawn.map(child => child.type).slice(0, 3)).toEqual([LazyNoticeHost, PanelSlot, QuestionDrawer]);
  });

  test('hands the composer this device’s Enter-key choices, Vim mode and suggestion families', () => {
    const page = draw();
    expect(page.root.findByType(Composer).props).toMatchObject({
      enterKeyPreference: null,
      phoneEnterKeyPreference: null,
      vimMode: false,
      suggestions: { ladderSuggestions: true, directReferenceSuggestions: false, skillSuggestions: true },
    });

    // Enter-to-send off (↵ is a new line), a phone that sends on return, Vim on, `@`-less symbols only and no skills.
    run(() =>
      deviceControls().setControls('alpha', {
        composerEnterKey: 'newline',
        composerPhoneEnterKey: 'send',
        composerVimMode: true,
        suggestionKeys: 'symbols',
        skillSuggestions: false,
      }),
    );
    expect(page.root.findByType(Composer).props).toMatchObject({
      enterKeyPreference: 'newline',
      phoneEnterKeyPreference: 'send',
      vimMode: true,
      suggestions: { ladderSuggestions: false, directReferenceSuggestions: true, skillSuggestions: false },
    });
  });

  test('reads a message handed over through a file from this ferret, through the half’s client', async () => {
    const handoff = { name: 'turn-008', message: 'look at this', attachments: [] };
    const client = fakeClient({ [HANDOFF]: () => handoff });
    const page = draw({}, client);
    const source = page.root.findByType(HandoffSourceProvider).props.source;

    expect(source.daemon.daemonId).toBe('alpha');
    expect(source.sessionId).toBe('shared');
    expect(await source.read('turn-008')).toMatchObject({ name: 'turn-008', message: 'look at this' });
    expect(client.callsTo(HANDOFF)).toMatchObject([
      { route: HANDOFF, params: { ferretId: 'shared', name: 'turn-008' } },
    ]);
  });

  describe('references', () => {
    const FLEET = 'GET /v1/ferrets';
    const row = { id: 'other', name: 'torrey', state: 'idle', folder: '/repo' };
    const opening = { open: () => true };
    const surfaceOf = (page: ReturnType<typeof draw>) => page.root.findByType(ReferenceSurfaceProvider).props.surface;
    const drawWithHook = (overrides: Partial<PageProps>, hook: unknown, client: FakeClient) => {
      const page = render(
        <WithAppHooks provided={hook === undefined ? {} : { [FERRETS_FILE_OPEN_HOOK]: hook }}>
          <SessionChatPage
            client={client}
            daemonId="alpha"
            entries={[]}
            session={ferretView('shared')}
            {...overrides}
          />
        </WithAppHooks>,
      );
      mounted.push(page);
      return page;
    };

    test('proves :agent from the fleet this daemon lists, through the half’s own client', async () => {
      const client = fakeClient({ [FLEET]: () => [row] });
      const page = draw({}, client);
      await runAsync(async () => {
        await nextTurn();
      });

      expect(client.callsTo(FLEET)).toHaveLength(1);
      expect(surfaceOf(page).agentReferenceResolver({ name: 'torrey' })).toEqual({
        daemonId: 'alpha',
        sessionId: 'other',
        name: 'torrey',
      });
    });

    test('proves no agent before the fleet is read', () => {
      const page = draw({}, fakeClient({ [FLEET]: () => [row] }));

      expect(surfaceOf(page).agentReferenceResolver).toBeUndefined();
    });

    test('opens an @file only where Ferrets gives an opener and a workspace shows Files', async () => {
      const client = () => fakeClient({ [FLEET]: () => [row] });
      const without = drawWithHook({}, undefined, client());
      const wrongShape = drawWithHook({}, { open: 'no' }, client());
      const embedded = drawWithHook({ embedded: true }, opening, client());
      const full = drawWithHook({}, opening, client());
      await runAsync(async () => {
        await nextTurn();
      });

      expect(surfaceOf(without).onCodeReferenceOpen).toBeUndefined();
      expect(surfaceOf(wrongShape).onCodeReferenceOpen).toBeUndefined();
      expect(surfaceOf(embedded).onCodeReferenceOpen).toBeUndefined();
      expect(typeof surfaceOf(full).onCodeReferenceOpen).toBe('function');
    });

    test('keeps the surface and the file proof across working <-> idle, and the file proof across another ferret’s coming', async () => {
      let rows = [{ id: 'shared', name: 'aniya', state: 'working', folder: '/repo' }, row];
      const client = fakeClient({ [FLEET]: () => rows });
      const page = drawWithHook({}, opening, client);
      const wait = (ms: number): Promise<void> => clock.wait(ms);
      await wait(0);
      const first = surfaceOf(page);

      // Act — any ferret going idle is a read, and moves nothing the proof reads
      rows = rows.map(each => ({ ...each, state: 'idle' }));
      client.emit(FerretsChanged.name, {});
      await wait(1_100);
      const idle = surfaceOf(page);
      // A ferret comes: the callsigns change (the surface is rebuilt), this ferret's folder does not
      rows = [...rows, { id: 'third', name: 'kim', state: 'working', folder: '/elsewhere' }];
      client.emit(FerretsChanged.name, {});
      await wait(1_100);
      const grown = surfaceOf(page);

      // Assert
      expect(client.callsTo(FLEET)).toHaveLength(3);
      expect(idle).toBe(first);
      expect(grown).not.toBe(first);
      expect(grown.agentReferenceResolver({ name: 'kim' })).not.toBeNull();
      expect(grown.resolveFilePaths).toBe(first.resolveFilePaths);
      expect(grown.onCodeReferenceOpen).toBe(first.onCodeReferenceOpen);
    });

    test('WIRING: a proof the machine’s owners provide reaches the chat’s one surface, with its answers, for every kind', () => {
      const proof = () => ({
        scope: 'machine' as const,
        subscribe: () => () => undefined,
        watch: () => () => undefined,
        prove: (asked: string) => ({ key: asked, state: 'open' as const }),
        href: (asked: string) => `/d/alpha/x/${asked}`,
      });
      const kinds: readonly ReferenceProofKind[] = ['task', 'attention', 'skill', 'terminal', 'browser', 'project'];
      const hooks = Object.fromEntries(kinds.map(kind => [referenceProofHookName(kind), proof()]));
      const page = render(
        <WithAppHooks provided={hooks}>
          <SessionChatPage client={fakeClient({})} daemonId="alpha" entries={[]} session={ferretView('shared')} />
        </WithAppHooks>,
      );
      mounted.push(page);
      const surface = surfaceOf(page);
      expect(typeof surface.taskReferenceResolver).toBe('function');
      expect(typeof surface.agendaReferenceResolver).toBe('function');
      expect(typeof surface.skillReferenceResolver).toBe('function');
      expect(typeof surface.surfaceReferenceResolver).toBe('function');
      expect(typeof surface.projectReferenceResolver).toBe('function');
      expect(surface.referenceAnswers).toBeDefined();
      expect(surface.referenceAnswers.keyFor('see &F12 and ^A3 and /deploy and +one')).not.toBe('');
      expect(surface.referenceAnswers.keyFor('see +one')).not.toBe('');
    });

    test('with no owner providing a kind the chat has no resolver for it, so the token stays text', () => {
      const surface = surfaceOf(draw({}, fakeClient({})));
      expect(surface.taskReferenceResolver).toBeUndefined();
      expect(surface.projectReferenceResolver).toBeUndefined();
    });

    test('asks Ferrets to open the path in THIS ferret’s Files, and stays quiet when the path is refused', async () => {
      const asked: Array<[string, string]> = [];
      const refusing = { open: (ferret: string, path: string) => (asked.push([ferret, path]), path !== 'bad') };
      const client = fakeClient({ [FLEET]: () => [row] });
      const page = drawWithHook({}, refusing, client);
      await runAsync(async () => {
        await nextTurn();
      });

      run(() => surfaceOf(page).onCodeReferenceOpen({ path: 'src/a.ts' }));
      run(() => surfaceOf(page).onCodeReferenceOpen({ path: 'bad' }));

      expect(asked).toEqual([
        ['shared', 'src/a.ts'],
        ['shared', 'bad'],
      ]);
    });
  });

  test('a send returns the transcript to the tail and still refreshes the chat', () => {
    let refreshed = 0;
    const page = draw({ onRefresh: () => (refreshed += 1) });
    expect(page.root.findByType(Transcript).props.pinSignal).toBe(0);
    run(() => page.root.findByType(Composer).props.onSent({ words: 'hi' }));
    expect(page.root.findByType(Transcript).props.pinSignal).toBe(1);
    expect(refreshed).toBe(1);
  });

  test('an ask’s reply is about that ask: its own draft, its sign, and a receipt when it is sent (triage B17)', () => {
    let told = 0;
    const restored: string[] = [];
    const page = draw({
      ask: {
        id: 'A3',
        onReplied: () => {
          told += 1;
        },
        restore: 'take it back',
        onRestored: () => restored.push('done'),
      },
    });
    const composer = page.root.findByType(Composer);
    expect(composer.props.draftSlot).toBe('A3');
    expect(composer.props.restore).toBe('take it back');
    // The composer itself puts the words in the box once and says so.
    expect(restored).toEqual(['done']);
    run(() => composer.props.onInChat());
    expect(told).toBe(1);
    // The sender writes it into the text (`composer/instant-send.ts`).
    expect(referencesOf(composer.props.api)).toEqual(['A3']);
  });

  test('under an open ask only the composer is drawn: the ask is the view of the conversation, and its X leads to the whole one', () => {
    const page = draw({ ask: { id: 'A3' }, embedded: true, refreshError: 'Could not read it.' });
    expect(page.root.findAllByType(Composer)).toHaveLength(1);
    expect(page.root.findAllByType(Transcript)).toHaveLength(0);
    expect(JSON.stringify(page.toJSON())).not.toContain('Could not read it.');
    expect(draw().root.findAllByType(Transcript)).toHaveLength(1);
  });

  test('under an ask every message is a reply to it: no switch, and the item goes with it as it stands at the press', () => {
    const item = { id: 'A3', title: 'Holiday photos', questions: [{ question: 'Print them?', choices: [] }] };
    const client = fakeClient({});
    const page = draw({ ask: { id: 'A3', topic: 'Holiday photos', about: { item } } }, client);
    const box = () => page.root.findByType(Composer).props;
    expect(referencesOf(box().api)).toEqual(['A3']);
    expect(aboutOf(box().api)).toEqual({ item });
    expect(box().onFormSend).toBeUndefined();
    const { api } = box();
    const now = { item: { ...item, title: 'Holiday photos of June' }, needsPress: true };
    const props: PageProps = { client, daemonId: 'alpha', entries: [], session: ferretView('shared') };
    run(() => page.update(<SessionChatPage {...props} ask={{ id: 'A3', about: now }} />));
    expect(box().api, 'one way of sending').toBe(api);
    expect(aboutOf(api)).toEqual(now);
  });

  test('what stands right above the ferret’s own box is what its arrow answers, for as long as it stands there', () => {
    const page = draw();
    const box = () => page.root.findByType(Composer).props;
    const slot = () => page.root.findAll(each => each.props.slot === 'conversation.above-composer')[0]?.props.props;
    expect([box().onFormSend, box().answering]).toEqual([undefined, undefined]);
    const send = () => undefined;
    const about = [{ item: { id: 'A5', title: 'Roses or ferns?', questions: [] } }];
    run(() => slot().itemAtBox({ title: 'Roses or ferns?', answer: { send, takes: () => true }, about }));
    expect([box().onFormSend, box().answering, box().placeholder]).toEqual([
      send,
      'Roses or ferns?',
      'Or say what you want instead',
    ]);
    expect(box().draftSlot, 'it is still the box of the chat').toBeUndefined();
    run(() => slot().itemAtBox({ title: 'Roses or ferns?', about, says: 'Answer this item' }));
    expect(box().placeholder).toBe('Answer this item');
    expect(box().onFormSend, 'words that answer nothing are a message').toBeUndefined();
    run(() => slot().itemAtBox(undefined));
    expect([box().onFormSend, box().answering]).toEqual([undefined, undefined]);
    // The box of an item answers that item: nothing above it can take it over.
    const under = draw({ ask: { id: 'A3' } });
    const inItem = under.root.findAll(each => each.props.slot === 'conversation.above-composer')[0]?.props.props;
    expect(inItem).toMatchObject({ item: 'A3' });
    expect(inItem.itemAtBox).toBeUndefined();
  });

  test('an item and a question may both tell the box what it answers: the open form counts first, and opening and folding it never takes the item off the box', () => {
    const client = fakeClient({});
    const props: PageProps = { client, daemonId: 'alpha', entries: [], session: ferretView('shared') };
    const asking = ferretView('shared', { state: { status: 'awaiting_question' } });
    const page = draw({ question: QUESTION, session: asking }, client);
    const slot = () => page.root.findAll(each => each.props.slot === 'conversation.above-composer')[0]?.props.props;
    const send = () => undefined;
    const about = [{ item: { id: 'a-1', title: 'Roses or ferns?' } }] as never;
    run(() => slot().itemAtBox({ title: 'Roses or ferns?', answer: { send, takes: () => false }, about }));
    const box0 = () => page.root.findAllByType(Composer)[0]?.props;
    expect(box0(), 'folded: the box is shut as before').toBeUndefined();
    openDrawer(page);
    const box = () => page.root.findByType(Composer).props;
    expect(box().answering, 'the open question is what the ferret waits on').toBe('Ship it?');
    expect(box().onFormSend).not.toBe(send);
    // Words beside an answer to the program's question are a plain message: they carry no item that happens to wait.
    expect(box().formLeaves?.('words beside an answer')).toBeUndefined();
    // And no item is lent the box while the form has it: the panel is told nothing to lend, so what is begun here is not sure for an item.
    expect(slot().itemAtBox).toBeUndefined();
    run(() => drawerLine(page).props.onClick());
    expect(typeof slot().itemAtBox, 'folded: the item may be lent the box again').toBe('function');
    expect(page.root.findAllByType(Composer), 'folded: the box is shut as before').toHaveLength(0);
    // The question is answered: what stands above the box is still the item, so the box answers it.
    run(() => page.update(<SessionChatPage {...props} />));
    expect(box().onFormSend).toBe(send);
    expect(box().answering).toBe('Roses or ferns?');
    // Under the item alone, words that are no answer go with the item.
    expect(box().formLeaves?.('words that are no answer')).toBeDefined();
  });

  test('while items wait, a command goes to the chat plain, and what is no answer goes with the items', () => {
    const page = draw();
    const slot = () => page.root.findAll(each => each.props.slot === 'conversation.above-composer')[0]?.props.props;
    const choices = [{ id: 'roses', label: 'Roses' }];
    const item = { id: 'A5', title: 'Roses or ferns?', questions: [{ question: 'Which first?', choices }] };
    const answer = { send: () => undefined, takes: (words: string) => words.length <= 10 };
    run(() => slot().itemAtBox({ title: item.title, answer, about: [{ item }] }));
    const leaves = (words: string, interrupt = false) =>
      page.root.findByType(Composer).props.formLeaves(words, interrupt);
    expect(leaves('the roses')).toBeUndefined();
    expect([referencesOf(leaves('/compact')), aboutOf(leaves('/compact'))]).toEqual([[], undefined]);
    expect([referencesOf(leaves('the roses, all')), aboutOf(leaves('the roses, all'))]).toEqual([
      ['A5'],
      { item, others: [] },
    ]);
    expect(aboutOf(leaves('the roses', true)), 'an interrupt is a message about it').toEqual({ item, others: [] });
    expect(aboutOf(leaves('/compact', true))).toBeUndefined();
    // Several wait: every one of them goes along, with files alone too.
    const other = { item: { id: 'A6', title: 'Which pot?', questions: [] }, needsPress: true };
    const onWords = () => undefined;
    run(() => slot().itemAtBox({ title: 'Roses or ferns?, Which pot?', about: [{ item }, other], onWords }));
    expect(page.root.findByType(Composer).props.onDraftChange, 'told when he writes').toBe(onWords);
    for (const words of ['the roses', ''])
      expect([referencesOf(leaves(words)), aboutOf(leaves(words))]).toEqual([['A5', 'A6'], { item, others: [other] }]);
    run(() => slot().itemAtBox(undefined));
    expect(page.root.findByType(Composer).props.onDraftChange).toBeUndefined();
    expect(page.root.findByType(Composer).props.formLeaves, 'nothing waits: a plain message').toBeUndefined();
    // The item's own page: a command under it is words, a long text a message about it.
    const under = draw({ ask: { id: 'A3', about: { item }, most: 10, answerForm: () => undefined } });
    const inItem = (words: string) => under.root.findByType(Composer).props.formLeaves(words);
    expect([inItem('/compact'), inItem('the roses')]).toEqual([undefined, undefined]);
    expect(aboutOf(inItem('the roses, all'))).toEqual({ item });
  });

  test('without an ask the composer is the ferret’s own chat box: no item draft, no prefix', () => {
    const page = draw();
    expect(page.root.findByType(Composer).props.draftSlot).toBeUndefined();
    expect(page.root.findByType(Composer).props.api).toBeUndefined();
  });

  test('caps transcript and composer with one measure so neither can disagree with the other', () => {
    for (const chatWidth of ['full', 'readable'] as const) {
      const page = draw({ chatWidth });
      const surface = page.root.find(node => node.props['data-chat-width'] !== undefined);
      expect(surface.props['data-chat-width']).toBe(chatWidth);
      // ONE surface holds both, which is what makes the two measures agree.
      expect(surface.findAllByType(Transcript)).toHaveLength(1);
      expect(surface.findAllByType(Composer)).toHaveLength(1);
    }
  });

  test('hands the transcript the reading position it was given, and none when there is none', () => {
    const readingPosition = { read: () => null, write: () => undefined };
    expect(draw({ readingPosition }).root.findByType(Transcript).props.readingPosition).toBe(readingPosition);
    expect(draw().root.findByType(Transcript).props.readingPosition).toBeUndefined();
  });

  test('a message still waiting to go into the ferret is left out of the Transcript', () => {
    const waiting = {
      id: 'send:w1',
      kind: 'ledger',
      text: 'saved for later',
      ledger: {
        sendId: 'w1',
        acceptedAt: '2026-11-04T11:00:00.000Z',
        message: 'saved for later',
        attachmentIds: [],
        fate: 'accepted',
        held: true,
      },
      placement: 'chronological',
    } as unknown as TranscriptEntry;
    expect(draw({ entries: [waiting] }).root.findByType(Transcript).props.entries).toEqual([]);
  });
});

/** The one line a pending question draws by default, and the press that opens it. */
const drawerLine = (page: ReturnType<typeof draw>) => page.root.findByProps({ className: 'fy-question-drawer-line' });
const openDrawer = (page: ReturnType<typeof draw>) => run(() => drawerLine(page).props.onClick());

describe('the question the ferret is asking', () => {
  test('is ONE collapsed line by default: no options, no Submit, and no message box (nothing lends it what it would answer)', () => {
    const page = draw({
      question: QUESTION,
      session: ferretView('shared', { state: { status: 'awaiting_question' } }),
    });

    const line = drawerLine(page);
    expect(line.type).toBe('button');
    expect(line.props['aria-expanded']).toBe(false);
    expect(page.root.findAllByProps({ id: line.props['aria-controls'] }).length).toBeGreaterThan(0);
    expect(textOf(line)).toContain('asked: Ship it?');
    expect(page.root.findAllByType(QuestionForm)).toHaveLength(0);
    expect(page.root.findAllByType(QuestionForm)).toHaveLength(0);
    expect(JSON.stringify(page.toJSON())).not.toContain('Submit answer');
    expect(page.root.findAllByType(Composer)).toHaveLength(0);
  });

  test('the message box opens with the form and goes with it: folded again, it is shut as before', () => {
    const page = draw({
      question: QUESTION,
      session: ferretView('shared', { state: { status: 'awaiting_question' } }),
    });
    openDrawer(page);
    expect(page.root.findAllByType(Composer)).toHaveLength(1);
    run(() => drawerLine(page).props.onClick());
    expect(page.root.findAllByType(Composer)).toHaveLength(0);
  });

  test('a click opens the very same form, Escape folds it again, and the one line is back', () => {
    const page = draw({
      question: QUESTION,
      session: ferretView('shared', { state: { status: 'awaiting_question' } }),
    });

    openDrawer(page);
    expect(drawerLine(page).props['aria-expanded']).toBe(true);
    expect(page.root.findAllByType(QuestionForm)).toHaveLength(1);
    expect(page.root.findAllByType('input').length).toBeGreaterThan(0);

    run(() =>
      page.root.findByProps({ 'data-question-drawer': 'question' }).props.onKeyDown({
        key: 'Escape',
        nativeEvent: { isComposing: false },
        stopPropagation() {},
      }),
    );
    expect(drawerLine(page).props['aria-expanded']).toBe(false);
    expect(page.root.findAllByType(QuestionForm)).toHaveLength(0);

    // The same button toggles it closed too.
    openDrawer(page);
    run(() => drawerLine(page).props.onClick());
    expect(page.root.findAllByType(QuestionForm)).toHaveLength(0);
  });

  test('a press on the only option of one question answers at once: no Submit, the box stays under the form', async () => {
    const answered: unknown[] = [];
    const client = fakeClient({
      [ANSWER]: call => {
        answered.push(call.body);
        return { ok: true };
      },
    });
    const page = draw(
      { question: QUESTION, session: ferretView('shared', { state: { status: 'awaiting_question' } }) },
      client,
    );
    openDrawer(page);
    // The form has stood still for half a second: an option under the finger a moment ago would only pick.
    skew += 600;
    expect(JSON.stringify(page.toJSON())).not.toContain('Submit answer');
    expect(page.root.findAllByType(Composer)).toHaveLength(1);
    await runUntil(
      () => page.root.findAllByType('input')[0]?.props.onClick(),
      () => answered.length === 1,
      'the answer to reach the daemon',
    );
    expect(answered).toEqual([
      { toolUseId: 'ask-1', labels: ['Yes'], answers: [{ kind: 'selection', labels: ['Yes'] }] },
    ]);
  });

  test('the box under a form of three questions wakes its arrow with nothing typed once every question is answered, and not before', () => {
    const three = {
      toolUseId: 'ask-3',
      questions: [1, 2, 3].map(n => ({
        question: `Question ${String(n)}?`,
        options: [{ label: 'Yes' }, { label: 'No' }],
        multiSelect: false,
      })),
    };
    const page = draw({
      question: three,
      session: ferretView('shared', { state: { status: 'awaiting_question' } }),
    });
    openDrawer(page);
    const press = (label: string) =>
      run(() =>
        page.root
          .findAllByType('button')
          .find(item => textOf(item) === label)
          ?.props.onClick(),
      );
    const fields = () => page.root.findByType(Composer).props.formFields;
    expect(fields()).toBe('empty');
    for (const next of ['Next', 'Next']) {
      run(() => page.root.findAllByType('input')[0]?.props.onChange());
      press(next);
    }
    // Two of three picked: still grey.
    expect(fields()).toBe('empty');
    run(() => page.root.findAllByType('input')[1]?.props.onChange());
    expect(fields()).toBe('filled');
    expect(typeof page.root.findByType(Composer).props.onFormSend).toBe('function');
    expect(JSON.stringify(page.toJSON())).not.toContain('Submit answers');
  });

  test('one question with one marked pick and an empty box: the real box wakes its arrow, and not before the pick is marked', () => {
    const page = draw({
      question: QUESTION,
      session: ferretView('shared', { state: { status: 'awaiting_question' } }),
    });
    openDrawer(page);
    const fields = () => page.root.findByType(Composer).props.formFields;
    expect(fields()).toBe('empty');
    run(() => page.root.findAllByType('input')[0]?.props.onChange());
    expect(fields()).toBe('filled');
    expect(typeof page.root.findByType(Composer).props.onFormSend).toBe('function');
  });

  test('mounts the structured form above the message box and answers through the daemon, then refreshes', async () => {
    const answered: unknown[] = [];
    const client = fakeClient({
      [ANSWER]: call => {
        answered.push([call.params['ferretId'], call.body, call.headers]);
        return { ok: true };
      },
    });
    let refreshed = 0;
    const page = draw(
      {
        onRefresh: () => (refreshed += 1),
        question: QUESTION,
        session: ferretView('shared', { state: { status: 'awaiting_question' } }),
      },
      client,
    );

    openDrawer(page);
    expect(page.root.findAllByType(QuestionForm)).toHaveLength(1);
    expect(page.root.findAllByType(Composer)).toHaveLength(1);
    expect(page.root.findAllByProps({ 'data-question-unavailable': '' })).toHaveLength(0);
    const form = page.root.findByType(QuestionForm);
    expect(form.props.daemon).toBe('alpha');
    expect(form.props.ferretId).toBe('shared');
    await form.props.api.answer(
      'shared',
      'ask-1',
      ['Yes'],
      undefined,
      undefined,
      [{ kind: 'selection', labels: ['Yes'] }],
      'answer-1',
    );

    expect(answered).toEqual([
      [
        'shared',
        { toolUseId: 'ask-1', labels: ['Yes'], answers: [{ kind: 'selection', labels: ['Yes'] }] },
        { 'x-fy-request-id': 'answer-1' },
      ],
    ]);
    expect(refreshed).toBe(1);
  });

  test('under an agenda item no question form is drawn: the item has the question as its own card and its box answers the item, one box and no second Submit', () => {
    for (const embedded of [true, false]) {
      const page = draw({
        ask: { id: 'A6' },
        embedded,
        question: QUESTION,
        session: ferretView('shared', { state: { status: 'awaiting_question' } }),
      });
      expect(page.root.findAllByType(QuestionForm)).toHaveLength(0);
      expect(JSON.stringify(page.toJSON())).not.toContain('Submit answer');
      expect(page.root.findAllByType(Composer)).toHaveLength(1);
    }
  });

  test('a form card’s Send, pressed for real, answers the form and sends no chat message, even while the ferret waits on its question', async () => {
    const sent: unknown[] = [];
    let replied = 0;
    let answered = 0;
    const client = fakeClient({
      'POST /v1/ferrets/:ferretId/send': call => {
        sent.push(call.body);
        return { sendId: 's1', disposition: 'delivered' };
      },
    });
    const page = draw(
      {
        ask: {
          id: 'A6',
          answerForm: () => (answered += 1),
          formChanges: 3,
          onReplied: () => {
            replied += 1;
          },
        },
        embedded: true,
        question: QUESTION,
        session: ferretView('shared', { state: { status: 'awaiting_question' } }),
      },
      client,
    );

    expect(page.root.findByType(Composer).props.clearErrorOn).toBe(3);
    // Nothing written yet: Send is dim, as in the chat, and a press does nothing.
    const send = () => page.root.findAll(node => node.type === 'button' && node.props['data-composer-send'] === '')[0];
    expect(send()?.props.disabled).toBe(true);
    await runAsync(async () => page.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    expect(answered).toBe(0);
    typeWords(page, 'January');
    expect(send()?.props.disabled).toBe(false);
    await runAsync(async () => page.root.findByType('form').props.onSubmit({ preventDefault() {} }));

    expect(answered).toBe(1);
    expect(sent).toEqual([]);
    // A form's Send is an answer, not a reply: the Inbox is told nothing.
    expect(replied).toBe(0);
  });

  test('a Send pressed on form A6 answers A6 only, even when the page moves to form A7 of the same ferret before it ends', async () => {
    const answeredOn: string[] = [];
    const base: Partial<PageProps> = {
      embedded: true,
      question: QUESTION,
      session: ferretView('shared', { state: { status: 'awaiting_question' } }),
    };
    const props = (id: string): PageProps => ({
      client: fakeClient({}),
      daemonId: 'alpha',
      entries: [],
      ...base,
      ask: { id, answerForm: () => void answeredOn.push(id) },
      session: base.session as PageProps['session'],
    });
    let release: () => void = () => undefined;
    clearGate.current = new Promise<undefined>(resolve => {
      release = () => resolve(undefined);
    });
    try {
      const page = draw(props('A6'));
      typeWords(page, 'January');
      // The press happens while the shared draft's clear is still out; then the owner opens the next item of the same ferret.
      // (The press is its own act, not part of an async one: an update inside an open async act waits for it to end.)
      let pressed: Promise<void> = Promise.resolve();
      run(() => {
        pressed = page.root.findByType('form').props.onSubmit({ preventDefault() {} });
      });
      run(() => page.update(<SessionChatPage {...props('A7')} />));
      release();
      await runAsync(async () => await pressed);
    } finally {
      clearGate.current = undefined;
    }

    expect(answeredOn).toEqual(['A6']);
  });

  test('without a form the item’s reply box is still a reply to the item', () => {
    const page = draw({ ask: { id: 'A6' }, embedded: true });
    expect(page.root.findByType(Composer).props.onFormSend).toBeUndefined();
  });

  test('a waiting status with no validated question is damaged evidence: no form, no composer, and no invented answer', () => {
    const page = draw({ question: null, session: ferretView('shared', { state: { status: 'awaiting_question' } }) });
    // One line first; it opens to the recovery sentence.
    expect(drawerLine(page).props['aria-expanded']).toBe(false);
    expect(textOf(drawerLine(page))).toContain('has a question');
    expect(page.root.findAllByProps({ 'data-question-unavailable': '' })).toHaveLength(0);
    openDrawer(page);
    expect(page.root.findAllByProps({ 'data-question-unavailable': '' }).length).toBeGreaterThan(0);
    expect(page.root.findAllByType(QuestionForm)).toHaveLength(0);
    expect(page.root.findAllByType(Composer)).toHaveLength(0);
  });

  test('a finished ferret draws no question, whatever was last read', () => {
    const page = draw({ question: QUESTION, session: ferretView('shared', { state: { status: 'stopped' } }) });
    expect(page.root.findAllByType(QuestionForm)).toHaveLength(0);
    expect(page.root.findByType(Composer).props.disabled).toBe(true);
  });
});

describe('a choice pressed in the chat’s question card', () => {
  const asked = (callId: string | undefined, question = 'Ship it?'): TranscriptEntry => ({
    id: `asked-${callId ?? 'none'}`,
    kind: 'tool',
    text: 'asked',
    tools: [
      {
        key: `call-${callId ?? 'none'}`,
        ...(callId === undefined ? {} : { callId }),
        use: {
          name: 'AskUserQuestion',
          input: { questions: [{ question, options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false }] },
        },
      },
    ],
  });
  const waiting: Partial<PageProps> = {
    question: QUESTION,
    session: ferretView('shared', { state: { status: 'awaiting_question' } }),
  };
  const choices = (page: ReturnType<typeof draw>) =>
    page.root.findAll(node => node.type === 'button' && node.props.className === 'fy-question-card-choice');
  const answers = (calls: unknown[]) =>
    fakeClient({
      [ANSWER]: call => {
        calls.push(call.body);
        return { ok: true };
      },
    });

  test('opens Answer and answers at once where the box answers: one question, one choice', async () => {
    const sent: unknown[] = [];
    const page = draw({ ...waiting, entries: [asked('ask-1')] }, answers(sent));
    expect(page.root.findAllByType(QuestionForm)).toHaveLength(0);
    expect(choices(page).map(choice => textOf(choice))).toEqual(['Yes', 'No']);
    expect(choices(page)[1]?.props['aria-label']).toContain('Pick No');
    // The words say what the press does: here it answers.
    expect(choices(page)[1]?.props['aria-label']).toContain('Sends your answer now.');
    expect(choices(page)[1]?.props['aria-label']).not.toContain('nothing is sent yet');
    // A card that came in under the finger takes no answering press: it only picks.
    run(() => choices(page)[1]?.props.onClick());
    await runUntil(
      () => undefined,
      () => true,
      'a moment',
    );
    expect(sent, 'a press on a card that has not stood still for half a second sends nothing').toHaveLength(0);
    // The card has stood still now: the same press answers.
    skew += 600;
    run(() => choices(page)[1]?.props.onClick());
    expect(drawerLine(page).props['aria-expanded']).toBe(true);
    // The press is the answer: no Submit, no Other of its own, and what was pressed went, once.
    await runUntil(
      () => undefined,
      () => sent.length === 1,
      'the answer to reach the daemon',
    );
    expect(sent).toEqual([{ toolUseId: 'ask-1', labels: ['No'], answers: [{ kind: 'selection', labels: ['No'] }] }]);
  });

  test('is a plain list when this card is not the pending question, the device cannot control it, or the words differ', () => {
    const older = draw({ ...waiting, entries: [asked('ask-0')] });
    expect(choices(older)).toHaveLength(0);
    expect(JSON.stringify(older.toJSON())).not.toContain('Use Answer below');

    const noControl = draw({ ...waiting, canControl: false, entries: [asked('ask-1')] });
    expect(choices(noControl)).toHaveLength(0);
    expect(JSON.stringify(noControl.toJSON())).not.toContain('Use Answer below');

    const unknown = draw({ ...waiting, entries: [asked(undefined)] });
    expect(choices(unknown)).toHaveLength(0);

    // The pending question's id, but not its words: never picked for a question it cannot name; the card says where to answer.
    const reworded = draw({ ...waiting, entries: [asked('ask-1', 'Ship it today?')] });
    expect(choices(reworded)).toHaveLength(0);
    expect(textOf(reworded.root.findByProps({ className: 'fy-question-card-hint' }))).toBe('Use Answer below.');
  });

  test('an answered card, or one with no question pending, is a plain list', () => {
    const none = draw({ entries: [asked('ask-1')] });
    expect(choices(none)).toHaveLength(0);
  });
});

describe('a choice pressed in the card of a question Claude’s pane showed', () => {
  // Claude’s open question is stored as `pane:<hash>:<time>`; its call (toolu_…) lands in the transcript later.
  const PANE = {
    toolUseId: 'pane:abc123:1',
    questions: [
      { question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false },
      { question: 'When?', options: [{ label: 'Now' }, { label: 'Later' }], multiSelect: false },
    ],
  };
  const call = (
    callId: string,
    questions: string[],
    answered = false,
    firstLabels: string[] = ['Yes', 'No'],
  ): TranscriptEntry => ({
    id: `e-${callId}`,
    kind: 'tool',
    text: 'asked',
    tools: [
      {
        key: `k-${callId}`,
        callId,
        use: {
          name: 'AskUserQuestion',
          input: {
            questions: questions.map((question, index) => ({
              question,
              options: (index === 0 ? firstLabels : ['Now', 'Later']).map(label => ({ label })),
            })),
          },
        },
        ...(answered ? { result: { text: `"${questions[0]}"="Yes"` } } : {}),
      },
    ],
  });
  const waiting = { question: PANE, session: ferretView('shared', { state: { status: 'awaiting_question' } }) };
  const choices = (page: ReturnType<typeof draw>) =>
    page.root.findAll(node => node.type === 'button' && node.props.className === 'fy-question-card-choice');
  const sends = (calls: unknown[]) =>
    fakeClient({
      [ANSWER]: call => {
        calls.push(call.body);
        return { ok: true };
      },
    });
  const pickedIn = (page: ReturnType<typeof draw>) =>
    page.root.findAllByType('input').map(input => input.props.checked);

  test('the newest open call is the card: pressing picks in the form and sends nothing; an older card with the same words is a plain list', () => {
    const sent: unknown[] = [];
    const page = draw(
      { ...waiting, entries: [call('toolu_old', ['Ship it?', 'When?']), call('toolu_new', ['Ship it?', 'When?'])] },
      sends(sent),
    );
    expect(choices(page)).toHaveLength(4);
    expect(choices(page).map(choice => textOf(choice))).toEqual(['Yes', 'No', 'Now', 'Later']);
    expect(page.root.findAllByProps({ className: 'fy-question-card' })).toHaveLength(2);
    run(() => choices(page)[1]?.props.onClick());
    expect(drawerLine(page).props['aria-expanded']).toBe(true);
    expect(pickedIn(page)).toEqual([false, true, false]);
    // The second question of the same card steps the form to it.
    run(() => choices(page)[2]?.props.onClick());
    expect(pickedIn(page)).toEqual([true, false, false]);
    expect(sent).toEqual([]);
  });

  test('no card is pressable when the newest call is answered, another one, or the words differ', () => {
    for (const entries of [
      [call('toolu_new', ['Ship it?', 'When?'], true)],
      [call('toolu_new', ['Ship it?', 'When?']), call('toolu_next', ['Something else?'])],
      [call('toolu_new', ['Deploy it?', 'When?'])],
    ])
      expect(choices(draw({ ...waiting, entries }))).toHaveLength(0);
  });

  test('a choice whose label the form does not hold stays a plain list, and the card says where to answer', () => {
    const page = draw({ ...waiting, entries: [call('toolu_new', ['Ship it?', 'When?'], false, ['Yes', 'Nope'])] });
    expect(choices(page).map(choice => textOf(choice))).toEqual(['Yes', 'Now', 'Later']);
    expect(textOf(page.root.findByProps({ className: 'fy-question-card-hint' }))).toBe('Use Answer below.');
  });
});

describe('the issue line', () => {
  test('renders the refresh error verbatim and never as a second live region', () => {
    const page = draw({ refreshError: 'Conversation issue: the daemon did not answer.' });
    const painted = JSON.stringify(page.toJSON());
    expect(painted).toContain('Conversation issue: the daemon did not answer.');
    expect(painted).not.toContain('Conversation issue: Conversation issue:');
    const statuses = page.root
      .findAllByProps({ role: 'status' })
      .filter(node => textOf(node).includes('daemon did not answer'));
    expect(statuses).toHaveLength(0);
  });

  test('keeps a refresh error to one line, with the whole sentence one tap away', () => {
    const page = draw({ refreshError: 'Conversation issue: the daemon did not answer.' });
    const issue = page.root.findByProps({ 'data-session-issue': '' });
    expect(issue.type).toBe('details');
    expect(textOf(issue)).toBe('Conversation issue: the daemon did not answer.');
    expect(issue.findByType('summary').props.className).toContain('truncate');
  });

  test('shows an unprovable transcript as its own notice, with Check again', () => {
    let refreshed = 0;
    const page = draw({
      onRefresh: () => (refreshed += 1),
      transcriptUnbound: true,
    });
    expect(page.root.findAllByType(TranscriptUnboundNotice)).toHaveLength(1);
    run(() => page.root.findByType(TranscriptUnboundNotice).props.onCheckAgain());
    expect(refreshed).toBe(1);
  });

  test('says a separate session failure INSIDE the unprovable-transcript notice, never instead of it and never as a second line', () => {
    const page = draw({
      refreshError: 'Conversation issue: Session: permission denied',
      session: unreadChatSession('shared'),
      transcriptUnbound: true,
    });
    expect(page.root.findAllByType(TranscriptUnboundNotice)).toHaveLength(1);
    expect(page.root.findByType(TranscriptUnboundNotice).props.issue).toBe(
      'Conversation issue: Session: permission denied',
    );
    const issue = page.root.findAllByProps({ 'data-session-issue': '' });
    expect(issue).toHaveLength(1);
    expect(textOf(issue[0] as ReactTestInstance)).toBe('Conversation issue: Session: permission denied');
    expect(issue[0]?.parent?.type).not.toBe('section');
  });

  test('disables the composer, and says why, for a ferret that was never read', () => {
    const page = draw({
      refreshError: 'Conversation issue: Session: permission denied',
      session: unreadChatSession('shared'),
    });
    expect(page.root.findByType(Composer).props.disabled).toBe(true);
    expect(textOf(page.root.findByProps({ 'data-composer-unread': '' }))).toContain('could not be read');
  });

  test('tells an agenda item nothing about the box while the ferret is being opened, then the truth of the first read', () => {
    const told: boolean[] = [];
    const ask = { id: 'A6', onUsable: (usable: boolean) => void told.push(usable) };
    const base = { client: fakeClient({}), daemonId: 'alpha', entries: [], ask };
    const unread = unreadChatSession('shared');
    const page = render(<SessionChatPage {...base} opening session={unread} />);
    mounted.push(page);
    expect(page.root.findByType(Composer).props.disabled).toBe(true);
    expect(page.root.findByType(Composer).props.placeholder).toBe('Opening this ferret…');
    expect(page.root.findAllByProps({ 'data-composer-unread': '' })).toHaveLength(0);
    expect(told).toEqual([]);

    run(() => page.update(<SessionChatPage {...base} session={ferretView('shared')} />));
    expect(told).toEqual([true]);

    // A first read that really failed says so, to the reader and to the item.
    const failed = render(
      <SessionChatPage {...base} refreshError="Conversation issue: Session: no" session={unread} />,
    );
    mounted.push(failed);
    expect(told).toEqual([true, false]);
    expect(failed.root.findAllByProps({ 'data-composer-unread': '' })).toHaveLength(1);
  });

  test.each(['stopped', 'completed', 'failed'] as const)(
    'keeps the box of an item open while its ferret is %s, and shuts the box of the ferret’s own chat',
    status => {
      const told: boolean[] = [];
      const session = ferretView('shared', { state: { status } });
      const page = draw({ ask: { id: 'A6', onUsable: (usable: boolean) => void told.push(usable) }, session });
      expect(told).toEqual([true]);
      expect(page.root.findByType(Composer).props.disabled).toBe(false);
      expect(page.root.findByType(Composer).props.placeholder).toBe('Answer this item');
      // Resume stands in the header there.
      expect(draw({ session }).root.findByType(Composer).props.disabled).toBe(true);
    },
  );

  test('an item of a stopped ferret sends as one of a running ferret does: the answer by the item, other words as a message about it', () => {
    const answered: string[] = [];
    const session = ferretView('shared', { state: { status: 'stopped' } });
    const page = draw({
      ask: { id: 'A6', answersGoTo: 'ferret', answerForm: () => void answered.push('A6') },
      session,
    });
    run(() => page.root.findByType(Composer).props.onFormSend());
    expect(answered).toEqual(['A6']);
    // Only a press answers this one: its words go to the ferret, with the item's own reference.
    const words = draw({ ask: { id: 'A6', answersGoTo: 'ferret' }, session });
    expect(words.root.findByType(Composer).props.onFormSend).toBeUndefined();
    expect(words.root.findByType(Composer).props.api).toBeDefined();
  });

  test('lends a place beside that line for who has the item’s task now: only for a ferret that does not run, and an item about a task', () => {
    const base = { client: fakeClient({}), daemonId: 'alpha', entries: [] };
    const at = (status: 'stopped' | 'running') => ferretView('shared', { state: { status } });
    const lent = (ask: { id: string; tasks?: readonly string[] } | undefined, status: 'stopped' | 'running') => {
      const page = render(<SessionChatPage {...base} {...(ask === undefined ? {} : { ask })} session={at(status)} />);
      mounted.push(page);
      return page.root
        .findAllByType(PanelSlot)
        .flatMap(slot => (slot.props.slot === CONVERSATION_RESTING_SLOT ? [slot.props] : []));
    };
    for (const tasks of [['F3'], ['F3', 'F4']]) {
      expect(lent({ id: 'A6', tasks }, 'stopped')).toMatchObject([{ props: { tasks }, subject: 'shared' }]);
      expect(lent({ id: 'A6', tasks }, 'running')).toEqual([]);
    }
    expect(lent({ id: 'A6', tasks: [] }, 'stopped')).toEqual([]);
    expect(lent({ id: 'A6' }, 'stopped')).toEqual([]);
    expect(lent(undefined, 'stopped')).toEqual([]);
  });

  test('over the item of a plan the chat says only that its ferret does not run: what starts it is said in that place', () => {
    const page = render(
      <SessionChatPage
        ask={{ id: 'A6', tasks: ['F3'], yes: true, answersGoTo: 'plugin' }}
        client={fakeClient({})}
        daemonId="alpha"
        entries={[]}
        session={ferretView('shared', { config: { teammate: 'nova' }, state: { status: 'stopped' } })}
      />,
    );
    mounted.push(page);
    const line = page.root.find(
      node => typeof node.type === 'string' && node.props['data-ask-ferret-ended'] !== undefined,
    );
    expect(textOf(line)).toBe('Nova is stopped.');
    const place = page.root.findAllByType(PanelSlot).find(slot => slot.props.slot === CONVERSATION_RESTING_SLOT);
    expect(place?.props.props).toEqual({ tasks: ['F3'], yes: true });
  });

  test('a ferret that was read, ended, and was then deleted under an open item: no word that sending starts it, only that nothing can be sent', () => {
    const base = {
      client: fakeClient({}),
      daemonId: 'alpha',
      entries: [],
      ask: { id: 'A6', tasks: ['F3'] },
      session: ferretView('shared', { state: { status: 'stopped' } }),
    };
    const page = render(<SessionChatPage {...base} />);
    mounted.push(page);
    const lines = (name: string): string[] =>
      page.root.findAll(node => typeof node.type === 'string' && node.props[name] !== undefined).map(textOf);
    expect([lines('data-ask-ferret-ended').length, lines('data-composer-unread').length]).toEqual([1, 0]);
    run(() => page.update(<SessionChatPage {...base} deleted />));
    expect(lines('data-ask-ferret-ended')).toEqual([]);
    expect(lines('data-composer-unread')).toEqual(['This ferret was deleted, so nothing can be sent to it.']);
    expect(page.root.findAllByType(PanelSlot).some(slot => slot.props.slot === CONVERSATION_RESTING_SLOT)).toBe(false);
  });

  test('says over the box of an item what Send does with a ferret that is not running, and nowhere else', () => {
    const base = { client: fakeClient({}), daemonId: 'alpha', entries: [], ask: { id: 'A6' } };
    const at = (status: 'completed' | 'stopped' | 'starting' | 'running') =>
      ferretView('shared', { config: { teammate: 'nova' }, state: { status } });
    const said = (page: ReturnType<typeof render>): string =>
      page.root
        .findAll(node => typeof node.type === 'string' && node.props['data-ask-ferret-ended'] !== undefined)
        .map(textOf)
        .join('|');
    const page = render(<SessionChatPage {...base} session={at('completed')} />);
    mounted.push(page);
    const now = (props: Partial<Parameters<typeof SessionChatPage>[0]>): string => {
      run(() => page.update(<SessionChatPage {...base} session={at('stopped')} {...props} />));
      return said(page);
    };
    expect(said(page)).toBe('Nova has finished. What you send starts it again.');
    expect(now({})).toBe('Nova is stopped. What you send starts it again.');
    expect(now({ session: at('starting') })).toBe('Starting Nova. What you send goes to it once it runs.');
    // It could not start: the machine's own reason, and that the next words try again (an answer already taken left the box empty).
    const failed = (why?: string) => ({ ...at('stopped'), notStarted: why === undefined ? {} : { why } });
    expect(now({ session: failed('its login has ended.') })).toBe(
      'Nova could not start: its login has ended. What you send tries to start it again.',
    );
    expect(now({ session: failed() })).toBe('Nova could not start. What you send tries to start it again.');
    // An answer that goes to a part of the program starts no ferret, so none is promised; a plain message there still does.
    const answerForm = () => undefined;
    expect(now({ ask: { id: 'A6', answersGoTo: 'plugin', answerForm } })).toBe('Nova is stopped.');
    expect(now({ ask: { id: 'A6', answersGoTo: 'plugin' } })).toBe('Nova is stopped. What you send starts it again.');
    expect(now({ ask: { id: 'A6', answersGoTo: 'ferret', answerForm } })).toBe(
      'Nova is stopped. What you send starts it again.',
    );
    // Running again: the line goes.
    expect(now({ session: at('running') })).toBe('');
    // Under a CLOSED item the box is a reply to the ferret, by its name.
    expect(now({ ask: { id: 'A6', closed: true }, session: at('running') })).toBe('');
    expect(page.root.findByType(Composer).props.placeholder).toBe('Reply to Nova…');
    // A device that may only look sends nothing, and the ferret's own page says its state in the header.
    expect(now({ canControl: false })).toBe('');
    expect(page.root.findByType(Composer).props.disabled).toBe(true);
    expect(now({ ask: undefined })).toBe('');
    expect(page.root.findByType(Composer).props.placeholder).toBeUndefined();
  });

  test('a ferret that could not start says why over its empty chat; one that moved away, or simply stopped, does not', async () => {
    const stopped = ferretView('shared', { state: { status: 'stopped' } });
    const said = (page: ReturnType<typeof render>) => page.root.findAllByProps({ 'data-not-started': '' }).map(textOf);
    const session = { ...stopped, notStarted: { why: 'the shed is locked' } };
    const failed = draw({ session });
    await runAsync(async () => undefined);
    expect(said(failed)).toEqual(['It did not start.The shed is locked.']);
    expect(said(draw({ session: stopped }))).toEqual([]);
    const movedTo = { daemonId: 'beta', ferretId: 'f2', machine: 'Beta' };
    expect(said(draw({ session: { ...session, movedTo } }))).toEqual([]);
  });

  test('looks for a first message that was not sent on the ferret’s own page only, not under an item, nor once it is deleted or moved', () => {
    const stopped = ferretView('shared', { state: { status: 'stopped' } });
    const notices = (page: ReturnType<typeof render>) => page.root.findAllByType(NotSentNotice);
    const [own] = notices(draw({ session: { ...stopped, helper: true } }));
    expect(own?.props).toMatchObject({ ferret: 'shared', helper: true, canControl: true });
    const movedTo = { daemonId: 'beta', ferretId: 'f2', machine: 'Beta' };
    expect(notices(draw({ session: { ...stopped, movedTo } }))).toEqual([]);
    expect(notices(draw({ session: stopped, deleted: true }))).toEqual([]);
    expect(notices(draw({ session: stopped, ask: { id: 'A6' } }))).toEqual([]);
  });

  test('leaves the composer on, with no such note, for a ferret that was read', () => {
    const page = draw();
    expect(page.root.findByType(Composer).props.disabled).toBe(false);
    expect(page.root.findAllByProps({ 'data-composer-unread': '' })).toHaveLength(0);
  });
});

describe('a ferret that moves to another machine while its chat is open', () => {
  test('keeps the Options menu mounted and hidden, so the Move dialog it opened keeps its receipt', () => {
    const base = { client: fakeClient({}), daemonId: 'alpha', entries: [] };
    const session = ferretView('shared');
    const page = render(<SessionChatPage {...base} session={session} />);
    mounted.push(page);
    expect(page.root.findByType(ModesMenu).props.moved).toBe(false);

    const movedTo = { daemonId: `fy_daemon_${'B'.repeat(43)}`, ferretId: 'g9', machine: 'Example computer' };
    run(() => page.update(<SessionChatPage {...base} session={{ ...session, movedTo }} />));

    expect(page.root.findByType(ModesMenu).props.moved).toBe(true);
  });
});

describe('whose turn it is', () => {
  test("the daemon's working turn spins the transcript and the composer, from the turn's start", () => {
    const turn = '2026-10-16T08:00:00.000Z';
    const page = draw({ session: ferretView('shared', { state: { turnState: 'working', turnStateAt: turn } }) });
    expect(page.root.findByType(Transcript).props.busy).toBe(true);
    expect(page.root.findByType(Composer).props.busy).toBe(true);
    expect(page.root.findByType(LiveActivityLine).props.turnStartedAt).toBe(turn);
  });

  test('the work line stands at the box, in the dock\'s work place, and only while the head says "Working"', () => {
    const working = draw({
      session: ferretView('shared', { state: { turnState: 'working', turnStateAt: '2026-10-16T08:00:00.000Z' } }),
    });
    const place = working.root.findByProps({ 'data-dock-place': 'work' });
    expect(place.findAllByType(LiveActivityLine)).toHaveLength(1);
    // The transcript draws no second copy of it.
    expect(working.root.findByType(Transcript).findAllByType(LiveActivityLine)).toHaveLength(0);
    for (const turnState of ['your-turn', 'needs-input'] as const) {
      const quiet = draw({ session: ferretView('shared', { state: { turnState } }) });
      expect(quiet.root.findAllByType(LiveActivityLine)).toHaveLength(0);
      // The place itself stays, empty: CSS takes no height for it.
      expect(quiet.root.findByProps({ 'data-dock-place': 'work' }).children).toHaveLength(0);
    }
  });

  for (const turnState of ['your-turn', 'needs-input'] as const) {
    test(`the daemon's ${turnState} stops the spinner at once and gives no turn start`, () => {
      const page = draw({
        session: ferretView('shared', { state: { turnState, turnStateAt: '2026-10-16T08:00:00.000Z' } }),
      });
      expect(page.root.findByType(Transcript).props.busy).toBe(false);
      expect(page.root.findByType(Composer).props.busy).toBe(false);
      expect(page.root.findAllByType(LiveActivityLine)).toHaveLength(0);
    });
  }

  test('hands the transcript the latest live sample the feed published', () => {
    const hub = createLiveActivityHub<FerretLiveActivity>();
    const page = draw({
      liveActivity: hub,
      session: ferretView('shared', { state: { turnState: 'working', turnStateAt: '2026-10-16T08:00:00.000Z' } }),
    });
    expect(page.root.findByType(Transcript).props.live).toBeNull();
    const sample = {
      sessionId: 'shared',
      at: '2026-10-16T08:00:05.000Z',
      turnStartedAt: '2026-10-16T08:00:00.000Z',
      inputTokens: 48_000,
    } as FerretLiveActivity;
    run(() => hub.publish(sample));
    expect(page.root.findByType(Transcript).props.live).toEqual(sample);
  });
});

describe('the activity line, from the pane', () => {
  const SNAPSHOT = 'GET /v1/ferrets/:ferretId/snapshot';
  const FRAME = ['some earlier output', '✽ Pontificating… (42s · ↓ 3.1k tokens · esc to interrupt)', '> '].join('\n');
  const working = () =>
    ferretView('shared', { state: { turnState: 'working', turnStateAt: '2026-10-16T08:00:00.000Z' } });
  const settle = (): Promise<void> => clock.wait(20);

  test('reads the visible pane through Terminals’ snapshot route while the ferret works, and hands the line what it said', async () => {
    const client = fakeClient({ [SNAPSHOT]: () => FRAME });
    const page = draw({ session: working() }, client);
    await settle();

    expect(client.callsTo(SNAPSHOT)[0]?.params).toEqual({ ferretId: 'shared' });
    // The visible screen, captured now: not the whole scrollback, not the stored final frame.
    expect(client.callsTo(SNAPSHOT)[0]?.query).toEqual({ live: 'true', scope: 'screen' });
    expect(page.root.findByType(LiveActivityLine).props.activity).toEqual({
      harness: 'claude',
      verb: 'Pontificating…',
      elapsed: '42s',
      tokens: '↓ 3.1k tokens',
    });
  });

  test('says less, and no error, when the pane cannot be read', async () => {
    const client = fakeClient({
      [SNAPSHOT]: () => {
        throw new Error('the terminal would not answer');
      },
    });
    const page = draw({ session: working() }, client);
    await settle();

    expect(client.callsTo(SNAPSHOT).length).toBeGreaterThan(0);
    expect(page.root.findByType(LiveActivityLine).props.activity).toBeNull();
    expect(page.root.findByType(Transcript).props.busy).toBe(true);
  });

  test('reads nothing for a ferret that is not working, and nothing under an agenda item', async () => {
    const idle = fakeClient({ [SNAPSHOT]: () => FRAME });
    draw({ session: ferretView('shared', { state: { turnState: 'your-turn' } }) }, idle);
    const embedded = fakeClient({ [SNAPSHOT]: () => FRAME });
    draw({ embedded: true, session: working() }, embedded);
    await settle();

    expect(idle.callsTo(SNAPSHOT)).toHaveLength(0);
    expect(embedded.callsTo(SNAPSHOT)).toHaveLength(0);
  });
});

describe('search within the conversation', () => {
  const searchPort = {
    search: async () => ({ v: 1 as const, ferret: 'shared', query: 'x', file: 'f', matches: [], truncated: false }),
    reach: async () => true,
  };
  const searchBars = (root: ReactTestInstance): number => root.findAll(node => node.type === 'search').length;
  const controlF = (init: KeyboardEventInit = { ctrlKey: true }): void =>
    run(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', cancelable: true, ...init }));
    });

  test('opens on Ctrl-F and Cmd-F in the chat, and leaves other shortcuts to the browser', () => {
    const view = draw({ conversationSearch: searchPort as never });
    controlF({ ctrlKey: true, shiftKey: true });
    controlF({ altKey: true, metaKey: true });
    expect(searchBars(view.root)).toBe(0);
    controlF({ metaKey: true });
    expect(searchBars(view.root)).toBe(1);
    controlF({ ctrlKey: true });
    expect(searchBars(view.root)).toBe(1);
  });

  test('leaves Ctrl-F to the browser when focus is in another pane', () => {
    const view = draw({ conversationSearch: searchPort as never });
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    elsewhere.focus();
    try {
      controlF();
      expect(searchBars(view.root)).toBe(0);
    } finally {
      elsewhere.remove();
    }
  });

  test('offers no search where the host has none', () => {
    const view = draw();
    controlF();
    expect(searchBars(view.root)).toBe(0);
  });
});

describe('the ferret’s harness reaches the composer', () => {
  // The plain textarea: the live editor has its own suites.
  beforeEach(() => writeMdComposePref('off'));
  afterEach(() => writeMdComposePref('on'));

  const SKILL_ROUTE = 'GET /v1/ferrets/:ferretId/references';
  const skillsClient = () =>
    fakeClient(
      {
        [SKILL_ROUTE]: call => ({
          ferret: call.params.ferretId,
          prefix: call.query.prefix,
          provided: true,
          entries: [{ token: 'summary', label: '', detail: 'Give a fast recap' }],
        }),
      },
      'alpha',
    );

  /** The page inside the half's client context, which is where its composer reads the ferret's skills. */
  const drawWith = (session: PageProps['session'], client: FakeClient) => {
    const page = render(
      withClient(<SessionChatPage client={client} daemonId="alpha" entries={[]} session={session} />, client),
    );
    mounted.push(page);
    return page;
  };

  /** Types `/summary` in the page's own composer and reads the menu's header and footer: what Enter would insert. */
  const menuOffered = async (page: ReturnType<typeof draw>): Promise<string> => {
    await runAsync(async () => {
      page.root
        .findByType('textarea')
        .props.onChange({ currentTarget: { value: '/summary', selectionStart: 8, selectionEnd: 8 } });
    });
    // The skills read is asynchronous: wait for the menu (up to ~2 s) rather than one fixed tick, which a slow CI runner misses.
    for (let tries = 0; tries < 100; tries += 1) {
      if (page.root.findAllByProps({ className: 'fy-ac-foot' }).length > 0) break;
      await clock.wait(20);
    }
    return textOf(page.root.findByProps({ className: 'fy-ac-foot' }));
  };

  test('a Codex ferret’s picked skill inserts $name', async () => {
    const page = drawWith(ferretView('shared', { config: { harness: 'codex' } }), skillsClient());
    expect(page.root.findByType(Composer).props.harness).toBe('codex');
    expect(await menuOffered(page)).toBe('↵ inserts $summary · ⇥ complete · esc');
  });

  test('a Claude ferret’s picked skill inserts /name', async () => {
    const page = drawWith(ferretView('shared', { config: { harness: 'claude' } }), skillsClient());
    expect(page.root.findByType(Composer).props.harness).toBe('claude');
    expect(await menuOffered(page)).toBe('↵ inserts /summary · ⇥ complete · esc');
  });

  test('a ferret the chat could not read names no harness, so the menu offers what every harness accepts', () => {
    const page = draw({ session: unreadChatSession('shared') });
    expect(page.root.findByType(Composer).props.harness).toBeUndefined();
  });
});

describe('a ferret with no terminal pane (dsh, on the ACP runner)', () => {
  const SNAPSHOT = 'GET /v1/ferrets/:ferretId/snapshot';
  const settle = (): Promise<void> => clock.wait(20);
  const acpWorking = () => ({
    ...ferretView('shared', { state: { turnState: 'working', turnStateAt: '2026-12-02T10:05:00.000Z' } }),
    agentProcess: { startedAt: '2026-12-02T10:00:00.000Z' },
  });

  test('never reads a pane while it works, and tells the workspace it has none, with the card’s facts', async () => {
    const client = fakeClient({ [SNAPSHOT]: () => 'a screen' });
    const page = draw({ session: acpWorking() as never }, client);
    await settle();

    expect(client.callsTo(SNAPSHOT)).toHaveLength(0);
    const workspace = page.root.findByType(FerretWorkspace);
    expect(workspace.props.paneless).toBe(true);
    expect(workspace.props.agentProcess).toEqual({
      state: 'working',
      startedAt: '2026-12-02T10:00:00.000Z',
      lastTurnAt: '2026-12-02T10:05:00.000Z',
    });
  });

  test('a tmux ferret’s workspace is told nothing of the kind', () => {
    const page = draw({ session: ferretView('shared') });
    const workspace = page.root.findByType(FerretWorkspace);
    expect(workspace.props.paneless).toBeUndefined();
    expect(workspace.props.agentProcess).toBeUndefined();
  });
});
