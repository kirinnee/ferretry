import type { SessionSendService } from '../delivery/service.ts';

type GuardedAct = 'reattempt' | 'cancel' | 'submit' | 'resubmit' | 'resubmitStuck';
type SendActs = Pick<SessionSendService, keyof SessionSendService>;
export type TailActGate = {
  readonly [K in GuardedAct]: (
    ...args: [...Parameters<SessionSendService[K]>, ordinary: () => ReturnType<SessionSendService[K]>]
  ) => ReturnType<SessionSendService[K]>;
};

/** No delegate preserves the existing object. Owned acts decide before an ordinary pane method can run. */
export function guardedSendActs(base: SendActs, tail: TailActGate | undefined): SendActs {
  if (tail === undefined) return base;
  return {
    send: base.send.bind(base),
    authorize: base.authorize.bind(base),
    releaseHeld: base.releaseHeld.bind(base),
    finishOwnDraft: base.finishOwnDraft.bind(base),
    resolveDraft: base.resolveDraft.bind(base),
    retractedDraft: base.retractedDraft.bind(base),
    reattempt: async (id, sendId, options) =>
      await tail.reattempt(id, sendId, options, async () => await base.reattempt(id, sendId, options)),
    cancel: async (id, sendId) => await tail.cancel(id, sendId, async () => await base.cancel(id, sendId)),
    submit: async (id, sendId) => await tail.submit(id, sendId, async () => await base.submit(id, sendId)),
    resubmit: async (id, sendId) => await tail.resubmit(id, sendId, async () => await base.resubmit(id, sendId)),
    resubmitStuck: async (id, sendId) =>
      await tail.resubmitStuck(id, sendId, async () => await base.resubmitStuck(id, sendId)),
  };
}
