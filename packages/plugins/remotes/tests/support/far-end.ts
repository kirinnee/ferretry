import type { Log } from '@ferretry/kernel/contract';
import { FrameLink, HostFrameSchema, type HostFrame, type WorkerFrame } from '../../contract/index.ts';
import { type LinkClose, type LiveWorker, WorkerRegistry } from '../../daemon/lib/registry.ts';
import { RemoteChannels } from '../../daemon/lib/channels.ts';
import { pipePair } from './pipe-pair.ts';

export const quietLog: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => quietLog };

/** A clock whose timers fire only when the test says so. */
export function manualClock() {
  const timers: { delayMs: number; run: () => void; live: boolean }[] = [];
  return {
    after: (delay: unknown, run: () => void) => {
      const timer = { delayMs: Number(delay), run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    fire: () => {
      for (const timer of timers.splice(0)) if (timer.live) timer.run();
    },
  };
}

/** One linked worker whose far end the test drives: the frames the daemon sent it, and a way to answer. */
export function linkedWorker(
  registry: WorkerRegistry,
  id: string,
  name: string,
  capabilities: LiveWorker['capabilities'] = ['browser'],
  proxyGuard: 2 | null = 2,
) {
  const [daemonEnd, workerEnd] = pipePair();
  const ended: LinkClose[] = [];
  const far = new FrameLink<HostFrame, WorkerFrame>(workerEnd, HostFrameSchema);
  const heard: HostFrame[] = [];
  far.onFrame(frame => heard.push(frame));
  const admitted = registry.admit(
    {
      id,
      name,
      capabilities,
      ...(proxyGuard === null ? {} : { proxyGuard }),
      linkedAt: '2026-12-19T09:00:00.000Z',
      bytes: daemonEnd,
      lane: () => daemonEnd,
      end: close => {
        ended.push(close);
        daemonEnd.close();
      },
    },
    () => undefined,
  );
  return { far, heard, ended, admitted, say: (frame: WorkerFrame) => far.send(frame), drop: () => workerEnd.close() };
}

export const hubOver = (registry: WorkerRegistry, clock = manualClock()) =>
  new RemoteChannels(registry, clock, quietLog);
