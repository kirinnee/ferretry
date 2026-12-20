import { ApiError } from '@ferretry/kernel/contract';
import type {
  AttemptResult,
  FerretId,
  FerretsApi,
  HarnessPaneDelivery,
  TailDelivery,
  TailDeliveryRequest,
  FerretHarness,
} from '@ferretry/core-ferrets/contract';
import {
  type ClaudeChannel,
  type SendSenderKind,
  MaybeTyped,
  PaneBusy,
  terminalSeam,
  tryParseSessionId,
  Unconfirmed,
} from '../contract/index.ts';
import { SessionSendError } from './lib/delivery/mounts/session-send.ts';

/**
 * HOW LONG a channel send waits for the MCP server to CLAIM it before it is taken back. This is NOT the contract's
 * `writeBudgetMs`: that is the time the server has to WRITE a message after it claimed it. The server polls, and claims a
 * candidate right before it writes, so an unclaimed message is withdrawn after this and the ledger may type it instead.
 */
export const CHANNEL_CLAIM_WAIT_MS = 5_000;
/** How often a waiting channel send looks for the claim. */
export const CHANNEL_CLAIM_POLL_MS = 100;

/** The longest a reason is kept: it is a sentence, never a dump. */
const REASON_MAX = 300;
const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, REASON_MAX);

export interface TailDeliveryDeps {
  readonly ferrets: Pick<FerretsApi, 'harness' | 'exclusive'>;
  /** Claude's channel. Absent: `mcp-channel` is refused (nothing is listening). */
  readonly claude?: Pick<ClaudeChannel, 'connected' | 'push' | 'claimedAt' | 'withdraw'>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly claimWaitMs?: number;
  /** Durable identity saved by this handed attempt; unknown never authorizes a write. */
  readonly expectedProcess?: (request: TailDeliveryRequest) => Promise<string | undefined>;
  /** Consumes the durable M7 permission after all no-byte refusals and before the first byte. */
  readonly beforePhysical?: (request: TailDeliveryRequest) => Promise<void>;
  /** Immutable Mailbox metadata, looked up here rather than trusted from the Tail host. */
  readonly context?: (
    ferret: string,
    sendId: string,
  ) => Promise<{ readonly sender: SendSenderKind; readonly from?: string; readonly channel?: boolean }>;
}

/**
 * THE DAEMON'S EXECUTOR for a tail send: what the Tail host's channels ask for, done with
 * the send path's own seams. It adds no send path: the existing one (send-half.ts) is untouched, and this answers ONE attempt
 * with exactly one of the three results (S-3), `refused` only when it can show nothing left.
 *
 *   - `mcp-channel`: the push the daemon does today (`ClaudeChannel.push`). Not connected: refused. Pushed and CLAIMED by
 *     the server: acked, and never withdrawn (a claimed message may be on its way to Claude). Not claimed in time: withdrawn,
 *     so refused; the race where the claim lands as it is withdrawn answers acked, and a message the outbox no longer holds
 *     (`not-held`: its claim ended by a receipt, or the ferret was forgotten) is unknown, never refused.
 *   - `typed`: the terminal's own typing (`terminalSeam(...).deliver`) on the ferret's lane, so a tail send and an ordinary
 *     send never type into one pane together. Nothing typed (busy, held, refused, no pane): refused. Typed and not proven, or
 *     a failure nobody could classify once keys may have gone: unknown, never typed again.
 *   - `app-server`: the harness's existing protocol route, on that same send lane. Handed retains its proof key;
 *     unavailable refuses before sending; uncertain or a throw after dispatch is unknown. It never types or retries.
 *
 * Sender identity comes from the immutable Mailbox row; the host cannot change it. Nothing here calls `claude.received()` for a tail send,
 * so a claimed entry stays until the ferret is forgotten and the channel is never `proven`, and an unconfirmed claim never marks
 * it broken: the ledger must do both when `tails.proof` arrives or the window runs out. A long message is typed as it is given
 * (today's path writes a turn document and types its pointer): the sender stays responsible for the pointer.
 */
export function createTailDelivery(deps: TailDeliveryDeps): TailDelivery {
  const refused = (reason: string): AttemptResult => ({ result: 'refused', reason });
  const claimWaitMs = deps.claimWaitMs ?? CHANNEL_CLAIM_WAIT_MS;
  const harness = deps.ferrets.harness?.bind(deps.ferrets);
  const matches = async (request: TailDeliveryRequest, bound: FerretHarness | undefined): Promise<boolean> => {
    if (deps.expectedProcess === undefined) return true;
    try {
      const expected = await deps.expectedProcess(request);
      return expected !== undefined && (await bound?.processIdentity?.()) === expected;
    } catch {
      return false;
    }
  };
  const changed = 'the handed process is no longer proved current; nothing was sent';

  const pushed = async (request: TailDeliveryRequest): Promise<AttemptResult> => {
    const { ferretId: ferret, sendId, text } = request;
    const { claude } = deps;
    let started = false;
    const push = async (): Promise<AttemptResult | undefined> => {
      if (claude === undefined || !claude.connected(ferret)) return refused("the ferret's channel is not listening");
      const bound = deps.expectedProcess === undefined ? undefined : await harness?.(ferret as FerretId);
      if (!(await matches(request, bound))) return refused(changed);
      const context = await deps.context?.(ferret, sendId);
      if (context?.channel === false) return refused('this sender uses the terminal');
      await deps.beforePhysical?.(request);
      started = true;
      claude.push(ferret, { sendId, text, ...(context?.from === undefined ? {} : { from: context.from }) });
      return undefined;
    };
    try {
      const answer = await (deps.ferrets.exclusive === undefined
        ? push()
        : deps.ferrets.exclusive(ferret as FerretId, push));
      if (answer !== undefined) return answer;
    } catch (error) {
      return {
        result: 'unknown',
        reason: started ? reasonOf(error) : 'the physical start permission was not obtained',
      };
    }
    // Only check and push hold the lane; claim polling must let stop and resume run.
    if (claude === undefined) return refused("the ferret's channel is not listening");
    for (let waited = 0; waited < claimWaitMs; waited += CHANNEL_CLAIM_POLL_MS) {
      if (claude.claimedAt(ferret, sendId) !== undefined) return { result: 'acked', key: sendId };
      await deps.sleep(CHANNEL_CLAIM_POLL_MS);
    }
    if (claude.claimedAt(ferret, sendId) !== undefined) return { result: 'acked', key: sendId };
    const taken = claude.withdraw(ferret, sendId);
    if (taken === 'claimed') return { result: 'acked', key: sendId };
    // Not held is NOT taken back: a receipt or a forgotten ferret may have ended its claim after it was written, and a
    // refusal here would have the ledger type the same message a second time.
    if (taken === 'not-held')
      return {
        result: 'unknown',
        key: sendId,
        reason: 'the channel no longer holds the message, so what became of it is not known',
      };
    return refused('the channel did not take the message in time, so it was taken back');
  };

  const typed = async (request: TailDeliveryRequest): Promise<AttemptResult> => {
    const { ferretId: ferret, text, sendId } = request;
    /** Set when the first key may go: before it, any failure left nothing typed. */
    let reached = false;
    let processChanged = false;
    let startDenied = false;
    const check = async (bound: FerretHarness | undefined): Promise<void> => {
      if (await matches(request, bound)) return;
      processChanged = true;
      throw new Error(changed);
    };
    const pane = terminalSeam({
      harness:
        harness === undefined
          ? undefined
          : async (id: FerretId, caller?: FerretId) => {
              const bound = await harness(id, caller);
              await check(bound);
              return bound === undefined
                ? undefined
                : {
                    ...bound,
                    deliver: (delivery: HarnessPaneDelivery) =>
                      bound.deliver({
                        ...delivery,
                        typedOnly: true,
                        beforeWrite: async () => {
                          await check(bound);
                          await delivery.beforeWrite?.();
                          try {
                            await deps.beforePhysical?.(request);
                          } catch (error) {
                            startDenied = true;
                            throw error;
                          }
                          reached = true;
                        },
                      }),
                  };
            },
    });
    const type = async (): Promise<AttemptResult> => {
      const context = await deps.context?.(ferret, sendId);
      const bound = await pane.bind(ferret, context?.sender ?? 'agent');
      reached = deps.beforePhysical === undefined;
      await bound.deliver(text);
      return { result: 'acked' };
    };
    try {
      return await (deps.ferrets.exclusive === undefined ? type() : deps.ferrets.exclusive(ferret as never, type));
    } catch (error) {
      if (processChanged) return refused(changed);
      if (startDenied) return { result: 'unknown', reason: 'the physical start permission was not obtained' };
      if (!reached) return refused(reasonOf(error));
      if (error instanceof Unconfirmed || error instanceof MaybeTyped)
        return { result: 'unknown', reason: reasonOf(error) };
      if (error instanceof PaneBusy || error instanceof SessionSendError || error instanceof ApiError)
        return refused(reasonOf(error));
      return { result: 'unknown', reason: reasonOf(error) };
    }
  };

  const protocol = async (request: TailDeliveryRequest): Promise<AttemptResult> => {
    const { ferretId: ferret, text } = request;
    const id = tryParseSessionId(ferret);
    if (id === undefined) return refused('the protocol send has no valid ferret id');
    let reached = false;
    let startDenied = false;
    const send = async (): Promise<AttemptResult> => {
      const bound = await deps.ferrets.harness?.(id);
      if (bound?.sendProtocol === undefined) return refused('the harness has no protocol send route');
      if (!(await matches(request, bound))) return refused(changed);
      try {
        await deps.beforePhysical?.(request);
      } catch (error) {
        startDenied = true;
        throw error;
      }
      reached = true;
      const answer = await bound.sendProtocol(text);
      if (answer.outcome === 'handed')
        return { result: 'acked', ...(answer.key === undefined ? {} : { key: answer.key }) };
      return answer.outcome === 'unavailable'
        ? refused(answer.reason)
        : { result: 'unknown', reason: answer.reason, ...(answer.key === undefined ? {} : { key: answer.key }) };
    };
    try {
      return await (deps.ferrets.exclusive === undefined ? send() : deps.ferrets.exclusive(id, send));
    } catch (error) {
      if (startDenied) return { result: 'unknown', reason: 'the physical start permission was not obtained' };
      return reached ? { result: 'unknown', reason: reasonOf(error) } : refused(reasonOf(error));
    }
  };

  return {
    deliver: async request => {
      if (request.channel === 'mcp-channel') return await pushed(request);
      if (request.channel === 'typed') return await typed(request);
      if (request.channel === 'app-server') return await protocol(request);
      return refused(`this daemon has no ${request.channel} channel for the Tail host`);
    },
  };
}
