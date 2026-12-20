import { fixedClock } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import type { FerretId, DeliverRequest, HostReturn } from '../../../../contract/index.ts';
import { createLinkState, type LinkState } from '../../../../daemon/lib/link-state/index.ts';
import type { AttemptSettling, ApprovalRaising, MirrorResuming } from '../../../../daemon/lib/link-state/ports.ts';

/** A task whose answer the test hands over by hand. */
export const gate = <T = void>() => {
  let release!: (value: T) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { promise, release, fail };
};

/** An instant from its ISO text. */
export const at = (iso: string): Instant => iso as Instant;
export const ferret = 'f-1' as FerretId;
export const back = (boot: string): HostReturn => ({ boot, resume: [] });

export const request = (sendId: string, n = 1, text = `words of ${sendId}`): DeliverRequest => ({
  sendId,
  attempt: { n, channel: 'typed', phase: 'prepared', at: '2026-11-06T09:00:00.000Z' as Instant },
  text,
});

/** Every call the library made, in order, so a test reads the sequence. */
export function rig(over: { handing?: (host: string, send: string) => Promise<void> } = {}) {
  const calls: string[] = [];
  const said: string[] = [];
  const clock = fixedClock();
  const behaviour = {
    wanted: async (_request: DeliverRequest): Promise<boolean> => true,
    returned: async (): Promise<void> => undefined,
    dropped: async (): Promise<void> => undefined,
    raise: async (): Promise<void> => undefined,
    resume: async (): Promise<void> => undefined,
    failed: async (): Promise<void> => undefined,
    refused: async (): Promise<void> => undefined,
  };
  const attempts: AttemptSettling = {
    dropped: async host => {
      calls.push(`dropped ${host}`);
      await behaviour.dropped();
    },
    returned: async host => {
      calls.push(`settle ${host}`);
      await behaviour.returned();
    },
    wanted: async request => {
      calls.push(`wanted ${request.sendId}#${request.attempt.n}`);
      return await behaviour.wanted(request);
    },
    failed: async (request, reason) => {
      calls.push(`failed ${request.sendId} ${reason}`);
      await behaviour.failed();
    },
    refused: async (request, reason) => {
      calls.push(`refused ${request.sendId}#${request.attempt.n} ${reason}`);
      await behaviour.refused();
    },
  };
  const approvals: ApprovalRaising = {
    raiseAgain: async host => {
      calls.push(`approvals ${host}`);
      await behaviour.raise();
    },
  };
  const mirror: MirrorResuming = {
    resume: async (host, ret, bootChanged) => {
      calls.push(`mirror ${host} ${ret.boot} ${bootChanged ? 'new-boot' : 'same-boot'}`);
      await behaviour.resume();
    },
  };
  const service: LinkState = createLinkState({
    clock,
    hand: async (host, _ferret, send) => {
      calls.push(`hand ${host} ${send.sendId}#${send.attempt.n}`);
      await over.handing?.(host, send.sendId);
    },
    attempts,
    approvals,
    mirror,
    say: line => said.push(line),
  });
  return { service, calls, said, clock, behaviour };
}
