/**
 * Asks' daemon half (§2.2): every question for the owner and the owner's answers, in one database (`asks.sqlite`, on a
 * worker thread of its own). What another subsystem owns is a seam here, and each says what it does meanwhile:
 *
 * - **Answers into a ferret's terminal**: typing into a ferret is Conversation's, provided under `ask.delivery:ferret`;
 *   unprovided, answers wait in the store's outbox, never lost, and shown as held.
 * - **Which ferrets exist, who started whom, a ferret's focus task**: Ferrets and Board provide them under
 *   `agenda.context`. With Ferrets off no ferret has a board and no raise is accepted; with Board off an ask keeps the
 *   task it was raised with.
 */
import { implementDaemon, perNeeder } from '@ferretry/kernel/manifest';
import { openWorkerDb } from '@ferretry/kernel/worker-db';
import { milliseconds } from '@ferretry/std';
import { AgendaContext, AskDeliveries } from '../contract/index.ts';
import { agendaContext } from './adapters/agenda-context.ts';
import manifest from '../manifest.ts';
import { AskAnsweredV2, AskArchivedV2, AsksChangedV2, AsksDbFile } from '../contract/v2/index.ts';
import { OutboxDrainer } from './lib/drainer.ts';
import { asksArchivable } from './lib/retention/index.ts';
import { AsksService } from './lib/service.ts';
import { AsksStore } from './adapters/store/asks-store.ts';
import { lazyDb } from './adapters/store/lazy-db.ts';
import { AsksRetentionDb } from './adapters/store/retention-db.ts';
import { AsksSummaryDb } from './adapters/store/summary-db.ts';
import { AgendaSummarySource } from './lib/sync/agenda-summary.ts';
import { askRoutes } from './lib/routes/ask-routes.ts';
import { isAncestorOf } from './lib/sub-ferret/index.ts';

/** The asks database's worker program: `fyd --check` starts it, and a compiled binary embeds it beside the entry. */
const ASKS_DB_WORKER_URL = new URL('./workers/asks.worker.ts', import.meta.url);
/** How often the asks outbox (answers waiting to be typed into a ferret) is drained, snoozes are woken, and old request rows are swept. */
const OUTBOX_DRAIN_MS = 5_000;
const SNOOZE_WAKE_MS = 30_000;
const DB_SWEEP_MS = 24 * 60 * 60 * 1_000;
/** A burst of changes is one reload of the agenda summary, this long after the first. */
const SYNC_COALESCE_MS = 100;

/** The two plugins whose Asks view can tell a ferret something: the Vault (a request ended) and Accounts ("Not me"). */
const TELLING_PLUGINS: ReadonlySet<string> = new Set(['vault', 'accounts']);

export default implementDaemon(manifest, {
  workers: { 'asks-db': ASKS_DB_WORKER_URL },
  build({ kernel, hooks }) {
    const { clock } = kernel;
    const warn = (message: string): void => kernel.log.warn(message);
    const now = (): string => String(clock.now());

    // Lineage and task context are Ferrets' and Board's (`agenda.context`), read at each call; an answer that cannot be had
    // is the safe side of its question (see `agendaContext`).
    const context = agendaContext(key => hooks.provider(AgendaContext, key));

    // The machine's one agenda in asks.sqlite, on a worker thread of its own. A damaged file is told once
    // here and answered to every call as a typed failure; it is never read as empty.
    const opening = openWorkerDb({ workers: kernel.workers, url: ASKS_DB_WORKER_URL, def: AsksDbFile, clock });
    opening.catch((error: unknown) => kernel.log.error('asks.sqlite could not be opened', { error: String(error) }));
    const store = new AsksStore(lazyDb(opening));
    // The agenda summary a device follows (Device Sync): reloaded after every change the store announces.
    const summary = new AgendaSummarySource({
      count: async () => await new AsksSummaryDb(store).count(now()),
      epoch: clock.nowMs(),
      defer: run => void clock.after(milliseconds(SYNC_COALESCE_MS), run),
      after: (run, ms) => void clock.after(milliseconds(ms), run),
      warn,
    });
    const announceChanged = (payload: { readonly ask?: string }): void => {
      kernel.events.publish(AsksChangedV2, payload);
      summary.changed();
    };
    const v2 = new AsksService({
      store,
      redaction: kernel.redaction,
      reach: context.reach,
      lineage: { isLeadOf: async (lead, ferret) => await isAncestorOf(context.subFerrets, lead, ferret) },
      clock: {
        now,
        nowMs: () => clock.nowMs(),
        after: (ms, fn) => clock.after(milliseconds(ms), fn),
        yieldToLoop: () => clock.sleep(milliseconds(0)),
      },
      publish: {
        answered: payload => kernel.events.publish(AskAnsweredV2, payload),
        changed: announceChanged,
      },
      tellers: TELLING_PLUGINS,
      warn,
    });
    const drainer = new OutboxDrainer({
      store,
      delivery: () => {
        const found = hooks.provider(AskDeliveries, 'ferret');
        return found === 'unavailable' ? undefined : found;
      },
      nowMs: () => clock.nowMs(),
      warn,
    });
    // The marks left from before a restart (a crash, the last writes before a stop) are taken with no write and no search.
    kernel.jobs.add({
      id: 'asks-search-index',
      schedule: { onceAfterStart: true },
      run: async () => {
        v2.kickSearchIndex();
      },
    });
    kernel.lifecycle.onStop(async () => await v2.closeSearchIndex());
    kernel.jobs.add({
      id: 'asks-sync-summary',
      schedule: { onceAfterStart: true },
      run: async () => await summary.load(),
    });
    kernel.jobs.add({
      id: 'asks-drain',
      schedule: { every: milliseconds(OUTBOX_DRAIN_MS) },
      run: async signal => void (await drainer.drain(signal)),
    });
    kernel.jobs.add({
      id: 'asks-wake',
      schedule: { every: milliseconds(SNOOZE_WAKE_MS) },
      run: async () => void (await v2.wake()),
    });
    kernel.jobs.add({
      id: 'asks-sweep',
      schedule: { every: milliseconds(DB_SWEEP_MS) },
      run: async () => void (await store.db.sweep()),
    });

    // Retention (CORE-20, R1) takes the ask kind from here: answered and dismissed asks leave every default list after the
    // kernel's age (7 d), keep their last version and still open by reference. The host withdraws the offer on stop.
    kernel.lifecycle.onStop(
      kernel.retention.offer(
        asksArchivable({
          store: new AsksRetentionDb(store),
          publish: {
            changed: announceChanged,
            archived: payload => kernel.events.publish(AskArchivedV2, payload),
          },
        }),
      ),
    );

    return {
      hooks: { 'sync.objects': () => [{ id: 'agenda', item: summary }] },
      routes: {
        ...askRoutes(
          v2,
          { sessions: context.sessions, subFerrets: context.subFerrets, focus: context.focus, reach: context.reach },
          { now },
        ),
      },
      provides: {
        // Typing into a ferret is not for every plugin that holds Asks: `tell` is on the view of the plugins that owe a
        // ferret something (Vault, when its request ends; Accounts, when the owner says "Not me" to a phone approval).
        asksV2: perNeeder(needer => v2.view(needer.id)),
      },
    };
  },
});
