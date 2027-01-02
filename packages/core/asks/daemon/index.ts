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
import { AgendaContext, AskDeliveries, Places } from '../contract/index.ts';
import { agendaContext } from './adapters/agenda-context.ts';
import manifest from '../manifest.ts';
import {
  type AskId,
  AskAnsweredV2,
  AskArchivedV2,
  AsksChangedV2,
  AsksDbFile,
  OWNER_WORDS_KEY,
  OwnerWordsReads,
  RaiseKeySchema,
  TopicActivity,
  AgendaModes,
  TopicsLive,
  TopicsModes,
  type AskRef,
  type RequestMeta,
  type StandingTopicInput,
} from '../contract/v2/index.ts';
import { OutboxDrainer } from './lib/drainer.ts';
import { idNumber, idText } from './lib/store/rows.ts';
import { OUTBOX_TRIES, REVIVE_WINDOW_MS } from './lib/store/outbox-tries.ts';
import { asksArchivable } from './lib/retention/index.ts';
import { withTopics } from './lib/retention/topics-archivable.ts';
import { RequestsService } from './lib/requests/service.ts';
import { decisionOf } from './lib/topics/decision.ts';
import { giveOrphan, orphansToTheirFerrets } from './lib/topics/orphans.ts';
import { itemsGoWithTheirTask } from './lib/topics/taken-over.ts';
import { itemsToTheirFerrets } from './lib/topics/whose-item.ts';
import { TopicFieldsService } from './lib/topics/fields.ts';
import { TopicsService, type TopicsServiceDeps } from './lib/topics/service.ts';
import { ownerAnswerReadsOf, ownerTypedAnswers } from './lib/rules/owner-answers.ts';
import { RulesAgenda } from './lib/rules/agenda.ts';
import { RulesService } from './lib/rules/service.ts';
import { ruleRoutes } from './lib/routes/rule-routes.ts';
import { questionRoutes } from './lib/routes/question-routes.ts';
import { requestRoutes } from './lib/routes/request-routes.ts';
import { splitObjectRoutes, topicRoutes } from './lib/routes/topic-routes.ts';
import { typedCalls } from './lib/routes/typed-calls.ts';
import { AsksService } from './lib/service.ts';
import { AsksStore } from './adapters/store/asks-store.ts';
import { lazyDb } from './adapters/store/lazy-db.ts';
import { AsksRetentionDb } from './adapters/store/retention-db.ts';
import { AsksSummaryDb } from './adapters/store/summary-db.ts';
import { AgendaSummarySource } from './lib/sync/agenda-summary.ts';
import { PlacesReader } from './lib/places-reader.ts';
import { askRoutes } from './lib/routes/ask-routes.ts';
import { raiseRefusal } from './lib/background-raise.ts';
import { isAncestorOf, isSubFerret } from './lib/sub-ferret/index.ts';
import { NOTICE_ONLY_TO_READ } from '../contract/v2/input.ts';
import { markOf, type OpenTaskLink } from '../contract/v2/task-link.ts';

/** The asks database's worker program: `fyd --check` starts it, and a compiled binary embeds it beside the entry. */
const ASKS_DB_WORKER_URL = new URL('./workers/asks.worker.ts', import.meta.url);
/** How often the asks outbox (answers waiting to be typed into a ferret) is drained, snoozes are woken, and old request rows are swept. */
const OUTBOX_DRAIN_MS = 5_000;
/** The job that delivers the outbox: run by its own 5 s tick and, at once, by every commit that wrote an outbox row. */
const DRAIN_JOB = 'asks-drain';
const SNOOZE_WAKE_MS = 30_000;
const DB_SWEEP_MS = 24 * 60 * 60 * 1_000;
/** A burst of changes is one reload of the agenda summary, this long after the first. */
const SYNC_COALESCE_MS = 100;
/** How often archives a crash left unverified are looked at again (an unreadable Board or Loops answer is retried then). */
const TOPICS_RECONCILE_MS = 15 * 60 * 1_000;

/** The plugins whose Asks view can tell a ferret something: the Vault (a request ended), Accounts ("Not me") the Board (what the owner decided about a task's plan, told to the task's lead), Git accounts (what the person answered to a GitHub command of this ferret) and the kernel (what the owner decided about the held changes a ferret made, once for the whole list) and worker access (the owner's yes or no to commands on a worker computer). */
const TELLING_PLUGINS: ReadonlySet<string> = new Set([
  'vault',
  'accounts',
  'board',
  'kernel',
  'git-accounts',
  'worker-access',
]);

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
    const opening = openWorkerDb({
      workers: kernel.workers,
      url: ASKS_DB_WORKER_URL,
      def: AsksDbFile,
      clock,
      // An answer of the owner is never given up: a stopped ferret keeps it until it runs (see `OUTBOX_TRIES`).
      maxAttempts: OUTBOX_TRIES,
    });
    opening.catch((error: unknown) => kernel.log.error('asks.sqlite could not be opened', { error: String(error) }));
    // An answer (or a line to a ferret) that was just stored is delivered at once: the drain job runs now, and its 5 s tick stays as the net.
    const store = new AsksStore(
      lazyDb(opening),
      ask => announceChanged({ ask }),
      () => {
        try {
          kernel.jobs.kick(DRAIN_JOB);
        } catch (error) {
          warn(`asks: the drain could not be woken (the next tick delivers): ${String(error)}`);
        }
      },
    );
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
      nameOf: async ferret => await callName(ferret),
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
    // The two objects (topics, agendas): asks written whole; what still runs on a topic is asked of Board and Loops at each pruning.
    /** Asked at each call: the Topics plugin is live while it takes `topics.live`. ONE fact, read by the service's writes and by this view. */
    const topicsLive = (): boolean => hooks.provider(TopicsLive, 'topics') !== 'unavailable';
    /** Agenda mode of one ferret, asked at each raise; on while the Agenda plugin is not there to ask. */
    const agendaOn = async (ferret: string): Promise<boolean> => {
      const modes = hooks.provider(AgendaModes, 'agenda');
      return modes === 'unavailable' || (await modes.on(ferret));
    };
    /** Topics mode of one ferret, asked at each topic a ferret makes; on while the Topics plugin is not there to ask. */
    const topicsOn = async (ferret: string): Promise<boolean> => {
      const modes = hooks.provider(TopicsModes, 'topics');
      return modes === 'unavailable' || (await modes.on(ferret));
    };
    /** A helper or a background ferret puts nothing before the owner: its lead gets the words, masked, as its own message, when it runs. */
    const refuseRaise = raiseRefusal({
      subFerrets: context.subFerrets,
      look: context.look,
      tell: async (to, text, sendId, from) => {
        const masked = await kernel.redaction.read(async scope => scope.text(text));
        return await v2.tell('asks', to, masked, sendId, { hold: true, from });
      },
      now,
    });
    const topics = new TopicsService({
      topicsLive,
      store,
      asks: v2,
      clock: { now },
      // A topic or agenda write marks its ask for the search index: `v2.changed` announces it AND starts the index job.
      publish: { changed: payload => v2.changed(payload) },
      activity: ((key: 'board' | 'loops') => hooks.provider(TopicActivity, key)) as TopicsServiceDeps['activity'],
      mask: async texts =>
        await kernel.redaction.read(async scope =>
          Promise.all(
            texts.map(async text => (scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text))),
          ),
        ),
      isHelper: async ferret => await isSubFerret(context.subFerrets, ferret),
      isLeadOf: async (lead, ferret) => await isAncestorOf(context.subFerrets, lead, ferret),
      nameOf: async ferret => await callName(ferret),
      projectOf: async ferret => await context.projectOf(ferret),
      ferretFacts: async ferret => await context.facts?.(ferret),
      // The lead of a topic the owner closed is told once, quietly: held, so a stopped ferret is not started by it.
      tell: async (ferret, text, sendId) => {
        const masked = await kernel.redaction.read(async scope => scope.text(text));
        await v2.tell('asks', ferret, masked, sendId, { hold: true });
      },
    });
    // Requests: agendas that block work. They expire in the SAME job that wakes snoozes (no second timer).
    const requests = new RequestsService({
      store,
      topics,
      asks: v2,
      lineage: { isLeadOf: async (lead, ferret) => await isAncestorOf(context.subFerrets, lead, ferret) },
      clock: { now },
      // As above: a Request that ends (settled at its own button, or by itself) is counted out of the number a device draws, and
      // found as ended, at once.
      publish: {
        changed: payload => v2.changed(payload),
        answered: payload => kernel.events.publish(AskAnsweredV2, payload as never),
      },
    });
    const fields = new TopicFieldsService({
      store,
      topics,
      asks: v2,
      clock: { now },
      publish: { changed: payload => v2.changed(payload) },
      topicsOn,
    });
    /** The ferret's CALL NAME for a sentence on an item, never its session id: no name (Ferrets off, a throw, the id back, empty) = `undefined`, and the sentence says "The ferret". */
    const callName = async (ferret: string): Promise<string | undefined> => {
      try {
        const name = await context.subFerrets.addressOf(ferret);
        return name === '' || name === ferret ? undefined : name;
      } catch {
        return undefined;
      }
    };
    const drainer = new OutboxDrainer({
      store,
      delivery: () => {
        const found = hooks.provider(AskDeliveries, 'ferret');
        return found === 'unavailable' ? undefined : found;
      },
      nowMs: () => clock.nowMs(),
      warn,
      // A ferret that is gone for good: the item says its answer did not arrive, then the row ends (never before).
      gone: async ({ effectId, ferret }) => await v2.answerNeverArrived(effectId, await callName(ferret)),
      // The item says its answer waits (a stopped ferret) at the first such refusal, and that it arrived when it did.
      waits: async ({ effectId, ferret }) => await v2.answerWaits(effectId, await callName(ferret)),
      arrived: async ({ effectId, ferret }) => await v2.answerArrived(effectId, await callName(ferret)),
      began: async ({ effectId }) => await v2.replyBegan(effectId),
      lost: async ({ effectId, ferret }) => await v2.answerNotConfirmed(effectId, await callName(ferret)),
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
    // Answers the old limit of ten tries gave up come back at EVERY start, when the act is at most seven days old and the payload is readable
    // (no schema change): an older build that ran in between gives them up again. A ferret that is gone is then said so by the drain.
    kernel.jobs.add({
      id: 'asks-revive-lost-answers',
      schedule: { onceAfterStart: true },
      run: async () => {
        const back = await store.reviveLostAnswers(new Date(clock.nowMs() - REVIVE_WINDOW_MS).toISOString());
        if (back > 0)
          warn(`asks: ${back} answer(s) given up under the old limit of tries were put back to be delivered`);
      },
    });
    kernel.jobs.add({
      id: DRAIN_JOB,
      schedule: { every: milliseconds(OUTBOX_DRAIN_MS) },
      run: async signal => void (await drainer.drain(signal)),
    });
    const said = new Set<string>();
    kernel.jobs.add({
      id: 'asks-wake',
      schedule: { every: milliseconds(SNOOZE_WAKE_MS) },
      run: async () => {
        await v2.wake();
        await v2.sweepActs();
        await requests.expireDue();
        // Last, so nothing here holds up a Request; what breaks is said once.
        for (const broke of await topics.onePressAll()) {
          if (!said.has(broke)) warn(`asks: an item keeps its own question beside its plan: ${broke}`);
          said.add(broke);
        }
      },
    });
    // An item of the program goes with its task: to its ferret when it has none yet (an older build wrote none), and on when the task changes hands.
    const whose = {
      store,
      publish: { changed: announceChanged },
      ferretsOf: context.ferretsOf,
      sessions: context.sessions,
    };
    const alone = {
      store,
      publish: whose.publish,
      now,
      facts: async (ferret: string) => await context.facts?.(ferret),
      nameOf: async (ferret: string) => (await callName(ferret)) ?? 'another ferret',
      handedOver: v2.handedOver.bind(v2),
    };
    for (const [id, schedule] of [
      ['asks-whose', { onceAfterStart: true }],
      ['asks-whose-tick', { every: milliseconds(SNOOZE_WAKE_MS) }],
    ] as const)
      kernel.jobs.add({
        id,
        schedule,
        run: async () => {
          await itemsToTheirFerrets(whose);
          // What was typed in a ferret's terminal before the daemon knew whose that is stands with no ferret: it gets one. Answered ones once, at the start.
          await orphansToTheirFerrets({ ...alone, ferretsOf: context.ferretsOf }, id === 'asks-whose');
          // What a stopped ferret asked about its one task goes to the ferret that took the task over.
          await itemsGoWithTheirTask({ ...alone, ferretsOf: context.ferretsOf });
        },
      });
    // What an older build joined between ferrets that are not one above the other opens again at its own ferret, once (`reopen-pass.ts`); what the owner said
    // on the other and its ferret did not hear is handed over. One indexed read when nothing is joined.
    const resting = { quiet: false };
    for (const [id, schedule] of [
      ['asks-standing', { onceAfterStart: true }],
      ['asks-standing-tick', { every: milliseconds(SNOOZE_WAKE_MS) }],
    ] as const)
      kernel.jobs.add({
        id,
        schedule,
        run: async () => void (await topics.reopenPass(warn, undefined, resting)),
      });
    // What was answered to a ferret that stands stopped is over: read once at a start, and then at each change of a ferret (`ferretMoved`).
    kernel.jobs.add({
      id: 'asks-ferrets-stand',
      schedule: { onceAfterStart: true },
      run: async () => {
        for (const ferret of await v2.ferretsReplied())
          await v2.ferretStands(ferret, async () => await context.stoppedAt(ferret));
      },
    });
    // Archives a crash stopped before their second activity read (only rows still marked `verify_pending`): once at start, then on
    // the housekeeping lane under the Pacer like the retention work. One indexed read when nothing is marked.
    for (const [id, schedule] of [
      ['topics-reconcile', { onceAfterStart: true }],
      ['topics-reconcile-tick', { every: milliseconds(TOPICS_RECONCILE_MS) }],
    ] as const)
      kernel.jobs.add({ id, schedule, lane: 'worker', run: async () => await topics.reconcileArchivedTopics() });
    kernel.jobs.add({
      id: 'asks-sweep',
      schedule: { every: milliseconds(DB_SWEEP_MS) },
      run: async () => void (await store.db.sweep()),
    });

    // Retention (CORE-20, R1) takes the ask kind from here: answered and dismissed asks leave every default list after the
    // kernel's age (7 d), keep their last version and still open by reference. The host withdraws the offer on stop.
    const retentionPublish = {
      changed: announceChanged,
      archived: (payload: { readonly ask: AskId; readonly ferret?: string }) =>
        kernel.events.publish(AskArchivedV2, payload),
    };
    kernel.lifecycle.onStop(
      kernel.retention.offer(
        withTopics(
          asksArchivable({ store: new AsksRetentionDb(store), publish: retentionPublish }),
          topics,
          retentionPublish,
        ),
      ),
    );

    const rules = new RulesService({
      state: kernel.state,
      agenda: new RulesAgenda(v2, ref => topics.readAgenda(ref, { existing: false })),
      changed: () => announceChanged({}),
      now,
      warn,
      // A rule that would write a saved secret's value into the owner's page is refused: the vault's redaction says whether the words change when masked.
      holdsSecret: async (words: string) => await kernel.redaction.read(async scope => scope.text(words) !== words),
      // What the owner said to a ferret: their typed chat messages (Conversation, read late so it turned on or off later is followed) and
      // what they typed in an answer on one of its items (Asks' own store). Either read failing throws: nothing is then confirmed.
      ownerSaid: () => {
        const found = hooks.provider(OwnerWordsReads, OWNER_WORDS_KEY);
        const asked = ownerAnswerReadsOf(v2.view('asks'));
        return async (ferret: string) => [
          ...(found === 'unavailable' ? [] : await found.said(ferret)),
          ...(await ownerTypedAnswers(ferret, asked)),
        ];
      },
      notices: {
        // A notice about a rule is not an act of the owner's: it never starts a stopped ferret (it is typed once the ferret runs).
        toFerret: async (ferret, text, sendId) => void (await v2.tell('asks', ferret, text, sendId, { hold: true })),
        toOwner: async notice =>
          void (await v2.raise(
            'asks',
            {
              kind: 'notice',
              title: notice.title,
              why: notice.body,
              howToResolve: NOTICE_ONLY_TO_READ,
              urgency: 1,
              about: { kind: 'ferret', ref: notice.ferret },
              raisedBy: 'daemon',
            },
            // The key says that it only tells (`told-rows.ts`).
            { requestId: `rule-notice:${notice.key}`, raiseKey: RaiseKeySchema.parse(`rule-notice:${notice.key}`) },
          )),
      },
    });
    // The topic object's six routes are the Topics plugin's to mount (its manifest declares them); the handlers are built here, over the one
    // service, and given to that plugin's view alone; the two that join items go to the Agenda plugin's the same way. The agenda's other routes stay Asks'.
    const objectRoutes = splitObjectRoutes(
      typedCalls(
        topicRoutes(
          topics,
          (caller, body, meta, near) => requests.create(caller, body, meta, undefined, { near }),
          true,
          context.subFerrets,
          agendaOn,
          topicsOn,
          refuseRaise,
        ),
        context.typedIn,
        ['POST /v1/agendas/:id/answer', 'PUT /v1/agendas/:id/ticks'],
      ),
    );
    const places = new PlacesReader({
      sources: () => hooks.contributions(Places),
      after: (ms, fire) => clock.after(milliseconds(ms), fire),
      warn,
    });

    return {
      hooks: { 'sync.objects': () => [{ id: 'agenda', item: summary }] },
      routes: {
        ...askRoutes(
          v2,
          {
            sessions: context.sessions,
            subFerrets: context.subFerrets,
            focus: context.focus,
            reach: context.reach,
            typedIn: context.typedIn,
            agendaOn,
            refuseRaise,
            finishAgenda: (ref, result, meta, ack) => topics.finishAgenda(ref, result, meta, ack),
            give: async (ref, ferret, meta) => await giveOrphan(alone, ref, ferret, meta.requestId),
            closeItem: async (ref, by, input) => await topics.closeItem(by, ref, input),
            joinedItem: {
              sentence: async ref => await topics.joinedItemSentence(ref),
              say: async (ref, words, meta) => await topics.addWords('asks', ref, words, meta),
            },
          },
          { now },
        ),
        ...objectRoutes.rest,
        ...requestRoutes(
          requests,
          {
            find: query => v2.find('asks', query),
            row: ref => v2.row(ref),
            snooze: (ref, input, meta) => v2.snooze('asks', ref, input, meta),
            close: (ref, input, meta) => v2.close('asks', ref, input, meta),
          },
          context.reach,
        ),
        ...typedCalls(
          questionRoutes({
            find: (query, raiser = 'asks') => v2.find(raiser, query),
            show: ref => v2.show(ref),
            readAgenda: (ref, options) => topics.readAgenda(ref, options),
            ferretsOf: context.ferretsOf,
            tasksOf: context.tasksOf,
            waitingAbout: (tasks, limit) => v2.waitingAbout('asks', tasks, limit),
          }),
          context.typedIn,
        ),
        ...typedCalls(ruleRoutes(rules), context.typedIn),
      },
      provides: {
        places,
        // Typing into a ferret is not for every plugin that holds Asks: `tell` is on the view of the plugins that owe a
        // ferret something (Vault, when its request ends; Accounts, when the owner says "Not me" to a phone approval).
        // What an older build made beside a request (a small topic and agenda). No producer calls it any more.
        asksV2: perNeeder(needer => ({
          ...v2.view(needer.id),
          oneOff: input => topics.oneOff(needer.id, input),
          rulesOf: ferret => rules.read(ferret, false),
          // ABSENT while the Topics plugin is not live (asked at each call): Board then asks its question with no topic, never on one nobody can open.
          get standingTopic() {
            return topicsLive() ? (input: StandingTopicInput) => topics.standingTopic(needer.id, input) : undefined;
          },
          raiseAgenda: (agenda, meta, ferret) => topics.raiseAgenda(needer.id, agenda, meta, ferret),
          ferretMoved: async ferret => await v2.ferretStands(ferret, async () => await context.stoppedAt(ferret)),
          leadsNow: (raiseKey, leads) => v2.leadsNow(needer.id, raiseKey, leads),
          touchTopic: topic => topics.touch(topic),
          ...(needer.id === 'topics' ? { topicRoutes: objectRoutes.topics } : {}),
          ...(needer.id === 'agenda' ? { itemJoinRoutes: objectRoutes.itemJoins } : {}),
          readTopic: topic => topics.readTopic(topic, { existing: false }),
          readAgenda: agenda => topics.readAgenda(agenda, { existing: false }),
          openTaskLinks: async (after, limit) => {
            const page = await v2.openTaskLinks(after, limit);
            // Whether a raiser is a helper (it has a lead) is asked once for each ferret on the page, never for each pair.
            const helpers = new Map<string, boolean>();
            const helper = async (ferret: string | null): Promise<boolean> => {
              if (ferret === null) return false;
              const known = helpers.get(ferret);
              if (known !== undefined) return known;
              const found = await isSubFerret(context.subFerrets, ferret);
              helpers.set(ferret, found);
              return found;
            };
            const links: OpenTaskLink[] = [];
            for (const row of page.rows) {
              const mark = markOf({
                waiting: row.waiting,
                raisedByHelper: row.byAgent && (await helper(row.from)),
                told: row.told,
              });
              // A thing that only tells is no question: it gives no pair.
              if (mark !== null)
                links.push({ ask: `A${String(row.id)}`, from: row.from ?? undefined, task: row.task, mark });
            }
            return { links, next: page.next };
          },
          standingItems: ferret => v2.standingItems(ferret),
          decisionOf: ref =>
            decisionOf(
              { readAgenda: id => topics.readAgenda(id, { existing: false }), ferretsOf: context.ferretsOf },
              ref,
            ),
          ...(needer.id === 'agenda' ? { endStanding: ref => topics.endStanding(ref) } : {}),
          ...(needer.id === 'board' ? { addFact: (ref, fact, meta) => topics.addFact(ref, fact, meta) } : {}),
          raiseRequest: (input, meta) => requests.raise(needer.id, input, meta),
          endRequest: (ref, reason, meta) => requests.end(needer.id, ref, reason, meta),
          requestPush: ref => requests.push(ref),
          // The permission gate: with the Topics plugin off, no topic has a stored permission to read (it counts as `ask`) and none is applied.
          topicFields: async topic => (topicsLive() ? await fields.topicFields(topic) : undefined),
          topicEnd: async topic => (topicsLive() ? idText(await topics.topicEnd(idNumber(topic))) : topic),
          topicsJoinedAll: async topic =>
            topicsLive() ? (await topics.topicsJoinedAll(idNumber(topic))).map(idText) : [topic],
          // For a right the switch reads the other way from a raise: one that cannot be read is off (nothing is granted on a guess).
          topicsOnFor: async ferret => await topicsOn(ferret).catch(() => false),
          // ABSENT while the plugin is not live (asked at each call): Board then refuses the owner's press ("this build cannot record a
          // topic's word"), nothing is recorded and the question stays open. Never a quiet no-op (the answer would be swallowed) and
          // never a throw (an answer that throws is tried again for 30 minutes and holds up every later one).
          get setTopicAutonomy() {
            return topicsLive()
              ? (topic: AskRef, autonomy: 'own' | 'ask', proof: { answerId: string }, meta: RequestMeta) =>
                  fields.setTopicAutonomy(needer.id, topic, autonomy, proof, meta)
              : undefined;
          },
        })),
      },
    };
  },
});
