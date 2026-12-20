import { z } from 'zod';
import { AttemptResultSchema } from './send-wire.ts';

/**
 * The Tail host's way to SEND through a harness channel (FT-A2c): the host is its own process, and the outbox of a Claude
 * channel and the pane are the daemon's, so a remote channel asks the daemon with the host method `channel.deliver`.
 *
 *   - request  `{ ferret, kind, sendId, n, text }`  ONE attempt on ONE channel; the bus request id is derived from
 *     (ferret, sendId, n), so a repeat after a lost answer is the SAME call and the daemon answers the first result.
 *   - response the channel's one answer, exactly {@link AttemptResultSchema}: `acked` (with the proof key the channel
 *     already knows: a Claude channel send's `send_id`), `refused` (nothing left), or `unknown` (anything else).
 *
 * Only the kinds a Claude ferret has are named here; a harness that gains a remote channel adds its kind to this list.
 */
export const REMOTE_CHANNEL_KINDS = ['mcp-channel', 'typed'] as const;
export type RemoteChannelKind = (typeof REMOTE_CHANNEL_KINDS)[number];

export const ChannelCallSchema = z.object({
  ferret: z.string().min(1).max(64),
  kind: z.enum(REMOTE_CHANNEL_KINDS),
  sendId: z.string().min(1).max(128),
  n: z.number().int().positive(),
  text: z.string(),
});
export type ChannelCallWire = z.infer<typeof ChannelCallSchema>;

export const ChannelAnswerSchema = AttemptResultSchema;
