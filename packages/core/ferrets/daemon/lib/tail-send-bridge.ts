import type { BusPeer, BusRequestId, ProcessState } from '@ferretry/kernel/contract/bus';
import {
  type AttemptSettled,
  type SendProof,
  type TailsSendApi,
  ProofEventSchema,
  SendRequestSchema,
  SettledEventSchema,
  proofOf,
  settledOf,
  wireOfDeliver,
} from '../../contract/index.ts';
import type { TailSendAccess } from '../../contract/tail/send-access.ts';

type SendApi = TailsSendApi & { readonly streams: Record<never, never> };

interface Listeners {
  readonly settled: Set<(answer: AttemptSettled) => void>;
  readonly proof: Set<(proof: SendProof) => void>;
  readonly drained: Set<(file: string | undefined) => void>;
}
const tell = <T>(listeners: ReadonlySet<(value: T) => void> | undefined, value: T): void => {
  for (const listener of listeners ?? []) {
    try {
      listener(value);
    } catch {
      /* One consumer cannot discard another consumer's committed evidence. */
    }
  }
};

/** Keeps the process bus and its changing peers behind the ferret-scoped delivery contract. */
export function createTailSendBridge(deps: {
  readonly newId: () => BusRequestId;
  readonly stopped: (ferret: string) => boolean;
}) {
  const listeners = new Map<string, Listeners>();
  let current: { readonly peer: BusPeer<SendApi> } | undefined;
  let stopEvents: readonly (() => void)[] = [];
  const unlisten = (): void => {
    current = undefined;
    for (const stop of stopEvents) stop();
    stopEvents = [];
  };
  const slot = (ferret: string): Listeners => {
    let held = listeners.get(ferret);
    if (held === undefined) {
      held = { settled: new Set(), proof: new Set(), drained: new Set() };
      listeners.set(ferret, held);
    }
    return held;
  };
  const hear = <T>(ferret: string, kind: keyof Listeners, listener: (value: T) => void): (() => void) => {
    const held = slot(ferret);
    const set = held[kind] as Set<(value: T) => void>;
    set.add(listener);
    return () => {
      set.delete(listener);
      if (held.settled.size + held.proof.size + held.drained.size === 0 && listeners.get(ferret) === held)
        listeners.delete(ferret);
    };
  };
  return {
    port: (ferret: string): TailSendAccess => ({
      up: () => current !== undefined,
      deliver: async request => {
        const token = current;
        if (token === undefined) throw new Error('the Tail host is not reachable');
        const wire = SendRequestSchema.safeParse(wireOfDeliver(ferret, request));
        if (!wire.success) {
          tell(listeners.get(ferret)?.settled, {
            sendId: request.sendId,
            n: request.attempt.n,
            result: { result: 'refused', reason: 'the attempt does not fit the Tail handover; nothing was sent' },
          } satisfies AttemptSettled);
          return;
        }
        // Bus calls have the kernel's bounded request deadline. A timeout is uncertainty, never permission to retry bytes.
        const id = `${deps.newId()}:${ferret}` as BusRequestId;
        const answer = await token.peer.call(id, 'tails.send', wire.data);
        if (!answer.ok) {
          // A desired mirror window can precede its attach acknowledgement. Only this explicit no-tail answer proves
          // the runtime never received the attempt; a timeout or broken link remains uncertain.
          if (answer.error.code === 'refused' && answer.error.reason === 'no-tail') {
            tell(listeners.get(ferret)?.settled, {
              sendId: request.sendId,
              n: request.attempt.n,
              result: { result: 'refused', reason: 'the Tail host has not attached this ferret; nothing was sent' },
            } satisfies AttemptSettled);
            return;
          }
          throw new Error('the Tail host did not confirm this handover');
        }
      },
      onSettled: listener => hear(ferret, 'settled', listener),
      onProof: listener => hear(ferret, 'proof', listener),
      onDrained: listener => hear(ferret, 'drained', listener),
    }),
    onState: (state: ProcessState, peer: () => BusPeer<SendApi>): void => {
      unlisten();
      if (state !== 'up') return;
      const token = { peer: peer() };
      current = token;
      stopEvents = [
        token.peer.onEvent('tails.settled', body => {
          if (current !== token) return;
          const parsed = SettledEventSchema.safeParse(body);
          if (parsed.success) tell(listeners.get(parsed.data.ferretId)?.settled, settledOf(parsed.data));
        }),
        token.peer.onEvent('tails.proof', body => {
          if (current !== token) return;
          const parsed = ProofEventSchema.safeParse(body);
          if (parsed.success) tell(listeners.get(parsed.data.ferretId)?.proof, proofOf(parsed.data));
        }),
      ];
    },
    drained: (ferret: string, file: string | undefined): void => {
      if (file !== undefined && deps.stopped(ferret)) tell(listeners.get(ferret)?.drained, file);
    },
    stop: (): void => {
      unlisten();
      listeners.clear();
    },
  };
}
