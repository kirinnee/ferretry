import {
  AGENDA_PUSH_KIND,
  ASK_REFERENCE_SIGIL,
  AskIdSchema,
  type AskRef,
  askBuzzPath,
  buzzBody,
  buzzTitle,
  ferretsOfAsk,
  isOwner,
  REQUEST_PUSH_BODY,
  REQUEST_PUSH_TITLE,
  requestBuzzWords,
  TOPIC_REFERENCE_SIGIL,
} from '@ferretry/core-asks/contract/v2';
import { isBackground } from '@ferretry/core-ferrets/contract';
import type { ConfigFileDef, FerretId } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { RequestReminderSchema } from '@ferretry/plugin-logins/contract';
import { carriedNoteId, withoutCarriedNotes } from '@ferretry/plugin-conversation/contract';
import { milliseconds } from '@ferretry/std';
import {
  AGENDA_CONFIG,
  AgendaBuzzed,
  type AgendaApi,
  AgendaModeChanged,
  DAEMON_AGENDA_ID,
  type AgendaConfig,
  type BuzzKind,
} from '../contract/index.ts';
import manifest from '../manifest.ts';
import { StateBuzzLedger } from './adapters/state-buzz-ledger.ts';
import { StateForgetter } from './adapters/state-forget.ts';
import {
  StateModeStore,
  StateNoticesStore,
  StateWaitsStore,
  StateNudgeStore,
  StateRestNudgeStore,
  StateSeenStore,
} from './adapters/state-stores.ts';
import { AgendaModeService, adoptAgendaDefault } from './lib/agenda-mode.ts';
import { ASKED_BACK_ID_PREFIX, ASKED_BACK_SWEEP_MS, AskedBackWatch } from './lib/asked-back-watch.ts';
import { agendaArchiveKeeps } from './lib/archive-keeps.ts';
import { agendaCompactionParts, agendaLaunchPart } from './lib/launch-parts.ts';
import { stopBuzzKey, stopBuzzWords, worthABuzz } from './lib/buzz-policy.ts';
import { BuzzService } from './lib/buzz-service.ts';
import { AgendaAgentClearer } from './lib/clear-agents.ts';
import { MachineAgendaView } from './lib/machine-agenda.ts';
import { Notices } from './lib/notices.ts';
import { AgendaReferenceMenu } from './lib/reference-menu.ts';
import { AgendaTopicMenu } from './lib/topic-menu.ts';
import { AGENDA_REST_NUDGE_ID_PREFIX, AgendaRestNudger, REST_NUDGE_SWEEP_MS } from './lib/rest-nudge.ts';
import {
  AGENDA_NUDGE_ID_PREFIX,
  AgendaTurnNudge,
  NudgeSendFailure,
  sentByOwner,
  sentSeveral,
} from './lib/turn-nudge.ts';
import { AgendaRollup } from './lib/rollup.ts';
import { AskReads } from './lib/ask-reads.ts';
import { readRows } from './lib/find-pages.ts';
import { markSeenOnce } from './lib/seen.ts';
import { ItemWaits } from './lib/waits.ts';
import { boardWaits, ferretWaits } from './adapters/wait-sources.ts';
import { agendaRoutes } from './routes.ts';

const REFERENCE_MENU_HOOK = `reference.catalog:${ASK_REFERENCE_SIGIL}` as const;
const TOPIC_MENU_HOOK = `reference.catalog:${TOPIC_REFERENCE_SIGIL}` as const;

/** How often what an item waits for is looked up: as often as Asks wakes a Later. */
const WAITS_LOOK_MS = 30_000;

/** The command the nudge's words name (the product's one binary). */
const BINARY_NAME = 'fy';

/** The agenda's own defaults when `config/agenda.yaml` is absent: every switch on. */
const DEFAULT_CONFIG: AgendaConfig = { agendaMode: true, agendaNudge: true, deadlineWarnHours: 3 };

/**
 * Agenda's daemon half (§2.3): your list of asks and notices as a view over Asks, the per-ferret agenda mode, the daemon
 * agenda, and the buzzes to your phone.
 *
 * SEAMS NOT BOUND HERE (declared GAPS; each degrades in words instead of guessing):
 * - **Deadline buzzes and wake scheduling.** Asks owns the engine's wake sweep and resurfacing timer;
 *   they act on Asks' own ledger and belong beside it. `AgendaApi.buzz` is the generic once-per-moment buzz whoever knows
 *   a deadline or a wake calls.
 * - **A notice's `--buzz`.** Asks' summary carries no `blocking` flag yet; the buzz reads it when the summary has it.
 * - **Agent ferrets.** Ferrets records a role, not "interactive or not": a helper ferret counts as an agent ferret.
 * - **Taking a buzz down on other devices.** Access's port has no clear; opening an ask records it as seen and answers
 *   the tags, and clears only when Access offers `clear`.
 * - (A ferret parked on a permission prompt or a dialog is Conversation's `prompt` Asks source, not Agenda's. The
 *   turn-end check is `lib/turn-nudge.ts`, taken on `turn.ended`; the rest nudge is `lib/rest-nudge.ts`, a job.)
 */
export default implementDaemon(manifest, {
  build({ needs, uses, kernel }) {
    const { asks, ferrets } = needs;
    const { clock, log, state } = kernel;

    const config = (): AgendaConfig =>
      kernel.config.file(AGENDA_CONFIG as ConfigFileDef<AgendaConfig>) ?? DEFAULT_CONFIG;
    const ledger = new StateBuzzLedger(state);
    const seen = new StateSeenStore(state);
    const modeStore = new StateModeStore(state);
    const nudgeStore = new StateNudgeStore(state);
    // PLAN §13c: what the four files hold about an archived ask or an archived ferret is dropped with it.
    const forget = new StateForgetter(state);
    const warn = (message: string): void => log.warn(message);

    const buzzes = new BuzzService({
      ledger,
      access: () => uses.access.current(),
      now: () => clock.now(),
      buzzed: (key, kind, at) => kernel.events.publish(AgendaBuzzed, { key, kind, at }),
      warn,
    });

    const rollup = new AgendaRollup(asks);
    const notices = new Notices({ store: new StateNoticesStore(state), asks, now: () => clock.now(), warn });
    const reads = new AskReads(asks, async rows => await notices.place(rows));
    const clearer = new AgendaAgentClearer(
      {
        // A ferret that works on its own, but for one a person started: the New ferret page starts there by default, and its items are the owner's to answer.
        agentFerrets: async () =>
          (await ferrets.list())
            .filter(ferret => ferret.mode === 'auto' && ferret.birth !== 'person')
            .map(ferret => ferret.id),
      },
      asks,
    );
    const machine = new MachineAgendaView(asks, () => String(clock.now()));
    const modes = new AgendaModeService({
      facts: async ferret => {
        const summary = await ferrets.get(ferret as FerretId);
        if (summary === undefined) return undefined;
        return {
          enabled: (await modeStore.recorded(ferret)) ?? config().agendaMode,
          running: summary.state !== 'stopped',
        };
      },
      write: async (ferret, enabled, at) => await modeStore.write(ferret, enabled, at),
      now: () => String(clock.now()),
      tell: async (ferret, line, at) => {
        const kept = await uses.conversation
          .current()
          ?.send(
            ferret as FerretId,
            { kind: 'agenda', delivery: 'with-next' },
            { message: line, sendId: carriedNoteId(`agenda-mode-${ferret}`, at) },
          );
        if (kept?.ok === false)
          warn(`agenda could not leave ${ferret} the line about its switch: ${kept.error.message}`);
        return kept?.ok === true;
      },
    });

    const setMode = async (ferret: FerretId, enabled: boolean) => {
      const outcome = await modes.set(ferret, enabled);
      kernel.events.publish(AgendaModeChanged, { ferret, enabled });
      return { enabled, ...outcome };
    };

    /** A ferret went idle with asks waiting: ONE buzz for the stop, named by the instant it began. */
    const buzzStop = async (ferret: FerretId): Promise<void> => {
      const waiting = worthABuzz((await readRows(asks, { in: `ferret:${ferret}`, state: ['open'] }, 1)).rows);
      const [first, ...rest] = waiting;
      if (first === undefined) return;
      const name = (await ferrets.get(ferret))?.name ?? ferret;
      const stoppedAt = String(clock.now());
      await buzzes.buzz(
        stopBuzzKey(ferret, stoppedAt),
        'stopped',
        stopBuzzWords(ferret, name, [first, ...rest], stoppedAt),
        {
          ferret,
        },
      );
    };

    /**
     * THE TURN-END CHECK: a ferret that ends a turn asking the owner for something it did not raise gets one nudge, typed
     * through Conversation as Agenda's own words (`{ kind: 'agenda' }`, fixed text; only the ferret's own asks are quoted back
     * to it). A ferret that is stopped or gone is never nudged: Conversation refuses an Agenda send to one, so a nudge
     * can never revive it. One nudge per ferret until a message that is not Agenda's reaches it (state/agenda/nudges.json).
     */
    const turnNudge = new AgendaTurnNudge(
      {
        mark: async ferret => await nudgeStore.mark(ferret),
        reserve: async (ferret, taken, replacing) => await nudgeStore.reserve(ferret, taken, replacing),
        release: async (ferret, sendId) => await nudgeStore.release(ferret, sendId),
        pause: async ms =>
          await new Promise<void>(resolve => {
            kernel.clock.after(milliseconds(ms), resolve);
          }),
        now: () => String(clock.now()),
        sends: async ferret => {
          const read = await uses.conversation.current()?.sends(ferret as FerretId);
          return (read?.sends ?? [])
            .filter(send => send.withdrawn !== true)
            .map(send => ({
              sendId: send.sendId,
              acceptedAt: send.acceptedAt,
              message: send.message,
              ...(send.turn === undefined ? {} : { turn: send.turn }),
              owner: sentByOwner(send),
              ...(sentSeveral(send) ? { several: true as const } : {}),
              agenda:
                send.by?.feature === 'Agenda' ||
                send.sendId.startsWith(AGENDA_NUDGE_ID_PREFIX) ||
                send.sendId.startsWith(AGENDA_REST_NUDGE_ID_PREFIX),
            }));
        },
        turnDocuments: async ferret =>
          ((await (await ferrets.turns?.(ferret as FerretId))?.list().catch(() => undefined)) ?? []).map(document => ({
            turn: document.turn,
            text: document.text,
            author:
              document.by === undefined
                ? 'unrecorded'
                : document.by.kind === 'owner' && document.by.feature === undefined
                  ? 'owner'
                  : 'other',
          })),
        // What the owner TYPED in their answer on one of this ferret's items (Asks' own record: an answer the owner gave, never a picked option).
        typedOn: async (ferret, item) => {
          const answered = await readRows(asks, { in: `ferret:${ferret}`, state: ['answered'] }, 1);
          const row = answered.rows.find(each => each.ref === `^${item}`);
          const full = row === undefined ? undefined : await asks.show(row.id);
          const text = (full?.answer as { readonly text?: unknown } | undefined)?.text;
          return full?.answeredBy !== undefined && isOwner(full.answeredBy) && typeof text === 'string'
            ? text
            : undefined;
        },
        enabled: () => config().agendaNudge,
        topicsLive: () => kernel.plugins.inventory().some(plugin => plugin.id === 'topics' && plugin.on),
        subject: async ferret => {
          const summary = await ferrets.get(ferret as FerretId);
          if (summary === undefined || summary.state === 'stopped') return undefined;
          return {
            parent: summary.parent !== undefined,
            mode: summary.mode === 'auto' ? 'auto' : 'interactive',
            // One that works in the background may raise nothing, so it is never told to.
            agenda: !isBackground(summary) && ((await modeStore.recorded(ferret)) ?? config().agendaMode),
          };
        },
        tail: async (ferret, limit) => {
          const read = await uses.conversation.current()?.transcriptEvents(ferret as FerretId, { limit });
          // The line a switch left under a message is not the sender's.
          return read?.ok === true
            ? read.value.events.map(event =>
                event.kind === 'message' && event.role === 'user'
                  ? { ...event, text: withoutCarriedNotes(event.text) }
                  : event,
              )
            : [];
        },
        send: async (ferret, sendId, message) => {
          const sent = await uses.conversation
            .current()
            ?.send(ferret as FerretId, { kind: 'agenda' }, { message, sendId, label: 'action' });
          if (sent?.ok === false) throw new NudgeSendFailure(sent.error.code, sent.error.message);
        },
      },
      BINARY_NAME,
    );

    /**
     * THE REST NUDGE: a ferret silent on an item the owner replied to is nudged on v4's schedule (30 min, then doubling to
     * a day), capped at `AGENDA_REST_NUDGE_LIMIT` per rest. Asks owns the items (read from its boards); the counters are
     * Agenda's own (state/agenda/rest-nudges.json) and written before each send. The send is the turn-end check's: the same
     * Conversation port as `{ kind: 'agenda' }`, never reviving a stopped ferret, never the owner's words.
     */
    /**
     * THE QUESTION BACK (the owner asks something on an item instead of pressing): the item waits on its ferret, which is reminded ONCE at the first turn end
     * after it was handed the question; the item then comes back to the owner by itself (ten minutes on at a turn end, the hour at the latest), with the
     * honest line. A stopped ferret is never touched. The line is Agenda's own: with it off, nothing is typed and the item comes back all the same.
     */
    const askedBack = new AskedBackWatch(
      {
        pending: async ferret => (await asks.askedBack?.pending(ferret)) ?? [],
        giveBack: async (item, seen, why) => (await asks.askedBack?.giveBack(item as AskRef, seen, why)) ?? false,
        sends: async ferret => {
          const read = await uses.conversation.current()?.sends(ferret as FerretId);
          return (read?.sends ?? [])
            .filter(send => send.withdrawn !== true)
            .map(send => ({
              sendId: send.sendId,
              acceptedAt: send.acceptedAt,
              message: send.message,
              agenda: send.by?.feature === 'Agenda' || send.sendId.startsWith(ASKED_BACK_ID_PREFIX),
            }));
        },
        running: async ferret => {
          const summary = await ferrets.get(ferret as FerretId);
          return summary !== undefined && summary.state !== 'stopped';
        },
        mayRemind: async ferret => {
          if (!config().agendaNudge || uses.conversation.current() === undefined) return false;
          const summary = await ferrets.get(ferret as FerretId);
          return (
            summary !== undefined &&
            summary.state !== 'stopped' &&
            summary.parent === undefined &&
            !isBackground(summary) &&
            ((await modeStore.recorded(ferret)) ?? config().agendaMode)
          );
        },
        send: async (ferret, sendId, message) => {
          const sent = await uses.conversation
            .current()
            ?.send(ferret as FerretId, { kind: 'agenda' }, { message, sendId, label: 'action' });
          if (sent?.ok === false) throw new NudgeSendFailure(sent.error.code, sent.error.message);
        },
        now: () => Date.parse(String(clock.now())),
        failed: (subject, error) =>
          warn(`agenda could not give back a question to the owner (${subject}): ${String(error)}`),
      },
      BINARY_NAME,
    );
    kernel.jobs.add({
      id: 'asked-back',
      schedule: { every: milliseconds(ASKED_BACK_SWEEP_MS) },
      run: async () => {
        await askedBack.sweep();
      },
    });

    const restStore = new StateRestNudgeStore(state);
    const restNudger = new AgendaRestNudger(
      {
        records: async ferret => await restStore.records(ferret),
        reserve: async (ferret, taken, live) => await restStore.reserve(ferret, taken, live),
        release: async (ferret, sendId, prior) => await restStore.release(ferret, sendId, prior),
        prune: async (roster, resting) => await restStore.prune(roster, resting),
        // Every ferret Ferrets still lists (stopped ones too: they can resume); a removed or archived one is not.
        roster: async () => (await ferrets.list()).map(ferret => ferret.id as string),
        enabled: () => config().agendaNudge,
        asked: async () => new Set((await asks.askedBack?.pending())?.map(each => each.id) ?? []),
        rows: async () => await readRows(asks, { in: 'machine', state: ['open'] }),
        // Nothing is counted while Conversation is off: a count spent on a nudge that cannot be typed would be lost.
        running: async ferret => {
          if (uses.conversation.current() === undefined) return false;
          const summary = await ferrets.get(ferret as FerretId);
          return summary !== undefined && summary.state !== 'stopped';
        },
        now: () => String(clock.now()),
        send: async (ferret, sendId, message) => {
          const sent = await uses.conversation
            .current()
            ?.send(ferret as FerretId, { kind: 'agenda' }, { message, sendId, label: 'action' });
          if (sent?.ok === false) throw new NudgeSendFailure(sent.error.code, sent.error.message);
        },
        failed: (ferret, error) => warn(`agenda could not nudge ${ferret} about a resting item: ${String(error)}`),
      },
      BINARY_NAME,
    );
    kernel.jobs.add({
      id: 'rest-nudge',
      schedule: { every: milliseconds(REST_NUDGE_SWEEP_MS) },
      run: async () => {
        // Since when a notice counts is written by the first minute this rule runs, not by the first look: what comes in between counts.
        await notices
          .begin()
          .catch(error => warn(`agenda could not write since when a notice counts: ${String(error)}`));
        await restNudger.sweep();
      },
    });

    const waits = new ItemWaits({
      store: new StateWaitsStore(state),
      sources: [boardWaits(() => uses.board.current()), ferretWaits(ferrets)],
      show: async ask => await asks.show(ask),
      // The owner's own "Bring back now" by the door each kind has: an agenda object takes the owner act, every other item the snooze.
      bringBack: async (ask, requestId) => {
        const meta = { requestId: requestId as never, by: 'host' };
        if (ask.type === 'agenda') await asks.ownerAction({ action: 'unsnooze', ask: ask.id }, meta);
        else await asks.snooze(ask.id, { until: null }, meta);
      },
      now: () => String(clock.now()),
      warn,
    });
    kernel.jobs.add({
      id: 'item-waits',
      schedule: { every: milliseconds(WAITS_LOOK_MS) },
      run: async () => await waits.look(),
    });

    const api: AgendaApi = {
      open: async query => await rollup.page(query),
      daemonAgenda: async () => await machine.list(),
      mode: async ferret => {
        const reading = await modes.get(ferret);
        return { enabled: reading.enabled, restartRequired: reading.restartRequired, note: reading.note };
      },
      setMode: async (ferret, enabled) => {
        const { enabled: now, restartRequired, note } = await setMode(ferret, enabled);
        return { enabled: now, restartRequired, note };
      },
      clearAgents: async ({ dryRun }) => (dryRun ? await clearer.preview() : await clearer.clear()),
      buzz: async (key, kind: BuzzKind, message) =>
        await buzzes.buzz(
          key,
          kind,
          message.request === undefined
            ? {
                tag: `agenda-${key}`.slice(0, 200),
                title: buzzTitle(message.title),
                body: buzzBody(message.body),
                kind: AGENDA_PUSH_KIND,
                url: '/agenda',
              }
            : {
                ...requestBuzzWords({
                  tag: `agenda-${key}`.slice(0, 200),
                  url: askBuzzPath('', AskIdSchema.parse(message.request)),
                }),
                eventKey: key,
              },
          message.request === undefined ? {} : { ask: message.request },
        ),
    };

    return {
      routes: agendaRoutes({
        rollup,
        reads,
        waits,
        notices,
        clearer,
        modes,
        machine,
        asks,
        ferrets,
        joins: asks.itemJoinRoutes,
        ledger,
        seen,
        access: () => uses.access.current(),
        now: () => clock.now(),
        modeChanged: (ferret, enabled) =>
          kernel.events.publish(AgendaModeChanged, { ferret: ferret as FerretId, enabled }),
      }),
      provides: { agenda: api },
      subscribers: {
        // An ask was archived (retention): its seen mark and rest-nudge counters can never matter again. A machine ask has no
        // ferret and is marked seen under the machine board's own id, so it is forgotten there. At most once, so a lost
        // wake-up leaves the row until its ferret is archived (declared gap; a machine row has no such later drop).
        'asks.v2.archived': async ({ ask, ferret }) => {
          await forget
            .ask(ferret ?? DAEMON_AGENDA_ID, ask)
            .catch(error => warn(`agenda could not forget the archived ask ${ask}: ${String(error)}`));
        },
        // The owner answered it, so they have seen it.
        // Delivered at least once, applied once: an ask already marked seen is left as it is (the wake-up is never the truth).
        'asks.v2.answered': async ({ ask }) => {
          const id = AskIdSchema.safeParse(ask);
          const shown = id.success ? await asks.show(id.data).catch(() => undefined) : undefined;
          const [ferret] = shown === undefined ? [] : ferretsOfAsk(shown);
          if (shown === undefined || ferret === undefined) return;
          await markSeenOnce(seen, ferret, shown.id, clock.now()).catch(error =>
            warn(`seen mark failed: ${String(error)}`),
          );
        },
      },
      hooks: {
        // The composer's `^` menu (reference.catalog): the ferret's open asks. Asked only while Conversation is on.
        [REFERENCE_MENU_HOOK]: new AgendaReferenceMenu(asks),
        // The composer's `#` menu: the machine's topics, by number and title.
        [TOPIC_MENU_HOOK]: new AgendaTopicMenu(asks),
        // Logins' asking ahead (W1-21): ONE reminder about an open Request, through the same notification path as any other buzz. What
        // arrives is checked here; the owner's phone reads the generic Request notice, never a login's name or a time.
        'logins.request-reminders:agenda': {
          remind: async (reminder: unknown) => {
            const { key, request } = RequestReminderSchema.parse(reminder);
            return await api.buzz(key, 'deadline', { title: REQUEST_PUSH_TITLE, body: REQUEST_PUSH_BODY, request });
          },
        },
        // The session archive (Ferrets): whether a ferret's own board holds an open item. Off until the owner names an
        // age; a board that cannot be read keeps that ferret live.
        'session.archive-keeps': () => [{ id: 'agenda', item: agendaArchiveKeeps(asks) }],
        // Asks refuses a ferret's new item while its agenda is off.
        'agenda.modes:agenda': {
          on: async (ferret: string) => (await modeStore.recorded(ferret)) ?? config().agendaMode,
        },
        // What a launch says about agenda mode: FY_AGENDA follows the ferret's switch (or the machine default).
        'launch.parts': () => {
          const enabled = async (ferret: string) => (await modeStore.recorded(ferret)) ?? config().agendaMode;
          return [
            { id: 'agenda', item: agendaLaunchPart(enabled) },
            // What the ferret reads again after a compaction: its rules, and a lead its topics and items.
            { id: 'agenda-compaction', item: agendaCompactionParts(enabled) },
          ];
        },
        // A ferret's round ended: only one that finished its work is checked (an interrupted or failed round said nothing).
        'turn.ended': ({ ferret, outcome }) => {
          if (outcome !== 'completed') return;
          void askedBack
            .turnEnded(ferret)
            .catch(error =>
              warn(`agenda could not follow a question back at the end of a turn of ${ferret}: ${String(error)}`),
            );
          void turnNudge
            .check(ferret)
            .catch(error => warn(`agenda could not check the end of a turn of ${ferret}: ${String(error)}`));
        },
        'ferret.changed': ({ ferret, state: now, previous, change }) => {
          // An archived (or removed) ferret keeps no row in the agenda's files; a revived one starts from the machine default.
          if (change === 'archived' || change === 'removed') {
            void forget
              .ferret(ferret)
              .catch(error => warn(`agenda could not forget the ferret ${ferret}: ${String(error)}`));
            return;
          }
          const work =
            change === 'started'
              ? adoptAgendaDefault(
                  {
                    machineDefault: () => config().agendaMode,
                    recorded: async id => await modeStore.recorded(id),
                    enable: async id => await modeStore.write(id, true, String(clock.now())),
                  },
                  ferret,
                  true,
                ).then(() => undefined)
              : now === 'idle' && previous !== 'idle'
                ? buzzStop(ferret)
                : Promise.resolve();
          void work.catch(error => warn(`agenda could not follow a ferret change: ${String(error)}`));
        },
      },
    };
  },
});
