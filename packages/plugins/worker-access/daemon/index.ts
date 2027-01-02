import { randomBytes } from 'node:crypto';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import { EMPTY_LEDGER, WorkerAccessChanged, WorkerAccessLedger } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { AddedNames } from './adapters/added-names.ts';
import { asksOf } from './adapters/asks.ts';
import { paneWords } from './adapters/pane-words.ts';
import { ferretsOf } from './adapters/ferrets.ts';
import { taughtSource } from './lib/launch.ts';
import { CommandLog } from './lib/log.ts';
import { WorkerPages } from './lib/pages.ts';
import type { RunsPorts } from './lib/runs.ts';
import { Runs } from './lib/runs.ts';
import { WorkerAccess } from './lib/service.ts';
import { WorkerTerminals } from './lib/terminals.ts';
import { workerAccessRoutes } from './routes.ts';

/** Commands on worker computers (daemon half): who may, each one written down before it leaves, and what ends it. */
export default implementDaemon(manifest, {
  build({ kernel, needs, uses }) {
    const { commands, pages: remotePages } = needs.remotes;
    if (commands === undefined || remotePages === undefined)
      throw new Error('the remotes plugin did not lend its commands and pages to worker-access');
    const after = (ms: number, run: () => void) => kernel.clock.after(milliseconds(Math.max(0, Math.ceil(ms))), run);
    const runs: RunsPorts = { after, redaction: async fn => await kernel.redaction.read(fn) };
    const changed = () => kernel.events.publish(WorkerAccessChanged, { at: kernel.clock.nowMs() });
    const names = new AddedNames(async () => (await uses.access.current()?.devices()) ?? [], {
      learned: changed,
      warn: line => kernel.log.warn(line),
    });
    const ferrets = ferretsOf(needs.ferrets);
    const log = new CommandLog(kernel.state);
    const access = new WorkerAccess(
      {
        ...runs,
        commands,
        addedAs: names.of,
        nowMs: () => kernel.clock.nowMs(),
        forwardMs: () => performance.now(),
        once: () => randomBytes(12).toString('hex'),
        ferrets,
        asks: asksOf(needs.asks),
        paired: async () => {
          const devices = await uses.access.current()?.devices();
          if (devices === undefined) throw new Error('the list of paired devices is not there');
          return new Set(devices.map(({ id }) => id));
        },
        ledger: {
          read: async () => {
            const read = await kernel.state.read(WorkerAccessLedger);
            if (!read.ok)
              kernel.log.error('the notes of the grants on worker computers could not be read; every grant ends');
            return read.ok ? (read.value ?? EMPTY_LEDGER) : EMPTY_LEDGER;
          },
          write: async ledger => await kernel.state.write(WorkerAccessLedger, ledger),
        },
        security: async ({ actor, ...line }) =>
          await needs.gate.audit({
            ...line,
            ...(actor === undefined ? { actor: { kind: 'host' }, cause: 'daemon' } : { actor }),
          }),
        changed,
        warn: line => kernel.log.warn(line),
      },
      log,
      new Runs(runs),
    );
    const words = paneWords(kernel.state);
    const terminals = new WorkerTerminals(
      {
        commands,
        bridge: () => {
          const api = uses.terminals.current();
          return api?.bridge?.bind(api);
        },
        words,
        ferretName: ferrets.name,
        nowMs: () => kernel.clock.nowMs(),
        after,
        once: () => randomBytes(12).toString('hex'),
        warn: line => kernel.log.warn(line),
      },
      access,
      log,
    );
    const pages = new WorkerPages(
      {
        pages: remotePages,
        places: () => uses.browsers.current()?.places,
        ferretName: ferrets.name,
        nowMs: () => kernel.clock.nowMs(),
        once: () => randomBytes(12).toString('hex'),
        warn: line => kernel.log.warn(line),
      },
      access,
      log,
    );
    return {
      routes: workerAccessRoutes(access, terminals, pages),
      sockets: { 'GET /v1/worker-access/terminal-line': async () => async pane => terminals.line(pane) },
      subscribers: {
        'access.devices-changed': async ({ device, change }) => {
          if (change === 'revoked' || change === 'expired') await access.deviceGone(device);
          if (change !== 'grants') await names.read();
        },
        'asks.v2.changed': async ({ ask }) => await access.asksChanged(ask),
      },
      hooks: {
        'ferret.changed': async ({ ferret, state, replacing }) => {
          if (state === 'stopped' && replacing !== true) await access.ferretChanged(ferret);
        },
        'launch.parts': () => [
          { id: 'worker-commands', item: taughtSource(() => commands.workers().some(worker => worker.relay)) },
        ],
      },
      beforeListen: async () => {
        // The notes of who may still run there come first: a worker that links is told them. A name can come a moment later.
        await access.start();
        await names.read();
        await words.sweep();
      },
    };
  },
});
