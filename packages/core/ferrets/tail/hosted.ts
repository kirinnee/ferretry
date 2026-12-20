/**
 * THE TAIL HOST PROGRAM: what `fyd tails` runs once the daemon has launched it. The kernel's hosted entry finds this default
 * export through the generated registry (it names no package); this file opens what the process owns (its state folder, its
 * database, its transcript reader), asks the daemon to mask, and hands them to `createTailProcess`.
 *
 * It refuses to start (and says why) when the daemon named no state folder or the database cannot be opened: a host that
 * could not keep its log would serve a conversation that a crash loses.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BusPayload, BusRequestId, HostedHandler, HostedProgramFactory } from '@ferretry/kernel/contract/bus';
import { openLocalWorkerDb } from '@ferretry/kernel/worker-db';
import { TAIL_LOG_SCHEMA } from '../daemon/lib/tail-log/schema.ts';
import { nodeTranscriptFiles } from './adapters/transcript-files.ts';
import { createMaskSupply, type MaskTransport } from './lib/remote-masker.ts';
import { withOffer } from './lib/offer.ts';
import { createTailProcess } from './lib/process.ts';
import { transcriptRootsOf } from './lib/roots.ts';
import { TAIL_MASK_DEADLINE_MS, TAIL_STATE_FILE } from './lib/names.ts';
import type { TailHost } from './lib/host.ts';
import { mergeTailServices } from './lib/services.ts';

const program: HostedProgramFactory = {
  word: 'tails',
  owner: 'ferrets',
  build: async context => {
    const folder = context.environment.STATE;
    if (folder === undefined || folder.length === 0)
      return { refused: 'the daemon named no state folder for the Tail host' };
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
    } catch {
      return { refused: 'the Tail host could not make its state folder' };
    }
    const opened = openLocalWorkerDb({
      file: join(folder, TAIL_STATE_FILE),
      schema: TAIL_LOG_SCHEMA,
      clock: context.clock,
    });
    if (!opened.ok) {
      const why = opened.error.kind === 'failed' ? `: ${opened.error.message}` : '';
      return { refused: `the Tail host could not open its tail log${why}` };
    }
    const db = opened.value;
    const transport: MaskTransport = {
      ask: (ferret, texts) =>
        context.host(
          `mask-${randomUUID()}` as BusRequestId,
          'redaction.mask',
          { ferret, texts },
          {
            deadlineMs: TAIL_MASK_DEADLINE_MS,
          },
        ) as Promise<ReturnType<MaskTransport['ask']> extends Promise<infer R> ? R : never>,
    };
    // One masker per ferret, so each request names whose secrets apply; they share one transport and one readiness.
    const masks = createMaskSupply({ transport, clock: context.clock });
    const host: TailHost = createTailProcess({
      db,
      clock: context.clock,
      boot: randomUUID(),
      files: nodeTranscriptFiles({ roots: transcriptRootsOf(context.environment.ROOTS) }),
      halves: context.halves as never,
      masker: masks,
      emit: event => context.announce('tails.registers', event as unknown as BusPayload),
      send: {
        // `context.announce` drops an event while the bus is not up and cannot say so: such an attempt waits out its deadline as unknown, never refused.
        deliver: event => {
          context.announce('tails.deliver', event as unknown as BusPayload);
          return true;
        },
        settled: event => context.announce('tails.settled', event as unknown as BusPayload),
        proof: event => context.announce('tails.proof', event as unknown as BusPayload),
      },
    });
    const served = withOffer(host, context.offer);
    // Other plugins' services (the MCP wrappers) answer beside the tails; neither one's failure stops the other.
    const services = mergeTailServices({
      halves: context.halves,
      context,
      taken: new Set([...Object.keys(served.methods), ...Object.keys(served.handlers)]),
    });
    return {
      methods: { ...services.methods, ...served.methods },
      handlers: { ...services.handlers, ...(served.handlers as unknown as Record<string, HostedHandler>) },
      sources: host.sources as never,
      // A tails start failure ends the process (the supervisor starts it again); a service fails alone, said once.
      start: () => {
        host.start();
        void masks.probe();
        services.start();
      },
      // Both at once: a service whose stop is slow never holds up the tails' flush (its own wait is bounded).
      stop: async () => {
        await Promise.all([
          services.stop(),
          (async () => {
            masks.stop();
            await host.stop();
            db.close();
          })(),
        ]);
      },
    };
  },
};

export default program;
