/**
 * What the Replies control shows and the change a pick makes (`replies-model.ts`): two cards for a harness that streams and has
 * a normal route, one plain line for every other harness, and nothing from a daemon that did not say.
 */
import { describe, expect, it } from 'bun:test';
import type { ChannelView } from '../../../../../../contract/index.ts';
import {
  LIVE_OFF_REASON,
  NEW_AGENTS_ONLY_NOTE,
  REPLIES_NOTE,
  repliesChange,
  repliesControl,
} from '../../../../../../app/features/fleet/runtimes/replies-model.ts';

const choice = (
  over: Partial<ChannelView> = {},
  replies: Partial<Extract<ChannelView['replies'], { control: 'choice' }>> = {},
): ChannelView => ({
  asked: 'default',
  resolved: 'protocol',
  replies: { control: 'choice', protocol: 'app-server', defaultsTo: 'protocol', liveRepliesOn: true, ...replies },
  ...over,
});

describe('repliesControl', () => {
  it('shows nothing for a daemon that did not say how replies are talked to', () => {
    expect(repliesControl({})).toEqual({ kind: 'none' });
  });

  it('shows the daemon’s one plain line, and no cards, for a harness with nothing to switch', () => {
    const line = 'Claude Code shows live text from its screen; there is no protocol to switch.';
    expect(
      repliesControl({ channel: { asked: 'default', resolved: 'typed', replies: { control: 'line', line } } }),
    ).toEqual({ kind: 'line', line });
  });

  it('shows Live and Normal, marks the one that is the default and chooses it while the runtime follows the default', () => {
    const control = repliesControl({ channel: choice() });
    expect(control).toEqual({
      kind: 'choice',
      value: 'protocol',
      note: REPLIES_NOTE,
      cards: [
        {
          id: 'protocol',
          title: 'Live (default)',
          line: 'Words appear as the agent writes them (Codex app-server).',
          disabled: false,
        },
        { id: 'typed', title: 'Normal', line: 'The reply appears when it is finished.', disabled: false },
      ],
    });
  });

  it('marks Normal as the default when Live replies is off, holds Live and says why', () => {
    const control = repliesControl({
      channel: choice({ resolved: 'typed' }, { defaultsTo: 'typed', liveRepliesOn: false }),
    });
    expect(control).toMatchObject({ kind: 'choice', value: 'typed', liveHeld: LIVE_OFF_REASON });
    if (control.kind !== 'choice') throw new Error('expected a choice');
    expect(control.cards.map(card => [card.id, card.title, card.disabled, card.line])).toEqual([
      ['protocol', 'Live', true, LIVE_OFF_REASON],
      ['typed', 'Normal (default)', false, 'The reply appears when it is finished.'],
    ]);
  });

  it('keeps an explicit Live chosen and open when Live replies is off: it was asked for', () => {
    const control = repliesControl({
      channel: choice({ asked: 'protocol' }, { defaultsTo: 'typed', liveRepliesOn: false }),
    });
    expect(control).toMatchObject({ kind: 'choice', value: 'protocol' });
    if (control.kind !== 'choice') throw new Error('expected a choice');
    expect(control.liveHeld).toBeUndefined();
    expect(control.cards[0]).toMatchObject({ id: 'protocol', disabled: false });
  });

  it('says the default is conditional when the daemon names a condition, and passes the sentence on', () => {
    const defaultCondition =
      'Kiro starts Live by default only when its workspace is trusted (trustWorkspace); otherwise it stays Normal.';
    const control = repliesControl({ channel: choice({}, { protocol: 'acp', defaultCondition }) });
    if (control.kind !== 'choice') throw new Error('expected a choice');
    expect(control.condition).toBe(defaultCondition);
    // The default is its own state: neither card is shown as picked while the key is left out.
    expect(control.value).toBeNull();
    expect(control.cards.map(card => card.title)).toEqual([
      'Live (default when trusted)',
      'Normal (default otherwise)',
    ]);
    expect(repliesControl({ channel: choice() })).not.toHaveProperty('condition');
  });

  it('picks a card once the person has asked for one, even with a conditional default', () => {
    const defaultCondition = 'only when trusted';
    for (const asked of ['protocol', 'typed'] as const) {
      const control = repliesControl({ channel: choice({ asked }, { protocol: 'acp', defaultCondition }) });
      expect(control).toMatchObject({ kind: 'choice', value: asked });
    }
  });

  it('says Copilot-style card notes on each card, and the new-agents-only note for a harness that fixes its runner at creation', () => {
    const control = repliesControl({
      channel: choice(
        { resolved: 'typed' },
        {
          protocol: 'acp',
          defaultsTo: 'typed',
          choiceNotes: { protocol: 'No folder approval prompt.', typed: 'Keeps the folder approval.' },
          newAgentsOnly: true,
        },
      ),
    });
    if (control.kind !== 'choice') throw new Error('expected a choice');
    expect(control.note).toBe(NEW_AGENTS_ONLY_NOTE);
    expect(control.value).toBe('typed');
    expect(control.cards.map(card => [card.title, card.line])).toEqual([
      ['Live', 'Words appear as the agent writes them (its streaming protocol). No folder approval prompt.'],
      ['Normal (default)', 'The reply appears when it is finished. Keeps the folder approval.'],
    ]);
  });

  it('names the protocol a choice would use', () => {
    const control = repliesControl({ channel: choice({}, { protocol: 'acp' }) });
    if (control.kind !== 'choice') throw new Error('expected a choice');
    expect(control.cards[0]?.line).toBe('Words appear as the agent writes them (its streaming protocol).');
  });

  it('words the note under the cards', () => {
    expect(REPLIES_NOTE).toBe('Applies to new agents, and to existing ones when they restart.');
    expect(NEW_AGENTS_ONLY_NOTE).toBe('Applies to new agents only. An existing agent keeps the route it started on.');
  });
});

describe('repliesChange', () => {
  const runtime = { name: 'codex-work' };

  it('removes the key for the card that is the default, so a later change of the default still reaches the runtime', () => {
    expect(repliesChange(runtime, choice(), 'protocol')).toEqual({
      kind: 'runtime.channel',
      name: 'codex-work',
      channel: 'default',
    });
  });

  it('writes protocol for Live when its default is conditional: a person who picks Live means always Live', () => {
    const conditional = choice({}, { defaultCondition: 'only when trusted' });
    expect(repliesChange(runtime, conditional, 'protocol').channel).toBe('protocol');
    expect(repliesChange(runtime, conditional, 'typed').channel).toBe('typed');
  });

  it('writes typed or protocol for the other card', () => {
    expect(repliesChange(runtime, choice(), 'typed')).toEqual({
      kind: 'runtime.channel',
      name: 'codex-work',
      channel: 'typed',
    });
    expect(repliesChange(runtime, choice({}, { defaultsTo: 'typed' }), 'protocol').channel).toBe('protocol');
  });

  it('writes the word as picked when the daemon offered no choice', () => {
    const line: ChannelView = { asked: 'default', resolved: 'typed', replies: { control: 'line', line: 'x' } };
    expect(repliesChange(runtime, line, 'typed').channel).toBe('typed');
  });
});
