/**
 * What the Replies control says and does — the pure half of `./replies-section.tsx` (docs/reply-streaming.md).
 *
 * The daemon decides everything (contract/channel.ts): whether a runtime's harness has a measured streaming protocol with a
 * normal route to fall back to, and what `default` means now. This turns that answer into the two cards, the chosen one and the
 * change a pick makes. A harness with nothing to switch gets ONE plain line from the daemon and no cards, never a disabled one.
 */

import type { AccountChange, ChannelView, RuntimeView } from '../../../../contract/index.ts';

/** What a card stands for. `protocol` is Live, `typed` is Normal. */
export type RepliesChoice = 'protocol' | 'typed';

interface RepliesCard {
  readonly id: RepliesChoice;
  readonly title: string;
  readonly line: string;
  readonly disabled: boolean;
}

export type RepliesControl =
  | { readonly kind: 'none' }
  | { readonly kind: 'line'; readonly line: string }
  | {
      readonly kind: 'choice';
      readonly cards: readonly RepliesCard[];
      readonly value: RepliesChoice;
      /** Why Live cannot be picked right now, with a way to the switch that holds it; absent when it can. */
      readonly liveHeld?: string;
      /** Why `Live (default)` holds only sometimes (Kiro: a trusted workspace); absent when the default is plain. */
      readonly condition?: string;
    };

const PROTOCOL_WORDS = { 'app-server': 'Codex app-server', acp: 'its streaming protocol' } as const;

/** Live replies is off for the machine: the Live card is held (unless it is the one chosen) and says why. */
export const LIVE_OFF_REASON = 'Live replies is off for this machine. Turn it on in Settings › General › Plugins.';

/** The sentence under the cards, as the owner worded it. */
export const REPLIES_NOTE = 'Applies to new agents, and to existing ones when they restart.';

/** What the Replies section shows for `runtime`. */
export const repliesControl = (runtime: Pick<RuntimeView, 'channel'>): RepliesControl => {
  const channel = runtime.channel;
  if (channel === undefined) return { kind: 'none' };
  if (channel.replies.control === 'line') return { kind: 'line', line: channel.replies.line };
  const { defaultsTo, liveRepliesOn, protocol, defaultCondition } = channel.replies;
  // `default` is not a card: it is whichever card the harness would pick now, marked "(default)".
  const value: RepliesChoice = channel.asked === 'default' ? defaultsTo : channel.asked;
  const held = !liveRepliesOn && value !== 'protocol';
  return {
    kind: 'choice',
    value,
    ...(held ? { liveHeld: LIVE_OFF_REASON } : {}),
    ...(defaultCondition === undefined ? {} : { condition: defaultCondition }),
    cards: [
      {
        id: 'protocol',
        title:
          defaultsTo === 'protocol'
            ? defaultCondition === undefined
              ? 'Live (default)'
              : 'Live (default when trusted)'
            : 'Live',
        line: held ? LIVE_OFF_REASON : `Words appear as the agent writes them (${PROTOCOL_WORDS[protocol]}).`,
        disabled: held,
      },
      {
        id: 'typed',
        title:
          defaultsTo === 'typed'
            ? 'Normal (default)'
            : defaultCondition === undefined
              ? 'Normal'
              : 'Normal (default otherwise)',
        line: 'The reply appears when it is finished.',
        disabled: false,
      },
    ],
  };
};

/**
 * The change a pick makes. The card that is the default removes the key (`default`), so a later change of the default still
 * reaches this runtime; the other card writes `typed` or `protocol`.
 */
export const repliesChange = (
  runtime: Pick<RuntimeView, 'name'>,
  channel: ChannelView,
  picked: RepliesChoice,
): Extract<AccountChange, { kind: 'runtime.channel' }> => ({
  kind: 'runtime.channel',
  name: runtime.name,
  // A conditional default is not a plain default: a person who picks Live means Live always, so it is written, never the key removed.
  channel:
    channel.replies.control === 'choice' &&
    channel.replies.defaultCondition === undefined &&
    picked === channel.replies.defaultsTo
      ? 'default'
      : picked,
});
