/**
 * THE TAIL HOST PROGRAM: what `fyd tails` runs once the daemon has launched it. The kernel's hosted entry finds this default
 * export through the generated registry (it names no package); this file opens what the process owns (its state folder, its
 * database, its transcript reader), asks the daemon to mask, and hands them to `createTailProcess`.
 *
 * It refuses to start (and says why) when the daemon named no state folder or the database cannot be opened: a host that
 * could not keep its log would serve a conversation that a crash loses.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BusPayload, BusRequestId, HostedHandler, HostedProgramFactory } from '@ferretry/kernel/contract/bus';
import { openLocalWorkerDb, SELF_CALLER } from '@ferretry/kernel/worker-db';
import { TAIL_LOG_SCHEMA } from '../daemon/lib/tail-log/schema.ts';
import { LAUNCH_LEDGER_FILE, LAUNCH_SCHEMA, launchLedger } from './adapters/launch-ledger.ts';
import { loopTurns } from './adapters/loop-turns.ts';
import { nodeTranscriptFiles } from './adapters/transcript-files.ts';
import { runnerOf, withStarts } from './lib/linked.ts';
import { createMaskSupply, type MaskTransport } from './lib/remote-masker.ts';
import { withOffer } from './lib/offer.ts';
import { createRowsClient } from './lib/rows-client.ts';
import { createStarts } from './lib/starts.ts';
import { createTailProcess } from './lib/process.ts';
import { transcriptRootsOf } from './lib/roots.ts';
import { TAIL_MASK_DEADLINE_MS, TAIL_STATE_FILE } from './lib/names.ts';
import type { TailHost } from './lib/host.ts';
import { mergeTailServices } from './lib/services.ts';

/** The reader's thread (`daemon/workers/tail-rows.worker.ts`, declared in the Ferrets manifest so the binary embeds it). */
const ROWS_WORKER_URL = new URL('../daemon/workers/tail-rows.worker.ts', import.meta.url);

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
    // Only a linked machine starts ferrets, so only it keeps a ledger of them.
    const consent = context.consent;
    const ledger =
      consent === undefined
        ? undefined
        : openLocalWorkerDb({ file: join(folder, LAUNCH_LEDGER_FILE), schema: LAUNCH_SCHEMA, clock: context.clock });
    if (ledger !== undefined && !ledger.ok) {
      db.close();
      return { refused: 'the Tail host could not open its launch ledger' };
    }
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
    const files = nodeTranscriptFiles({ roots: transcriptRootsOf(context.environment.ROOTS) });
    // One thread for every ferret's database, started with the first one that needs it. A host with no worker threads (a test) reads
    // no database: a ferret whose tail file is one is refused.
    const rows =
      context.workers === undefined
        ? undefined
        : createRowsClient({
            workers: context.workers,
            url: ROWS_WORKER_URL,
            files,
            clock: context.clock,
            warn: context.say,
          });
    const host: TailHost = createTailProcess({
      ...(rows === undefined ? {} : { rows: rows.source }),
      db,
      clock: context.clock,
      boot: randomUUID(),
      files,
      halves: context.halves as never,
      masker: masks,
      turn: loopTurns(),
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
    const offered = withOffer(host, context.offer);
    // Only on a linked machine. Where the machine cannot run ferrets, a start that consent allows is `not-available`.
    const linked =
      consent === undefined || ledger === undefined
        ? undefined
        : withStarts(offered, {
            starts: createStarts({
              ledger: launchLedger(ledger.value, SELF_CALLER),
              folder: consent.folder,
              ...(context.ferrets === undefined ? {} : { runner: runnerOf(context.ferrets) }),
              signedIn: async harness =>
                (await context.offer?.())?.logins.some(login => login.harness === harness && login.signedIn) === true,
              digest: text => createHash('sha256').update(text, 'utf8').digest('hex'),
              say: context.say,
              nowMs: () => context.clock.nowMs(),
            }),
            stops: consent.stops,
            clock: context.clock,
            say: context.say,
          });
    const served = linked ?? offered;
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
        linked?.start();
        host.start();
        void masks.probe();
        services.start();
      },
      // Both at once: a service whose stop is slow never holds up the tails' flush (its own wait is bounded).
      stop: async () => {
        linked?.stop();
        await Promise.all([
          services.stop(),
          (async () => {
            masks.stop();
            await host.stop();
            await rows?.stop();
            ledger?.value.close();
            db.close();
          })(),
        ]);
      },
    };
  },
};

export default program;
