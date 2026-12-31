import { type ApplyingAnswer, isOwner } from '@ferretry/core-asks/contract/v2';
import { statusOf, type SessionView } from '@ferretry/core-mailbox/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { err, milliseconds, ok } from '@ferretry/std';
import {
  ANSWER_CURSOR_STATE,
  type Question,
  QuestionAnswered,
  QuestionAsked,
  QUESTION_ANSWERED_STATE,
  QUESTION_STATE,
} from '../../contract/index.ts';
import {
  AnswerFeed,
  buildQuestionAnswering,
  clearAskedQuestion,
  panePending,
  entryOfKey,
  QuestionAsks,
  questionEntry,
  writeAskedQuestion,
  writeProjectedQuestion,
} from '../questions/adapters/index.ts';
import { agendaAnswers, carriesFormWords } from '../questions/lib/agenda-answer.ts';
import { ANSWER_FAILURES, SessionAnswerError, sessionAnswerRoutes } from '../questions/lib/mounts/session-answer.ts';
import { QUESTION_WATCH_MS, QuestionWatch } from '../questions/lib/watch.ts';
import { nameOfFerret } from '../prompts/lib/prompt-wait.ts';
import { routeTable } from '../seams/api.ts';
import { parseSessionId, tryParseSessionId } from '../seams/ferret-id.ts';
import { KeyedSerialExecutor } from '../seams/keyed-serial-executor.ts';
import { built, type ConversationFeature } from './types.ts';

/**
 * The question a ferret is waiting on: `question.json`, the Agenda's card for it, answering its form, and THE QUESTION
 * WATCH. The watch is the one 2 s cadence: it reads Claude Code's hook file over the roster (and once on a ferret's
 * state change) and makes it `question.json`, which is what the app, the agenda and the send guard read; it also retires
 * the question when the transcript says it was answered. Reads only. Its tick also keeps the Agenda's cards (the
 * reconcile, then the prompts feature's sweep) in their one order.
 */
export default {
  id: 'questions',
  register: f => {
    const { kernel, ferrets, asks, clock, mailbox } = f;
    /** The one lane of each ferret's `question.json`: its writer, the exact-id clear and the withdrawal (r4 #2). */
    const questionSerial = new KeyedSerialExecutor();
    /** The Agenda's card for each stored question (Asks' source `question`), for either harness: one path. */
    const questionAsks = new QuestionAsks(
      asks,
      (ferret, error, outcome) =>
        kernel.log.warn(
          outcome === 'permanent'
            ? `conversation could not raise the agenda item of the question of ${ferret} and will not try again: ${String(error)}`
            : `conversation could not raise the agenda item of the question of ${ferret} yet, and will try again when the agenda has room: ${String(error)}`,
        ),
      // The card says WHO waits by name, as the prompts' cards do; a ferret with no name of its own reads as no name.
      async ferret => {
        const id = tryParseSessionId(ferret);
        const summary = id === undefined ? undefined : await ferrets.get(id);
        return summary === undefined ? undefined : nameOfFerret(summary);
      },
      kernel.clock,
    );
    /** Asks failing is never the question's failure: it is logged, owed and tried again on the watch's next look. */
    const askFailure =
      (what: string) =>
      (error: unknown): void =>
        kernel.log.warn(`conversation could not ${what} the agenda item of a question: ${String(error)}`);
    /** The card of the exact question now stored, raised once (idempotent), after the question is durable. */
    const raiseQuestionAsk = async (ferret: string, toolUseId: string): Promise<void> => {
      const read = await kernel.state.read(QUESTION_STATE, ferret);
      if (read.ok && read.value?.toolUseId === toolUseId)
        await questionAsks.raise(ferret, read.value).catch(askFailure('raise'));
    };
    /** The questions an Agenda answer is typing into the form now: their card is the Agenda's to resolve, not the drive's. */
    const applying = new Set<string>();
    const applyingKey = (ferret: string, toolUseId: string): string => JSON.stringify([ferret, toolUseId]);
    /** Closes the watch skipped while an Agenda answer was typing into that question: owed again if the answer fails. */
    const deferred = new Set<string>();
    /**
     * An Agenda answer to the question failed: the card stays open (Asks leaves it), so a close skipped meanwhile is made now
     * if that exact question is no longer the stored one. Detached on purpose: the apply runs inside Asks' own board
     * mutation, and the close waits its turn behind it. A question still stored, or a file that cannot be read, is not over.
     */
    const closeIfReplaced = (ferret: string, toolUseId: string): void => {
      if (!deferred.delete(applyingKey(ferret, toolUseId))) return;
      void (async () => {
        const read = await kernel.state.read(QUESTION_STATE, ferret);
        if (!read.ok || read.value?.toolUseId === toolUseId) return;
        await questionAsks.close(ferret, toolUseId, 'answered').catch(askFailure('close'));
      })().catch(askFailure('close'));
    };
    const closeQuestionAsk = async (
      ferret: string,
      toolUseId: string,
      reason: 'answered' | 'withdrawn',
    ): Promise<void> => {
      if (reason === 'answered' && applying.has(applyingKey(ferret, toolUseId))) {
        // Not the drive's to close: the Agenda resolves it if the answer lands. The close is owed if it does not.
        deferred.add(applyingKey(ferret, toolUseId));
        return;
      }
      await questionAsks.close(ferret, toolUseId, reason).catch(askFailure('close'));
    };
    /**
     * The Agenda says what the stored questions say, after a restart (the one-time event is gone): every stored question
     * has its card, a card without a stored question is closed. An unreadable file or roster refuses the whole pass: it is
     * missing evidence, never "no question".
     */
    const reconcileQuestionAsks = async (): Promise<void> => {
      const stored = new Map<string, Question>();
      for (const { id } of await ferrets.list()) {
        const read = await kernel.state.read(QUESTION_STATE, id);
        if (!read.ok) throw new Error(`the question of ${id} is unreadable`);
        if (read.value !== undefined) stored.set(id, read.value);
      }
      await questionAsks.reconcile(stored);
    };
    /**
     * Words an Agenda answer carried beside its pick. THE RECEIPT OF THE PICK holds them (`answers.jsonl`, written before any key is
     * sent), so a restart between the pick and the send loses nothing; this map is only who to look at. Released when that receipt reads
     * `confirmed`, closed by the same receipt written without them (taken, said to the owner, or never to be sent).
     */
    interface Owing {
      readonly ferret: string;
      readonly requestId: string;
      tries: number;
    }
    const owing = new Map<string, Owing>();
    /** Notes every receipt of this ferret that still holds words. */
    const noteOwing = async (ferret: string): Promise<void> => {
      for (const { requestId } of await answering.owedWords(ferret)) {
        const key = `${ferret}\u0000${requestId}`;
        if (!owing.has(key)) owing.set(key, { ferret, requestId, tries: 0 });
      }
    };
    /**
     * What an earlier daemon left owing is read ONCE per ferret after boot (a look comes every two seconds, and a machine may hold
     * some hundred ferrets): a ferret whose read failed is read again at the next look, one that was read never is; after that only
     * the open entries are looked at, and one is added when a pick with words is applied.
     */
    const owingRead = new Set<string>();
    let owingLoaded = false;
    const loadOwing = async (): Promise<void> => {
      // Asked BEFORE the list: a list never waits, so while the registry is still loading it answers what it has, also nothing.
      // A Ferrets that cannot say is taken as whole (it has no such signal).
      const whole = (await ferrets.rosterComplete?.()) !== false;
      let failed = false;
      for (const { id } of await ferrets.list()) {
        if (owingRead.has(id)) continue;
        try {
          await noteOwing(id);
          owingRead.add(id);
        } catch {
          failed = true;
        }
      }
      owingLoaded = !failed && whole;
    };
    /** How many looks (two seconds each) a refused send is tried again, about ten minutes, before it is said on the Agenda. */
    const WORDS_TRIES = 300;
    let flushingWords = false;
    /**
     * Sends each owed words once their pick is confirmed: under the answerer's own name (the owner's, or a lead's own), with the id
     * made from the answer, so a repeat (a replay, a restart before the end mark) is never a second message: the mailbox answers a
     * replayed id from its first record. A refused send is tried again at the next look; a ferret that is gone, or a send that never
     * takes, is said to the owner for the owner's own words, and for a lead's in the log only.
     */
    const flushOwedWords = async (): Promise<void> => {
      if (flushingWords || owing.size === 0) return;
      flushingWords = true;
      try {
        for (const [key, entry] of [...owing.entries()]) {
          const owed = (await answering.owedWords(entry.ferret)).find(each => each.requestId === entry.requestId);
          if (owed === undefined) {
            owing.delete(key);
            continue;
          }
          const { words, outcome: receipt } = owed;
          // The pick is not settled yet: nothing is sent, and nothing is lost.
          if (receipt === 'accepted') continue;
          const seen = { outcome: receipt, sendId: words.sendId };
          const lostFor = async (unknown: boolean): Promise<void> => {
            // The owner's own words are said to the owner; a lead's words are not his, so the log line is all there is. They are
            // closed only once the notice stands (its raise key makes a second try harmless); else the next look tries again.
            if (isOwner(words.by)) {
              const said = await questionAsks.wordsLost(entry.ferret, words.text, words.sendId, unknown).then(
                () => true,
                error => {
                  askFailure('say')(error);
                  return false;
                },
              );
              if (!said) return;
            }
            kernel.log.warn(
              `conversation could not send the words that went with an answer to the question of ${entry.ferret}`,
            );
            if (await answering.closeWords(entry.ferret, entry.requestId, seen)) owing.delete(key);
          };
          // The pick was refused (withdrawn, failed): nothing was answered, so nothing is sent, and the owner sees there that it did not go.
          if (receipt === 'withdrawn' || receipt === 'failed') {
            // A newer receipt of the same id (the pick given again) stays on the list: the next look reads it.
            if (await answering.closeWords(entry.ferret, entry.requestId, seen)) owing.delete(key);
            continue;
          }
          // Nobody knows whether the pick landed: the words are not sent, and the owner is told. A person clearing the warning
          // (`acknowledged`) is no evidence it landed, and no notice may have been made before it: the same, once (one raise key).
          if (receipt === 'quarantined' || receipt === 'acknowledged') {
            await lostFor(true);
            continue;
          }
          const target = tryParseSessionId(entry.ferret);
          const lead = isOwner(words.by) ? undefined : tryParseSessionId(words.by);
          // A lead answering is no owner: its words go under its own name, and an answerer that is no ferret sends nothing.
          const caller =
            lead !== undefined
              ? ({ kind: 'ferret', ferret: lead } as const)
              : ({ kind: 'owner', feature: 'questions' } as const);
          const sendable = target !== undefined && (isOwner(words.by) || lead !== undefined);
          const sent =
            !sendable || target === undefined
              ? ('gone' as const)
              : await mailbox
                  .send(target, caller, { message: words.text, sendId: words.sendId })
                  .then(async result =>
                    result.ok
                      ? ('taken' as const)
                      : (await ferrets.get(target)) === undefined
                        ? ('gone' as const)
                        : ('later' as const),
                  )
                  .catch(() => 'later' as const);
          entry.tries += 1;
          if (sent === 'taken') {
            if (await answering.closeWords(entry.ferret, entry.requestId, seen)) owing.delete(key);
          } else if (sent === 'gone' || entry.tries >= WORDS_TRIES) await lostFor(false);
        }
      } finally {
        flushingWords = false;
      }
    };
    /**
     * The owner's answer on the Agenda is typed into the ferret's own question form BEFORE the card counts as answered
     * (the store runs this first). The card's raise key names the ferret and the tool-use id together: the question it
     * was raised for, if it still waits. One answer is applied once, by its `answerId`.
     */
    const applyAnswer = async (answer: ApplyingAnswer): Promise<'applied' | { readonly refused: string }> => {
      // A prompt's task is answered in the ferret's console: the store holds the owner's word and nothing is typed.
      if (answer.raiseKey?.startsWith('conversation.prompt:') === true) return 'applied';
      // A dismissal, a bare "done", a rejection and the like are not the owner's words for the form: nothing is typed.
      if (!carriesFormWords(answer.answer)) return 'applied';
      const entry = entryOfKey(answer.raiseKey);
      const requestId = `agenda:${answer.answerId}`;
      let found: { readonly ferret: string; readonly question: Question } | undefined;
      if (entry !== undefined)
        for (const { id } of await ferrets.list()) {
          const read = await kernel.state.read(QUESTION_STATE, id);
          if (read.ok && read.value !== undefined && questionEntry(id, read.value.toolUseId) === entry) {
            found = { ferret: id, question: read.value };
            break;
          }
        }
      if (found === undefined) {
        // The same answer again (a replay after it landed) finds its durable receipt: applied once, still applied.
        if (entry !== undefined)
          for (const { id } of await ferrets.list()) if (await answering.confirmed(id, requestId)) return 'applied';
        return { refused: 'That question is not waiting any more, so nothing was sent to the ferret.' };
      }
      const mapped = agendaAnswers(found.question, {
        // The question's form takes one string a field: a pick-many that arrived as a list is joined here, at the edge of this reader.
        values:
          answer.answer.values === undefined
            ? undefined
            : Object.fromEntries(
                Object.entries(answer.answer.values).map(([id, value]) => [
                  id,
                  typeof value === 'string' ? value : value.join(', '),
                ]),
              ),
        text: answer.answer.text ?? answer.answer.choice,
      });
      if (!mapped.ok) return { refused: `${mapped.reason}. The question is still open.` };
      const { toolUseId } = found.question;
      const key = applyingKey(found.ferret, toolUseId);
      applying.add(key);
      try {
        // One id per Agenda answer: a repeat of the same answer finds the drive already done, never a second one.
        // Words beside a pick ride on this answer's own receipt, written before any key is sent.
        const sendId = `agenda-words:${answer.answerId}`;
        await answering.answer(found.ferret, {
          toolUseId,
          labels: [],
          answers: mapped.answers,
          requestId,
          ...(mapped.followedBy === undefined ? {} : { words: { by: answer.by, text: mapped.followedBy, sendId } }),
        });
        // The Agenda records this answer and resolves the card: nothing is owed.
        deferred.delete(key);
        // Words beside a pick follow the form as an ordinary message. They are sent AFTER this apply, never inside it (the board
        // is mid-mutation here), once, under an id made from this answer; a send that is refused is tried again at the watch's looks.
        if (mapped.followedBy !== undefined) {
          await noteOwing(found.ferret);
          kernel.clock.after(milliseconds(0), () => void flushOwedWords());
        }
        return 'applied';
      } catch (error) {
        // A pick that was refused leaves its receipt with the words on it: the next look closes them, sending nothing.
        if (mapped.followedBy !== undefined) await noteOwing(found.ferret).catch(() => undefined);
        const why = error instanceof Error ? error.message : String(error);
        closeIfReplaced(found.ferret, toolUseId);
        return { refused: `The answer did not reach the ferret, so the question stays open: ${why}` };
      } finally {
        applying.delete(key);
      }
    };
    asks.registerSource({ apply: applyAnswer });
    /**
     * The answers feed: an answer the store committed WITHOUT `apply` (Conversation was off, the source was not yet
     * registered, a restart came between) is owed, and is read back from a durable cursor and handed to the same
     * `applyAnswer`, which applies each by its `answerId` once. Due at boot, on every answer of ours, and until a pass works.
     */
    const answerFeed = new AnswerFeed(
      asks,
      {
        read: async () => {
          const read = await kernel.state.read(ANSWER_CURSOR_STATE);
          if (!read.ok) throw new Error('the answers cursor is unreadable');
          return read.value?.cursor;
        },
        write: async cursor => void (await kernel.state.write(ANSWER_CURSOR_STATE, { format: 1, cursor })),
      },
      applyAnswer,
      { info: message => kernel.log.info(message) },
    );
    let answersDue = true;
    const drainAnswers = async (): Promise<void> => {
      answersDue = true;
      await answerFeed.drain().then(
        () => {
          answersDue = false;
        },
        error => kernel.log.warn(`conversation could not read the answers it is owed: ${String(error)}`),
      );
    };
    let questionAsksReconciled = false;
    /** Ticks to wait before the next reconcile try after a failed pass: 1, 2, 4 … capped at one minute. */
    let reconcileWait = 0;
    let reconcileBackoff = 1;
    /** Ticks a board-refused raise has waited, so it is asked again on a slow, bounded timer as well as on answers. */
    let waitingTicks = 0;
    const WAITING_EVERY = Math.ceil(60_000 / QUESTION_WATCH_MS);
    const WAITING_MAX = Math.ceil(1_800_000 / QUESTION_WATCH_MS);
    const MAX_BACKOFF = Math.ceil(60_000 / QUESTION_WATCH_MS);
    /** Set by this feature's `stop`: the question watch looks no more once it has. */
    let stopped = false;

    /** `question.json`: the question the ferret is waiting on, as the harness asked it (written where the transcript is read). */
    const askedQuestion = async (ferret: string): Promise<Question | undefined> => {
      const read = await kernel.state.read(QUESTION_STATE, ferret);
      if (!read.ok || read.value === undefined) return undefined;
      // The transcript it was proved against stays in the file: the route and the port answer the question only.
      const { transcript: _proof, conversation: _conversation, ...question } = read.value;
      return question;
    };
    f.late.askedQuestion = askedQuestion;

    /**
     * Answering a question's form is the structured-question drive (`questions/adapters/question-answering.ts`): the
     * service binds `question.json`, the driver types into the live form through Ferrets' form seam only after binding it
     * on a captured frame, the coordinator drives one logical answer at most once, and the stamp plus the exact-id clear of
     * `question.json` is the commit point. Its failures are the route's refusals (`SessionAnswerError`).
     */
    const answering = buildQuestionAnswering({
      state: kernel.state,
      ferrets,
      questionLane: questionSerial,
      // Its own queue: the answered clear re-enters the question lane, which an answer must not hold across the drive.
      serial: new KeyedSerialExecutor(),
      clock,
      status: async id => {
        const summary = await ferrets.get(id);
        return summary === undefined ? undefined : statusOf(summary);
      },
      publishAnswered: async (ferret, toolUseId) => {
        await closeQuestionAsk(ferret, toolUseId, 'answered');
        await kernel.events.publish(QuestionAnswered, { ferret, toolUseId });
      },
      released: async (ferret, toolUseId) => await closeQuestionAsk(ferret, toolUseId, 'withdrawn'),
      log: { info: (event, fields) => kernel.log.info(event, fields), warn: message => kernel.log.warn(message) },
      sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    });
    const answerQuestion = async (...args: Parameters<typeof answering.answer>): Promise<SessionView> =>
      await answering.answer(...args);

    const questionWatch = new QuestionWatch({
      // Live ferrets only: the watch looks at a ferret that is working or idle, never at an ended one.
      roster: async () =>
        (await ferrets.list({ live: true })).map(({ id, harness, state }) => ({ id, harness, state })),
      harness: async ferret => {
        const id = tryParseSessionId(ferret);
        return id === undefined ? undefined : await ferrets.harness?.(id);
      },
      current: async ferret => {
        const read = await kernel.state.read(QUESTION_STATE, ferret);
        return read.ok ? read.value : undefined;
      },
      lastAnswered: async ferret => {
        const read = await kernel.state.read(QUESTION_ANSWERED_STATE, ferret);
        // Unreadable is missing evidence, never "nothing was answered": the look decides nothing and tries again.
        if (!read.ok) throw new Error('the answered stamp is unreadable');
        return read.value?.toolUseId;
      },
      write: async (ferret, payload, askedAt, transcript) =>
        await writeAskedQuestion(kernel.state, questionSerial, ferret, payload, askedAt, transcript),
      clear: async (ferret, toolUseId) => await clearAskedQuestion(kernel.state, questionSerial, ferret, toolUseId),
      // A Codex ferret's question is in its transcript (the reading feature reads it).
      transcriptEvents: async (ferret, limit) =>
        await built(f.late.reading, 'reading half').questionEvents(ferret, limit),
      conversation: async ferret => await built(f.late.reading, 'reading half').questionConversation(ferret),
      paneForm: panePending(ferrets),
      writeProjected: async (ferret, pending, askedAt, conversation) =>
        await writeProjectedQuestion(
          kernel.state,
          questionSerial,
          ferret,
          pending,
          askedAt,
          () => kernel.clock.now(),
          conversation,
        ),
      asked: async (ferret, toolUseId) => {
        await raiseQuestionAsk(ferret, toolUseId);
        await kernel.events.publish(QuestionAsked, { ferret: parseSessionId(ferret), toolUseId });
      },
      answered: async (ferret, toolUseId) => {
        await closeQuestionAsk(ferret, toolUseId, 'answered');
        await kernel.events.publish(QuestionAnswered, { ferret: parseSessionId(ferret), toolUseId });
      },
    });
    let cancelQuestionWatch: (() => void) | undefined;
    const watchQuestions = (): void => {
      if (stopped) return;
      cancelQuestionWatch = kernel.clock.after(milliseconds(QUESTION_WATCH_MS), () => {
        void (async () => {
          // The Agenda first (once after boot, then only what failed before is retried), so a card never waits on a look.
          if (answersDue) await drainAnswers();
          // What an earlier daemon left owing is looked at once after boot (and again until the ferrets can be listed).
          if (!owingLoaded)
            await loadOwing().catch(error =>
              kernel.log.warn(`conversation could not read the words it owes: ${String(error)}`),
            );
          // Not awaited: one slow send must not hold the look at the questions of every other ferret (one flush runs at a time).
          void flushOwedWords();
          if (!questionAsksReconciled) {
            if (reconcileWait > 0) reconcileWait -= 1;
            else
              await reconcileQuestionAsks().then(
                () => {
                  questionAsksReconciled = true;
                },
                error => {
                  reconcileWait = reconcileBackoff;
                  reconcileBackoff = Math.min(reconcileBackoff * 2, MAX_BACKOFF);
                  askFailure('reconcile')(error);
                },
              );
          } else await questionAsks.settle();
          // A raise the board refused for now is asked again once a minute for half an hour, as well as on every answer.
          if (questionAsks.waiting === 0) waitingTicks = 0;
          else {
            waitingTicks += 1;
            if (waitingTicks <= WAITING_MAX && waitingTicks % WAITING_EVERY === 0)
              await questionAsks.retryWaiting().catch(() => undefined);
          }
          // The cards of the ferrets parked on a prompt (the prompts feature), then the questions themselves.
          await f.late.prompts?.sweep();
          await questionWatch.sweep();
        })()
          .catch(() => undefined)
          .finally(watchQuestions);
      });
    };
    watchQuestions();

    f.late.questions = {
      look: ferret => void questionWatch.look(ferret).catch(() => undefined),
      // An answer landed somewhere: a question card the board refused for now (it was full) is asked for again.
      retryWaiting: async () => {
        waitingTicks = 0;
        await questionAsks.retryWaiting();
      },
      // An answer to one of OUR asks landed: it is read back from the feed (a no-op when `apply` already typed it).
      answered: async () => await drainAnswers(),
      // The ferret stopped or went away: the question it was asking is withdrawn, so `question.json` goes.
      withdraw: async ferret => {
        questionWatch.forget(ferret);
        const stored = await kernel.state.read(QUESTION_STATE, ferret);
        await clearAskedQuestion(kernel.state, questionSerial, ferret);
        // Only the question that was stored when the withdrawal began: a newer one is its own.
        if (stored.ok && stored.value !== undefined)
          await closeQuestionAsk(ferret, stored.value.toolUseId, 'withdrawn');
      },
    };

    return {
      routes: routeTable(sessionAnswerRoutes({ question: askedQuestion, answer: answerQuestion })),
      port: {
        question: async ferret => await askedQuestion(ferret),
        answer: async (ferret, request) => {
          try {
            // No request id comes with the port's call: one is minted, and a repeat finds the question no longer pending.
            await answering.answer(ferret, { ...request, requestId: String(kernel.ids.mint('answer')) });
            return ok(undefined);
          } catch (error) {
            if (error instanceof SessionAnswerError)
              return err({ code: ANSWER_FAILURES[error.failure].code, message: error.message });
            return err({
              code: error instanceof ApiError ? (error.code ?? 'answer_refused') : 'session_answer_failed',
              message: error instanceof Error ? error.message : String(error),
            });
          }
        },
      },
      hooks: () => ({
        // Ferrets' turn watch asks once per look whether a question is open: the stored `question.json` answers.
        'turn.question-open:question': { isOpen: async ferret => (await askedQuestion(ferret)) !== undefined },
      }),
      stop: () => {
        cancelQuestionWatch?.();
        stopped = true;
      },
    };
  },
} satisfies ConversationFeature;
