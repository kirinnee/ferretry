/**
 * How a runtime's ferrets are talked to, decided in ONE place (docs/reply-streaming.md, docs/config-files.md).
 *
 * A runtime file's `channel` key says what a person asked for (`default`, `typed`, `protocol`; left out is `default`). A
 * harness declares, as data, what was MEASURED of its own protocol (`HarnessFacts.protocol`). {@link resolveChannel} joins the
 * two with the global Live replies switch and answers the channel a ferret is launched on, and why when that is not the one
 * asked for. {@link channelViewOf} is the same answer shaped for the Replies control: whether to offer a choice at all, and the
 * ONE plain line that says why not.
 *
 * A protocol that does not stream is never offered (owner order, 2026-12-16): "for ACP, only support those that can support live
 * streaming… for all that supports live streaming, we should also be able to turn off and use it normally".
 */
import type { Channel, HarnessProtocolFact, RuntimeChannel } from '@ferretry/core-ferrets/contract';
import type { ChannelView } from './wire/catalog.ts';

/** The channel a ferret launches on, and the sentence that says so when it is not the one that was asked for. */
export interface ChannelResolution {
  readonly channel: Channel;
  readonly why?: string;
}

/**
 * Harnesses whose launch applies a gate of its own AFTER `resolveChannel` that the resolver cannot see, so a `default` that resolves to
 * the protocol may still launch the pane. The Replies view must not say plain "Live (default)" for them; it says when it is Live.
 * Kiro: ACP cannot express an untrusted workspace, so a `default` runtime stays on the pane unless `trustWorkspace` is on.
 */
const GATED_DEFAULT_WORDS: Readonly<Record<string, string>> = {
  kiro: 'Kiro starts Live by default only when its workspace is trusted (trustWorkspace); otherwise it stays Normal.',
};

/** Claude Code declares no protocol: it is typed, and the words say where its live text comes from. */
const CLAUDE_CODE_KEY = 'claude-code';

/**
 * Resolve a runtime's `channel` (the table in docs/reply-streaming.md):
 *
 * | asked      | the harness's protocol                | Live replies | channel                                   |
 * | ---------- | ------------------------------------- | ------------ | ----------------------------------------- |
 * | `typed`    | has a typed route                     | any          | typed                                     |
 * | `typed`    | the protocol is its only route        | any          | protocol, and why (never typed with no typed route) |
 * | `default`  | streams, has a typed route            | on           | protocol (typed when the fact says `defaultsTyped` or `defaultChannel`) |
 * | `default`  | streams, has a typed route            | off          | typed (nothing would stream)              |
 * | any        | the protocol is its only route        | any          | protocol (streaming or not: there is no other) |
 * | `default`  | none, or does not stream              | any          | typed                                     |
 * | `protocol` | streams                               | any          | protocol (an explicit ask beats the switch) |
 * | `protocol` | none, or does not stream              | any          | typed, and why                            |
 *
 * `displayName` is only for the sentence. A left-out `asked` is `default`. It never throws.
 */
export function resolveChannel(
  asked: RuntimeChannel | undefined,
  protocol: HarnessProtocolFact | undefined,
  liveRepliesOn: boolean,
  displayName = 'This harness',
): ChannelResolution {
  // No typed route: the protocol is the only way to talk to it, so a channel can never be typed (it may not stream, as dsh).
  if (protocol?.typedRoute === false) {
    return asked === 'typed'
      ? { channel: 'protocol', why: `${displayName} has no normal route, so it runs on its protocol.` }
      : { channel: 'protocol' };
  }
  if (protocol?.streams !== true) {
    return asked === 'protocol'
      ? { channel: 'typed', why: `${displayName}'s protocol does not stream, so it runs normally.` }
      : { channel: 'typed' };
  }
  if (asked === 'typed') return { channel: 'typed' };
  if (asked === 'protocol') return { channel: 'protocol' };
  // A protocol that is offered but not yet the default (`defaultsTyped`, or `defaultChannel: typed`) is chosen explicitly or not at all.
  if (protocol.defaultChannel === 'typed' || protocol.defaultsTyped === true) return { channel: 'typed' };
  return { channel: liveRepliesOn ? 'protocol' : 'typed' };
}

/** The one line a harness with nothing to switch shows under Replies, and why there is no control. */
export function noSwitchLine(
  harnessKey: string,
  displayName: string,
  protocol: HarnessProtocolFact | undefined,
): string {
  // The protocol is the only route: there is nothing to switch, and the line says whether it streams.
  if (protocol?.typedRoute === false)
    return protocol.streams
      ? 'Replies always stream live for this harness.'
      : `${harnessKey} sends its reply when it is finished.`;
  if (harnessKey === CLAUDE_CODE_KEY && protocol === undefined)
    return 'Claude Code shows live text from its screen; there is no protocol to switch.';
  return `${displayName} has no live route in Ferretry yet, so it runs normally.`;
}

/**
 * What a runtime's view says about its channel: the file's word, the resolved channel with its `why`, and what the Replies
 * control shows. A choice is offered ONLY for a measured streaming protocol that also has a typed route; every other harness
 * gets one plain line instead (never a disabled "Live" row).
 */
export function channelViewOf(input: {
  readonly asked: RuntimeChannel | undefined;
  readonly harnessKey: string;
  readonly displayName: string;
  readonly protocol: HarnessProtocolFact | undefined;
  readonly liveRepliesOn: boolean;
}): ChannelView {
  const { asked, harnessKey, displayName, protocol, liveRepliesOn } = input;
  const resolution = resolveChannel(asked, protocol, liveRepliesOn, displayName);
  const defaults = resolveChannel(undefined, protocol, liveRepliesOn, displayName).channel;
  const offered = protocol?.streams === true && protocol.typedRoute;
  const defaultCondition = defaults === 'protocol' ? GATED_DEFAULT_WORDS[harnessKey] : undefined;
  return {
    asked: asked ?? 'default',
    resolved: resolution.channel,
    ...(resolution.why === undefined ? {} : { why: resolution.why }),
    replies: offered
      ? {
          control: 'choice',
          protocol: protocol.kind,
          defaultsTo: defaults,
          liveRepliesOn,
          ...(defaultCondition === undefined ? {} : { defaultCondition }),
        }
      : { control: 'line', line: noSwitchLine(harnessKey, displayName, protocol) },
  };
}
