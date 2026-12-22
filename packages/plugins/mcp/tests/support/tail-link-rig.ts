import type { BusPeer, BusResult, ProcessState } from '@ferretry/kernel/contract/bus';
import type { McpTailApi, McpWrapperEvent, TailWrapperLink } from '../../contract/index.ts';
import { LinkWrapperLauncher, type TailPlacement } from '../../daemon/lib/tail/link-wrapper.ts';
import { FakeClock, settle } from './wrapper-fakes.ts';

export const answered = { ok: true, value: null } as const;
export const refusedBy = (sentence: string): BusResult<null> => ({
  ok: false,
  error: { code: 'refused', reason: 'x', sentence },
});

export interface Call {
  readonly method: string;
  readonly id: string;
  readonly body: unknown;
}

/** A host link whose peer records every call, answers from a script (or by method), and can push events. */
export function linkRig(
  options: { placement?: TailPlacement; allow?: () => boolean; state?: ProcessState; noPeer?: boolean } = {},
) {
  const calls: Call[] = [];
  /** The one-time `mcp.wrapper.reset` a daemon sends before its first start: kept apart so a start's own calls read as they did. */
  const resets: Call[] = [];
  const said: string[] = [];
  const answers: Array<(call: Call) => Promise<BusResult<null>> | BusResult<null>> = [];
  /** What a method answers when no scripted answer is waiting. */
  const byMethod = new Map<string, (call: Call) => Promise<BusResult<null>> | BusResult<null>>();
  const listeners = new Map<string, (body: unknown) => void>();
  const cancelled: string[] = [];
  let peerGone = options.noPeer === true;
  const peer = {
    call: async (id: string, method: string, body: unknown) => {
      const call = { id, method, body };
      // The reset answers by its own method (default: yes) and never takes a scripted answer meant for a start or a send.
      if (method === 'mcp.wrapper.reset') {
        resets.push(call);
        return (byMethod.get(method) ?? (() => answered))(call);
      }
      calls.push(call);
      return (answers.shift() ?? byMethod.get(method) ?? (() => answered))(call);
    },
    cancel: () => undefined,
    onEvent: (topic: string, listener: (body: unknown) => void) => {
      listeners.set(topic, listener);
      return () => void cancelled.push(topic);
    },
    open: () => () => undefined,
  } as unknown as BusPeer<McpTailApi>;
  let notify: (state: ProcessState) => void = () => undefined;
  const link: TailWrapperLink = {
    peer: () => (peerGone ? undefined : peer),
    onState: listener => {
      notify = listener;
      listener(options.state ?? 'up');
      return () => void cancelled.push('state');
    },
  };
  const clock = new FakeClock();
  const launcher = new LinkWrapperLauncher({
    link,
    placement: options.placement ?? 'this-machine',
    ...(options.allow === undefined ? {} : { ownerAllowsRemoteTokens: options.allow }),
    boot: 'b1',
    clock,
    say: line => said.push(line),
  });
  const events: McpWrapperEvent[] = [];
  const start = () => launcher.start(event => events.push(event));
  return {
    link,
    launcher,
    start,
    calls,
    resets,
    said,
    answers,
    byMethod,
    events,
    clock,
    settle,
    emit: (topic: string, body: unknown) => listeners.get(topic)?.(body),
    state: (state: ProcessState) => notify(state),
    cancelled,
    losePeer: () => {
      peerGone = true;
    },
  };
}
