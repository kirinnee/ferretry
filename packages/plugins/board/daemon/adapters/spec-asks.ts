import { createHash } from 'node:crypto';
import { type AgendaCreate, type AsksApiV2, AskIdSchema, clipAtWord } from '@ferretry/core-asks/contract/v2';
import { formatTaskRef, ROUNDS_STOPS, SPEC_APPROVE } from '../../contract/index.ts';
import {
  autonomyEntry,
  specEntry,
  type AutonomyDraft,
  type SpecApprovalDraft,
  type SpecAsks,
  type SpecClose,
} from '../lib/work/spec-service.ts';
import { deriveTaskTitle, NEW_WORK_TITLE } from '../lib/board/task-title.ts';
import { boardKeyOf } from './asks.ts';

/** The options of the owner's yes to a spec. A reply names an option by its id, and these ids are the one spelling. */
export { SPEC_APPROVE };
export const SPEC_CHANGE = 'change';
export const SPEC_NOT_NOW = 'not-now';
/** The options of the once-per-topic word (core/asks reads these two ids exactly when it applies the owner's answer). */
export const AUTONOMY_OWN = 'own';
export const AUTONOMY_ASK = 'ask';

/** What the yes is about: the task's title, or, while it is still "New work", the first words of the plan's own goal. */
const planName = (draft: SpecApprovalDraft): string =>
  draft.task.title === NEW_WORK_TITLE ? (deriveTaskTitle(draft.intent) ?? draft.task.title) : draft.task.title;

/** The same act is the same request id, so a retry is a replay and never a second agenda. */
const requestIdOf = (verb: string, ...parts: readonly string[]): string =>
  `board.${verb}.${createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 40)}`;

/** How much of the task's name the first line takes, so the line stays short. */
const SPEC_NAME_LENGTH = 60;

/** What the title takes of the task's own: "Approve the plan: " is 18 of the 50. */
const APPROVAL_TITLE_TASK = 32;

/**
 * The asks a spec raises, as AGENDAS on the task's topic (E7a's objects, written by Asks' `TopicsService`): the owner's yes to one
 * version of one spec (linked to the task, so the topic shows what it is about) and the topic's once-asked word. Each is ONE
 * agenda per entry (its raise key is `board.<entry>`): raising again finds the agenda the key made, so a retry, a replay, a re-write
 * of the same spec and a SECOND task on the same unanswered topic never make a second question. The autonomy agenda's words are the
 * topic's alone and name no task, so every task that needs the answer reads the same question. The owner's answer reaches the board
 * through the committed-answer feed (`spec-wiring.ts`), never through a hook that runs before it is recorded.
 */
export class AsksSpecAsks implements SpecAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'close'>) {}

  async approval(draft: SpecApprovalDraft): Promise<void> {
    const ref = formatTaskRef(draft.task);
    const name = `“${clipAtWord(draft.task.title, SPEC_NAME_LENGTH)}”`;
    const because = draft.reasons.join('; ');
    await this.raise(specEntry(draft.task.id, draft.version), {
      agenda: {
        title: `Approve the plan: ${clipAtWord(planName(draft), APPROVAL_TITLE_TASK)}`,
        topic: AskIdSchema.parse(draft.topic.id),
        premise: `${name} has a spec that needs your yes before it moves on.`,
        context: [
          `Task: ${ref}`,
          draft.intent === '' ? `The spec of ${ref}, version ${String(draft.version)}.` : `Intent: ${draft.intent}`,
          ...(because === '' ? [] : [`Why it needs you: ${because}.`]),
          // How the plan fits the open work and what the yes also does to other tasks (title only, no ids), after everything above: the
          // owner reads it before he says yes, never learns it afterwards. The approve item draws it first on its first screen from here on.
          ...(draft.fits === undefined || draft.fits === '' ? [] : ['', draft.fits]),
        ].join('\n'),
        whereWeAre: `${name} waits at spec version ${String(draft.version)}: it does not move on until you say yes.`,
        rounds: [
          {
            action: {
              type: 'choice',
              options: [
                { id: SPEC_APPROVE, label: 'Approve', detail: 'The spec is right: the task moves on.' },
                { id: SPEC_CHANGE, label: 'Change', detail: 'It needs changes: a new version has to be written.' },
                { id: SPEC_NOT_NOW, label: 'Not now', detail: 'Park the task until you ask for it again.' },
              ],
              recommended: SPEC_APPROVE,
              why: 'Your yes lets the task move on; Change or Not now keep it back.',
            },
            after: [
              'Approve moves the task on, Change keeps it at its spec, Not now parks it. If its ferret does not go on by itself, write it a line.',
              ...(draft.task.work?.kind === 'make' ? [ROUNDS_STOPS] : []),
            ].join(' '),
          },
        ],
        links: { tasks: [draft.task.id], artifacts: [] },
      },
      urgency: 1,
    });
  }

  async autonomy(draft: AutonomyDraft): Promise<void> {
    await this.raise(autonomyEntry(draft.topic), {
      agenda: {
        title: 'How should this topic run?',
        topic: AskIdSchema.parse(draft.topic.id),
        premise:
          'Work on this topic needs one answer, once: should its ferrets keep experimenting, running specs and merging on their own, or ask you every time?',
        context:
          'It holds for the whole topic until you change it. Until you answer, every spec a ferret writes to build something on the topic comes to you.',
        whereWeAre: 'No answer yet: a ferret’s spec to build something on this topic waits for your yes.',
        rounds: [
          {
            action: {
              type: 'choice',
              options: [
                {
                  id: AUTONOMY_OWN,
                  label: 'Keep going on its own',
                  detail:
                    'Specs a ferret thought of run on, and the lead decides when to merge. You are asked about risky steps; what rounds cost is not one of them.',
                },
                {
                  id: AUTONOMY_ASK,
                  label: 'Ask me every time',
                  detail:
                    'Every spec to build something on this topic comes to you. The lead is told to ask before it merges.',
                },
              ],
              recommended: AUTONOMY_ASK,
              why: 'Rounds have no money limit yet, so your yes to a spec is the brake on them.',
            },
            after: `Your pick is the topic’s word from then on. On its own, a task a ferret thought of may run rounds without asking you. ${ROUNDS_STOPS}`,
          },
        ],
        links: { tasks: [], artifacts: [] },
      },
      urgency: 1,
    });
  }

  /**
   * The question of an entry ends with `reason`: an open one is closed with it; one the owner already ANSWERED (the agenda's own buttons)
   * keeps its answer and the time it ended and gains the reason, so the Log reads "approved", "changes asked" or "not now" and not "answered".
   */
  async withdraw(entry: string, reason: SpecClose, note?: string): Promise<void> {
    const found = await this.asks.find({ key: boardKeyOf(entry), state: ['open', 'answered'] });
    for (const ask of found.rows)
      await this.asks.close(ask.id, note === undefined ? { reason } : { reason, note }, {
        requestId: requestIdOf('spec-close', ask.id, reason),
      });
  }

  async raised(entry: string): Promise<boolean> {
    const found = await this.asks.find({
      key: boardKeyOf(entry),
      state: ['open', 'answered', 'dismissed', 'archived'],
      limit: 1,
    });
    return found.rows.length > 0;
  }

  async open(entry: string): Promise<string | undefined> {
    const open = await this.asks.find({ key: boardKeyOf(entry), state: ['open'] });
    return open.rows[0]?.id;
  }

  private async raise(entry: string, input: AgendaCreate): Promise<void> {
    const key = boardKeyOf(entry);
    // A build with no topics has nothing to raise on: the spec still stands, and `fy task approve` says the yes.
    await this.asks.raiseAgenda?.(input, { requestId: requestIdOf('spec', key), raiseKey: key });
  }
}
