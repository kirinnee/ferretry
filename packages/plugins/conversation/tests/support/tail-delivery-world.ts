import {
  AGENT_ORIGIN,
  type AttemptSettled,
  type DeliverRequest,
  type HarnessPaneDelivery,
  type HarnessProtocolSendResult,
  type SendProof,
  type TailDeliveryRequest,
  type TailEvent,
  type TailRecord,
} from '@ferretry/core-ferrets/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import { fixedClock, MemoryStateFolder } from '@ferretry/kernel/testing';
import { err, ok } from '@ferretry/std';
import { foldQueue, KeyedSerialExecutor, parseSessionId, type QueueEvent } from '@ferretry/core-mailbox/contract';
import { AttemptsFile } from '../../../../core/mailbox/contract/attempts.state.ts';
import { AttemptStores } from '../../../../core/mailbox/daemon/adapters/attempt-stores.ts';
import { buildNativeSendHalf } from '../../../../core/mailbox/daemon/native-wiring.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../../core/mailbox/daemon/send-half.ts';
import { SessionQueueService } from '../../../../core/mailbox/daemon/lib/queue/service.ts';
import { createTailDelivery } from '../../../../core/mailbox/daemon/tail-delivery.ts';
import { ledgerDelivery } from '../../../../core/mailbox/daemon/lib/attempts/executor.ts';
import { SENDS_STATE } from '../../contract/index.ts';
import { StateSendLedger } from '../../daemon/delivery/adapters/state-send-ledger.ts';

export interface TailFault {
  readonly typed?: boolean;
  readonly refuse?: boolean;
  readonly unknown?: boolean;
  readonly dropAck?: boolean;
  readonly missingIdentity?: boolean;
}

/** Real public/attempt writers, production composition and M7; only the physical harness and Tail transport are controlled. */
export function tailDeliveryWorld(
  options: {
    readonly throughTail?: boolean;
    readonly remote?: boolean;
    readonly mainState?: StatePort;
    readonly attemptState?: StatePort;
    /** A harness's own protocol send, in place of the invented one: its server, not this world, then holds what arrived. */
    readonly protocol?: (text: string) => Promise<HarnessProtocolSendResult>;
  } = {},
) {
  const id = parseSessionId('invented-recipient');
  const clock = fixedClock();
  const mainFolder = new MemoryStateFolder();
  const attemptFolder = new MemoryStateFolder();
  const state = options.attemptState ?? attemptFolder.port([AttemptsFile]);
  const ledger = new StateSendLedger(options.mainState ?? mainFolder.port([SENDS_STATE]), clock);
  const latencies = new Map<string, { accepted: number; handed?: number; typed?: number }>();
  const accept = ledger.accept.bind(ledger);
  ledger.accept = async (...args) => {
    const answer = await accept(...args);
    if (answer.created) latencies.set(args[1].sendId, { accepted: performance.now() });
    return answer;
  };
  const mutation = new KeyedSerialExecutor();
  const answers = new Set<(answer: AttemptSettled) => void>();
  const proofs = new Set<(proof: SendProof) => void>();
  const listeners = new Set<(event: TailEvent) => void>();
  const records: TailRecord[] = [];
  const jobs = new Set<Promise<void>>();
  const physical = new Map<string, number>();
  const receipts = new Map<string, { readonly record: TailRecord; readonly sendId: string }>();
  const requests: TailDeliveryRequest[] = [];
  const executionOrder: string[] = [];
  const notices: string[] = [];
  const physicalEvents: { sendId: string; active: string; typed: boolean }[] = [];
  const faults = new Map<string, TailFault>();
  const queueEvents: QueueEvent[] = [];
  let active = '';
  let launch: 'typed' | 'app-server' = 'app-server';
  let identity: string | undefined = 'invented-live-process';
  let linked = true;
  let followed = true;
  let currentPhysical: TailDeliveryRequest | undefined;
  let sequence = 0;
  let wired: ReturnType<typeof buildNativeSendHalf> | undefined;
  let send: ReturnType<typeof buildSendHalf>;
  let attempts: AttemptStores;
  let bridge: ReturnType<typeof ledgerDelivery>;
  const view = {
    all: () => records,
    subscribe: (listener: (event: TailEvent) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const physicalReceipt = (text: string, typed: boolean): void => {
    const sendId = currentPhysical?.sendId ?? active;
    const fault = faults.get(sendId);
    if (fault?.refuse === true) return;
    const timing = latencies.get(sendId);
    if (timing !== undefined) timing.typed = performance.now();
    physical.set(sendId, (physical.get(sendId) ?? 0) + 1);
    physicalEvents.push({ sendId, active, typed });
    executionOrder.push(sendId);
    sequence += 1;
    receipts.set(sendId, {
      sendId,
      record: {
        recordId: `invented-record-${sendId}`,
        version: { epoch: 1, seq: sequence },
        kind: 'user',
        text,
        at: clock.now(),
        source: {
          via: 'transcript',
          identity: '0123456789abcdef',
          offset: sequence * 100,
          length: Math.max(1, Buffer.byteLength(text)),
        },
        ...(typed ? {} : { sent: { key: `invented-key-${sendId}`, via: 'protocol-echo' as const } }),
      },
    });
  };
  const ferrets = {
    get: async () => ({
      id,
      state: 'working',
      mode: 'interactive',
      harness: 'codex',
      ...(options.remote === false ? {} : { machine: 'invented-other-host' }),
    }),
    list: async () => [],
    tailView: () => (followed ? view : undefined),
    tailSend: () => ({
      up: () => linked,
      onDrained: () => () => {},
      onSettled: (listener: (answer: AttemptSettled) => void) => {
        answers.add(listener);
        return () => {
          answers.delete(listener);
        };
      },
      onProof: (listener: (proof: SendProof) => void) => {
        proofs.add(listener);
        return () => {
          proofs.delete(listener);
        };
      },
      deliver: async (request: DeliverRequest) => {
        const handed: TailDeliveryRequest = {
          ferretId: id as never,
          sendId: request.sendId,
          n: request.attempt.n,
          channel: request.attempt.channel,
          text: request.text,
        };
        const timing = latencies.get(handed.sendId);
        if (timing !== undefined) timing.handed = performance.now();
        requests.push(handed);
        const job = bridge.deliver(handed).then(result => {
          if (faults.get(handed.sendId)?.dropAck === true) return;
          for (const listener of answers) listener({ sendId: handed.sendId, n: handed.n, result });
        });
        jobs.add(job);
        void job.finally(() => jobs.delete(job));
      },
    }),
    exclusive: async (_id: string, work: () => Promise<unknown>) => await mutation.run(id, work),
    turns: async () => ({ write: async () => ({ turn: ++sequence, file: `/invented/turn-${sequence}.md` }) }),
    harness: async () => ({
      deliveryChannel: async () => launch,
      processIdentity: async () => identity,
      observe: async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false, queueEmpty: true }),
      heldAt: async () => ok(undefined),
      sendProtocol: async (text: string) => {
        if (options.protocol !== undefined) return await options.protocol(text);
        const sendId = currentPhysical?.sendId ?? active;
        const fault = faults.get(sendId);
        if (fault?.refuse === true) return { outcome: 'unavailable', reason: 'Invented proven zero-byte refusal.' };
        physicalReceipt(text, false);
        return fault?.unknown === true
          ? { outcome: 'uncertain', reason: 'Invented lost answer.', key: `invented-key-${sendId}` }
          : { outcome: 'handed', key: `invented-key-${sendId}` };
      },
      deliver: async (delivery: HarnessPaneDelivery) => {
        if (faults.get(active)?.refuse === true) return err({ refused: 'not_ready', why: 'busy' });
        await delivery.beforeWrite?.();
        physicalReceipt(delivery.text, true);
        return ok({});
      },
      queue: async () => ok('held'),
    }),
  };
  const start = () => {
    attempts = new AttemptStores({
      state,
      purgeDone: async () => false,
      yieldToLoop: async () => {},
      projectionChanged: () => wired?.coordinator.changed(id),
      warn: () => {},
    });
    const queueStore = {
      messages: async () => foldQueue(queueEvents),
      append: async (_id: string, event: QueueEvent) => {
        queueEvents.push(event);
      },
    };
    const queue = new SessionQueueService({ store: queueStore, clock, serial: new KeyedSerialExecutor() });
    const deps = {
      kernel: {
        clock,
        ids: { mint: () => `invented-child-${++sequence}` },
        log: { info: () => {}, warn: () => {}, error: () => {} },
        redaction: {
          read: async (read: (scope: { text: (text: string) => string }) => unknown) =>
            await read({ text: text => text }),
        },
      },
      ferrets,
      ledger,
      queue,
      queueStore,
      clock,
      gate: { send: true, interrupt: true },
      channel: {},
      transformMessage: async ({ text }: { text: string }) => ok({ text }),
      boundaries: { markInterrupted: () => {} },
      evidence: { read: async () => ({ readable: true, inputs: [] }) },
      askedQuestion: async () => undefined,
      keepFrame: async () => '/invented/frame',
      stamp: async () => 'absent',
      notify: async (text: string) => {
        notices.push(text);
      },
    } as unknown as SendHalfDeps;
    wired = options.throughTail === false ? undefined : buildNativeSendHalf(deps, attempts);
    send = wired?.send ?? buildSendHalf(deps);
    bridge = ledgerDelivery({
      open: async ferret => await attempts.open(ferret),
      owns: async request =>
        (await ledger.list(id)).some(
          row => row.sendId === request.sendId && row.owner === 'tail' && ['accepted', 'queued'].includes(row.fate),
        ),
      delivery: claim =>
        createTailDelivery({
          ferrets: deps.ferrets,
          sleep: async () => {},
          beforePhysical: async request => {
            await claim(request);
            currentPhysical = request;
          },
          expectedProcess: async request =>
            (await (await attempts.open(request.ferretId)).get(request.sendId))?.attempts.find(a => a.n === request.n)
              ?.processIdentity,
        }),
    });
  };
  const flush = async () => {
    for (let turn = 0; turn < 10; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
  };
  const drain = async () => {
    await Promise.all(jobs);
    await flush();
    await clock.advance(0);
    await flush();
  };
  start();
  return {
    id,
    clock,
    physical,
    physicalEvents,
    receipts,
    requests,
    executionOrder,
    mainFolder,
    attemptFolder,
    notices,
    latencies,
    rows: async () => await ledger.list(id),
    submit: async (sendId: string, text: string, fault: TailFault = {}) => {
      active = sendId;
      faults.set(sendId, fault);
      launch = fault.typed === true ? 'typed' : 'app-server';
      identity = fault.missingIdentity === true ? undefined : 'invented-live-process';
      currentPhysical = undefined;
      return await send.submit(id, { sendId, message: text, origin: AGENT_ORIGIN, notice: true });
    },
    show: async (sendId: string, duplicate = false) => {
      const receipt = receipts.get(sendId);
      if (receipt === undefined) return;
      records.push(receipt.record);
      for (const listener of listeners) listener({ type: 'record', record: receipt.record });
      if (duplicate) for (const listener of listeners) listener({ type: 'record', record: receipt.record });
      await drain();
    },
    /** A record the harness's own transcript showed, as the Tail publishes it. */
    publish: async (record: TailRecord) => {
      records.push(record);
      for (const listener of listeners) listener({ type: 'record', record });
      await drain();
    },
    repeatPhysical: async (request: TailDeliveryRequest) => await bridge.deliver(request),
    drain,
    host: (up: boolean) => {
      linked = up;
      wired?.coordinator.changed(id);
    },
    /** Whether the Tail host is up and has this ferret's window: a daemon's boot look runs before it is. */
    follow: (up: boolean) => {
      followed = up;
    },
    restoreIdentity: () => {
      identity = 'invented-live-process';
      wired?.coordinator.changed(id);
    },
    restart: async () => {
      await drain();
      wired?.coordinator.dispose();
      await send.stop();
      start();
      await wired?.coordinator.trackerRows(id, await ledger.list(id));
      await drain();
    },
    stop: async () => {
      await drain();
      wired?.coordinator.dispose();
      await send.stop();
    },
  };
}
