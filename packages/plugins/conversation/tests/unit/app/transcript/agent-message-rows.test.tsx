import { describe, expect, test } from 'bun:test';
import { ArrowRightLeft, Cog } from 'lucide-react';
import type { FerretView } from '@ferretry/core-ferrets/contract';
import type { ReactTestRenderer } from 'react-test-renderer';
import { ReferenceSurfaceProvider, ScreenHrefProvider } from '@ferretry/app';
import { testHref } from '../../../support/app/client.tsx';
import type { ReactNode } from 'react';
import { conversationEntries, readConversationRows } from '../../../../app/chat/conversation-rows.ts';
import { answerNudgeMessage } from '../../../../../agenda/daemon/lib/turn-nudge.ts';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import { fleetAgentResolver } from '../../../support/app/agents.ts';
import type { DaemonId } from '@ferretry/app';
import { clockOfInstant } from '@ferretry/app';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { render as draw, run } from '@ferretry/app/testing';

/** Every row here is drawn where screen addresses resolve, as the shell draws it. */
const render = (node: ReactNode) => draw(<ScreenHrefProvider href={testHref}>{node}</ScreenHrefProvider>);

const textOf = (renderer: ReactTestRenderer): string => {
  const walk = (node: unknown): string => {
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map(walk).join('');
    if (node !== null && typeof node === 'object' && 'children' in node)
      return walk((node as { children: unknown }).children);
    return '';
  };
  return walk(renderer.toJSON());
};

const PEER: TranscriptEntry = {
  id: 'p1',
  kind: 'user',
  text: "Hey! How's your **day** going?",
  at: Date.UTC(2026, 9, 18, 1, 1, 2),
  peer: {
    name: 'torrey',
    sessionId: 'mvb0sw7d-27f71326',
    kind: 'message',
    replyExpected: false,
    note: 'No reply needed. To reply: fy send torrey "<reply>"',
  },
};

const fleet = [
  { config: { id: 'mvb0sw7d-27f71326', teammate: 'torrey' }, state: { status: 'running' } },
] as unknown as FerretView[];

const proved = (navigated: string[]) => ({
  agentReferenceResolver: fleetAgentResolver('d1' as DaemonId, fleet),
  onNavigate: (to: string) => void navigated.push(to),
});

describe('a message from another ferret', () => {
  test('says only "blocker" of the sender’s label: action and fyi say nothing', () => {
    for (const quiet of ['action', 'fyi'] as const)
      expect(
        render(<TranscriptRow entry={{ ...PEER, peer: { ...PEER.peer!, label: quiet } }} />).root.findAllByProps({
          className: 'fy-peer-label',
        }),
      ).toHaveLength(0);
    const labelled = render(<TranscriptRow entry={{ ...PEER, peer: { ...PEER.peer!, label: 'blocker' } }} />);
    const chip = labelled.root.findByProps({ className: 'fy-peer-label' });
    expect(chip.props['data-peer-label']).toBe('blocker');
    expect(chip.children).toEqual(['blocker']);
    expect(labelled.root.findAllByProps({ className: 'fy-peer-label' })).toHaveLength(1);

    const plain = render(<TranscriptRow entry={PEER} />);
    expect(plain.root.findAllByProps({ className: 'fy-peer-label' })).toHaveLength(0);
  });

  test('reads as FROM that ferret: a proved :reference, its words, and no delivery boilerplate', () => {
    const navigated: string[] = [];
    const view = render(
      <ReferenceSurfaceProvider surface={proved(navigated)}>
        <TranscriptRow entry={PEER} />
      </ReferenceSurfaceProvider>,
    );
    const text = textOf(view);
    expect(text).not.toContain('You');
    expect(text).toContain('Message from ferret');
    // No round letter and no visible word "ferret": the screen reader still hears who it is from.
    expect(view.root.findAllByProps({ className: 'fy-peer-avatar' })).toHaveLength(0);
    expect(view.root.findAllByProps({ className: 'fy-peer-role' })).toHaveLength(0);
    // The sender is a real reference, through the one renderer, so it opens that ferret's session.
    const [link] = view.root.findAllByType('a');
    expect(link?.props.href).toBe('/d1/conversation/chat?ferret=mvb0sw7d-27f71326');
    run(() => link?.props.onClick({ preventDefault: () => undefined, button: 0 }));
    expect(navigated).toEqual(['/d1/conversation/chat?ferret=mvb0sw7d-27f71326']);
    // How its words are drawn is `chat/letters.test.tsx`: here nothing has read them yet, and they stand as they are written.
    expect(text).toContain('**day**');
    // Nothing addressed to the receiving agent reaches the reader.
    expect(text).not.toContain('fy send');
    expect(text).not.toContain('mvb0sw7d');
    expect(view.root.findAllByType('details')).toHaveLength(0);
    expect(view.root.findByProps({ 'data-transcript-kind': 'user' }).props['data-peer']).toBe('torrey');
  });

  test('shows two lines of a bulky message at rest and opens the rest on a press, whole in the page either way', () => {
    const bulky = { ...PEER, text: '## Status report\n\n- one\n- two\n\nLots more detail follows here.' };
    const view = render(<TranscriptRow entry={bulky} />);
    expect(view.root.findByProps({ 'data-peer': 'torrey' })).toBeDefined();
    const words = view.root.findByProps({ className: 'fy-peer-text' });
    expect(words.props['data-open']).toBeUndefined();
    // The cut is the stylesheet's (two lines): nothing is measured, so the whole text is in the page.
    expect(textOf(view)).toContain('Lots more detail');
    const more = view.root.findByProps({ 'data-peer-more': '' });
    expect(more.props['aria-expanded']).toBe(false);
    run(() => more.props.onClick());
    expect(view.root.findByProps({ className: 'fy-peer-text' }).props['data-open']).toBe('');
    expect(view.root.findByProps({ 'data-peer-more': '' }).children).toEqual(['Show less']);
    run(() => view.root.findByProps({ className: 'fy-peer-text' }).props.onClick({ target: { closest: () => null } }));
    expect(view.root.findByProps({ className: 'fy-peer-text' }).props['data-open']).toBeUndefined();
  });

  test('a press on a link in the words opens nothing', () => {
    const view = render(<TranscriptRow entry={PEER} />);
    run(() => view.root.findByProps({ className: 'fy-peer-text' }).props.onClick({ target: { closest: () => ({}) } }));
    expect(view.root.findByProps({ className: 'fy-peer-text' }).props['data-open']).toBeUndefined();
  });

  test('draws an instructions update as one folded gear line with no text prefix, and opens its sections', () => {
    const note = {
      id: 'iu',
      kind: 'user' as const,
      text: '[instructions updated] Ferretry changed part of the instructions you were started with:\n\nBoard: all work is a card.\n\nFerretry tools: terminals.',
      at: Date.UTC(2026, 9, 18, 1, 1, 2),
    };
    const view = render(<TranscriptRow entry={note} />);
    const shown = textOf(view);
    expect(shown).toContain('Ferretry · Instructions updated · Board, Ferretry tools');
    expect(shown).not.toContain('[instructions updated]');
    expect(shown).not.toContain('all work is a card');
    const toggle = view.root.findByProps({ className: 'fy-system-details' });
    run(() => toggle.props.onClick());
    expect(textOf(view)).toContain('all work is a card');
    expect(view.root.findByProps({ 'data-instructions-update': '' })).toBeDefined();
    // The note says itself that it draws "Show" (the style rules hang on this, with no :has()).
    expect(view.root.findByProps({ className: 'fy-system-text' }).props['data-system-more']).toBe('');
  });

  test('opens that ferret’s chat by its NAME, once: there is no second "Open chat" link', () => {
    const navigated: string[] = [];
    const view = render(
      <ReferenceSurfaceProvider surface={proved(navigated)}>
        <TranscriptRow entry={PEER} />
      </ReferenceSurfaceProvider>,
    );
    expect(view.root.findAllByProps({ className: 'fy-peer-open' })).toHaveLength(0);
    expect(textOf(view)).not.toContain('Open chat');
    const links = view.root.findAllByType('a');
    expect(links).toHaveLength(1);
    expect(links[0]?.props.href).toBe('/d1/conversation/chat?ferret=mvb0sw7d-27f71326');
    let prevented = 0;
    run(() => links[0]?.props.onClick({ preventDefault: () => (prevented += 1), button: 0, metaKey: true }));
    expect(prevented).toBe(0);
    run(() => links[0]?.props.onClick({ preventDefault: () => (prevented += 1), button: 0 }));
    expect(prevented).toBe(1);
    expect(navigated).toEqual(['/d1/conversation/chat?ferret=mvb0sw7d-27f71326']);
  });

  test('a sender with no session id is proved by its name', () => {
    const { sessionId: _id, ...unnamed } = PEER.peer as NonNullable<TranscriptEntry['peer']>;
    const byName = render(
      <ReferenceSurfaceProvider surface={proved([])}>
        <TranscriptRow entry={{ ...PEER, peer: unnamed }} />
      </ReferenceSurfaceProvider>,
    );
    expect(byName.root.findByType('a').props.href).toBe('/d1/conversation/chat?ferret=mvb0sw7d-27f71326');
  });

  test('shows an unproved sender as a plain name with nothing to click', () => {
    const view = render(<TranscriptRow entry={PEER} />);
    expect(view.root.findByProps({ className: 'fy-peer-name' }).children).toEqual(['Torrey']);
    expect(view.root.findAllByType('a')).toHaveLength(0);
  });

  test('says what kind of message it is: a question is waiting, a reply replied, a note says nothing', () => {
    const question = render(
      <TranscriptRow entry={{ ...PEER, peer: { name: 'kamila', kind: 'question', replyExpected: true, note: '' } }} />,
    );
    expect(textOf(question)).toContain('waits for a reply');
    const reply = render(
      <TranscriptRow entry={{ ...PEER, peer: { name: 'kamila', kind: 'reply', replyExpected: false, note: '' } }} />,
    );
    expect(reply.root.findByProps({ className: 'fy-peer-kind' }).children).toEqual(['replied']);
    expect(render(<TranscriptRow entry={PEER} />).root.findAllByProps({ className: 'fy-peer-kind' })).toHaveLength(0);
  });

  test('has no foot: the time and ticks end the HEAD line, after the name and the one quiet word', () => {
    const view = render(<TranscriptRow entry={PEER} />);
    const head = view.root.findByType('header');
    expect(head.findAllByProps({ 'data-message-footer': '' })).toHaveLength(1);
    expect(head.findByProps({ 'data-message-footer': '' }).props['data-side']).toBe('other');
    expect(head.findByType('time').children).toEqual([clockOfInstant(PEER.at)?.short ?? '']);
    expect(view.root.findAll(node => node.props?.className === 'fy-peer-controls')).toHaveLength(0);
  });

  test('carries its time on the reader’s clock', () => {
    const view = render(<TranscriptRow entry={PEER} />);
    const clock = clockOfInstant(PEER.at);
    expect(view.root.findByProps({ 'data-message-footer': '' }).props['data-side']).toBe('other');
    expect(view.root.findByType('time').children).toEqual([clock?.short ?? '']);
    const { at: _at, ...undated } = PEER;
    expect(render(<TranscriptRow entry={undated} />).root.findAllByType('time')).toHaveLength(0);
  });

  test('wears its delivery chip when the ledger proved it', () => {
    const view = render(
      <TranscriptRow
        entry={{
          ...PEER,
          send: {
            sendId: 's1',
            acceptedAt: '2026-10-16T10:01:00.000Z',
            message: 'x',
            attachmentIds: [],
            fate: 'delivered',
          },
        }}
      />,
    );
    expect(view.root.findAll(node => node.props['data-send-fate'] === 'delivered')).not.toHaveLength(0);
  });

  test('starts a new turn after your own message', () => {
    const view = render(
      <TranscriptRow entry={PEER} previous={{ id: 'u', kind: 'user', text: 'mine', label: 'You' }} />,
    );
    expect(view.root.findByProps({ 'data-transcript-kind': 'user' }).props['data-transcript-turn']).toBe('true');
  });
});

describe('a notice from Ferretry itself', () => {
  test('is one compact system line naming its source, never a You bubble', () => {
    const view = render(
      <TranscriptRow
        entry={{
          id: 'n',
          kind: 'system',
          text: 'Your message to aniya did not reach it: `fy send aniya …`.',
          at: Date.UTC(2026, 9, 18, 1, 5, 0),
        }}
      />,
    );
    const row = view.root.findByProps({ 'data-transcript-kind': 'system' });
    expect(row.props.role).toBe('note');
    expect(row.props['data-transcript-density']).toBe('chrome');
    expect(textOf(view)).toBe(
      `FerretryYour message to aniya did not reach it: fy send aniya ….${clockOfInstant(Date.UTC(2026, 9, 18, 1, 5, 0))?.short}`,
    );
  });

  /** The row of one record of the log, by the road the chat takes: record, entry, row. */
  const drawn = (kind: 'user' | 'note', text: string) => {
    const records = readConversationRows([{ id: 'r', kind, text, version: { epoch: 1, seq: 1 } }]) ?? [];
    const [entry] = conversationEntries(records);
    return render(<TranscriptRow entry={entry as TranscriptEntry} />);
  };

  test('typed into the ferret with an answer for it: the person reads the first paragraph, the answer stands behind Show', () => {
    const view = drawn('user', '[ferretry] The owner allowed “read the hosts”. It is done.\n\nThe answer: {"id":"P7"}');
    expect(textOf(view)).toContain('It is done.');
    expect(textOf(view)).not.toContain('P7');
    run(() => view.root.findByProps({ className: 'fy-system-details' }).props.onClick());
    expect(textOf(view)).toContain('The answer: {"id":"P7"}');
  });

  test('a note of the ferret’s own program stands there whole, with nothing behind Show', () => {
    const view = drawn('note', 'The model is overloaded.\n\nWait a minute, then send the message again.');
    expect(textOf(view)).toContain('The model is overloaded.');
    expect(textOf(view)).toContain('Wait a minute, then send the message again.');
    expect(view.root.findAllByProps({ className: 'fy-system-details' })).toHaveLength(0);
  });

  test('leads to the ferret it names', () => {
    const navigated: string[] = [];
    const view = render(
      <ReferenceSurfaceProvider surface={proved(navigated)}>
        <TranscriptRow entry={{ id: 'n', kind: 'system', text: 'Your message to :torrey did not reach it.' }} />
      </ReferenceSurfaceProvider>,
    );
    const link = view.root.findByType('a');
    run(() => link.props.onClick({ button: 0, preventDefault: () => undefined, currentTarget: null }));
    expect(navigated).toHaveLength(1);
    expect(navigated[0]).toContain('mvb0sw7d-27f71326');
  });

  test('omits the clock when the record had none', () => {
    const view = render(<TranscriptRow entry={{ id: 'n', kind: 'system', text: 'A notice.' }} />);
    expect(view.root.findAllByType('time')).toHaveLength(0);
  });
});

describe('a Ferretry message from any part of Ferretry', () => {
  const FEATURES = ['Warden', 'Agenda', 'Monitor', 'Lessons', 'Move', 'Restart', 'Delivery'];
  const entryFor = (feature: string, text: string) => ({
    id: `f-${feature}`,
    kind: 'user' as const,
    text,
    at: Date.UTC(2026, 9, 18, 1, 1, 2),
    send: {
      sendId: `s-${feature}`,
      acceptedAt: '2026-10-18T01:01:02.000Z',
      message: text,
      attachmentIds: [],
      fate: 'accepted' as const,
      path: 'direct' as const,
      senderKind: 'daemon' as const,
      by: { kind: 'ferretry' as const, feature },
    },
  });

  test('draws as one compact system row, never the owner bubble, for every feature', () => {
    for (const feature of FEATURES) {
      const view = render(<TranscriptRow entry={entryFor(feature, 'Still with us?')} />);
      expect(view.root.findByProps({ 'data-ferretry-message': feature })).toBeDefined();
      expect(textOf(view)).toContain(`Ferretry · ${feature}`);
      expect(textOf(view)).toContain('Still with us?');
      expect(view.root.findAllByProps({ className: 'fy-system-details' })).toHaveLength(0);
    }
  });

  test('what a watch says reads Watches, what a loop says reads Loops: one plugin sends both', () => {
    const chip = (text: string) => textOf(render(<TranscriptRow entry={entryFor('Loops', text)} />));
    expect(chip('Watch F12: the page answers 500.')).toContain('Ferretry · Watches');
    expect(chip('Round 2 of F12 starts.')).toContain('Ferretry · Loops');
    expect(chip('Watch out in round 2.')).toContain('Ferretry · Loops');
  });

  test('a move notice wears the arrows icon, and a part with no icon of its own the cog', () => {
    const iconOf = (feature: string) =>
      render(<TranscriptRow entry={entryFor(feature, 'Moving you.')} />).root.findByProps({
        className: 'fy-system-icon',
      }).type;
    expect(iconOf('Move')).toBe(ArrowRightLeft);
    expect(iconOf('Unknown part')).toBe(Cog);
  });

  test('keeps long text behind Show', () => {
    const view = render(
      <TranscriptRow entry={entryFor('Warden', 'You went quiet.\n\nRun fy signal working if busy.')} />,
    );
    expect(textOf(view)).not.toContain('fy signal working');
    run(() => view.root.findByProps({ className: 'fy-system-details' }).props.onClick());
    expect(textOf(view)).toContain('fy signal working');
  });

  test('a note with more to say stands with its sentences whole, and Show opens the WHOLE text, they included', () => {
    const view = render(
      <TranscriptRow
        entry={entryFor('Loops', 'You ended your turn without raising the item.\n\nRaise it, or say why not.')}
      />,
    );
    const line = view.root.findByProps({ className: 'fy-system-line' });
    expect(line.children.join('')).toBe('You ended your turn without raising the item.');
    run(() => view.root.findByProps({ className: 'fy-system-details' }).props.onClick());
    const detail = view.root.findByProps({ 'data-ferretry-detail': '' });
    expect(detail.findByType('p').children.join('')).toBe(
      'You ended your turn without raising the item.\n\nRaise it, or say why not.',
    );
  });

  test('a notice that only tells the ferret what to do is one short sentence, its words behind Show', () => {
    const view = render(<TranscriptRow entry={entryFor('Agenda', answerNudgeMessage('fy'))} />);
    expect(textOf(view)).toContain('Ferretry: Agenda · Reminder: answer on the agenda. · Show');
    expect(textOf(view)).not.toContain('attention check');
    run(() => view.root.findByProps({ className: 'fy-system-details' }).props.onClick());
    expect(textOf(view)).toContain(answerNudgeMessage('fy'));
  });

  test.each([
    'The owner allowed “read files content on the project with the longest name of all the projects of this computer”. It is done. Their words: “go on, and then plant the pear tree”',
    'The owner said no to “delete the project with the longest name of all the projects that stand on this computer”. Their words: “it is still in use, ask me next year”',
  ])('what the owner said to a request is never cut, and only the answer stands behind Show: %s', said => {
    const drawn = (text: string) => render(<TranscriptRow entry={entryFor('Agenda', `[ferretry] ${text}`)} />);
    const view = drawn(`${said}\n\nThe answer: {"id":"P7"}`);
    expect(view.root.findByProps({ className: 'fy-system-line' }).children.join('')).toBe(said);
    expect(textOf(view)).not.toContain('P7');
    run(() => view.root.findByProps({ className: 'fy-system-details' }).props.onClick());
    const detail = view.root.findByProps({ 'data-ferretry-detail': '' });
    expect(detail.findByType('p').children.join('')).toBe('The answer: {"id":"P7"}');
    expect(drawn(said).root.findAllByProps({ className: 'fy-system-details' })).toHaveLength(0);
  });

  test('the Warden’s line about an allowed command stays one quiet line: the command and what is said to the ferret stand behind Show', () => {
    const command = Array.from({ length: 40 }, (_, at) => `echo bed ${String(at)} \\`).join('\n');
    const text = `The owner allowed this command once: ${command}\nRun exactly this again before 14:05.`;
    const view = render(<TranscriptRow entry={entryFor('Warden', text)} />);
    expect(textOf(view)).toContain('Ferretry: Warden · The owner allowed a command once. · Show');
    expect(textOf(view)).not.toContain('echo bed 1 ');
    expect(textOf(view)).not.toContain('Run exactly this again');
    run(() => view.root.findByProps({ className: 'fy-system-details' }).props.onClick());
    expect(textOf(view)).toContain('Run exactly this again');
  });

  test('a note that is only its headline has no Show and nothing hidden', () => {
    const view = render(<TranscriptRow entry={entryFor('Agenda', 'Still with us?')} />);
    expect(view.root.findAllByProps({ className: 'fy-system-details' })).toHaveLength(0);
    expect(textOf(view)).toContain('Still with us?');
  });

  test('draws the same row while it travels as a ledger row', () => {
    const { send } = entryFor('Warden', 'Still with us?');
    const view = render(<TranscriptRow entry={{ id: 'l1', kind: 'ledger', text: send.message, ledger: send }} />);
    expect(view.root.findByProps({ 'data-ferretry-message': 'Warden' })).toBeDefined();
  });
});
