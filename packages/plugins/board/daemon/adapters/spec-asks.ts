import { createHash } from 'node:crypto';
import {
  type AgendaRaise,
  type AskRow,
  type AsksApiV2,
  type AskState,
  AskIdSchema,
  clipAtWord,
} from '@ferretry/core-asks/contract/v2';
import { ROUNDS_STOPS, SPEC_APPROVE, specIntent } from '../../contract/index.ts';
import {
  specEntry,
  type SpecApprovalDraft,
  type SpecAsks,
  type SpecClose,
} from '../lib/work/spec-service.ts';
import { deriveTaskTitle, NEW_WORK_TITLE } from '../lib/board/task-title.ts';
import { DONE_BY_MERGE, MERGED_GREEN } from '../lib/work/loop-decisions.ts';
import { planItemWords } from '../lib/work/plan-item.ts';
import type { SeenNow } from '../lib/work/seen-words.ts';
import { wholeName } from '../lib/work/whole-words.ts';
import type { BoardDoor } from '../board-door.ts';
import { type AutonomyDraft, autonomyWhat, autonomyWord } from '../lib/work/autonomy-word.ts';
import { boardKeyOf, buildAskedOn, seenNow } from './asks.ts';

/** What a plan needs of the one door: the question for the yes, and one word to the lead of its topic. */
export type SpecDoor = Pick<BoardDoor, 'raise' | 'hand' | 'begun'>;

/** The options of the owner's yes to a spec. A reply names an option by its id, and these ids are the one spelling. */
export { SPEC_APPROVE };
export const SPEC_CHANGE = 'change';
export const SPEC_NOT_NOW = 'not-now';
/** The options of the once-per-topic word (core/asks reads these two ids exactly when it applies the owner's answer). */
export const AUTONOMY_OWN = 'own';
export const AUTONOMY_ASK = 'ask';

/** What the yes is about: the task's title, or, while it is still "New work", the first words of the plan's own goal. */
const planName = (draft: SpecApprovalDraft): string =>
  draft.task.title === NEW_WORK_TITLE
    ? (deriveTaskTitle(specIntent(draft.markdown)) ?? draft.task.title)
    : draft.task.title;

/** How a question about a plan ended when the owner said something other than yes. */
const NO_REASONS: ReadonlySet<string> = new Set(['changes-asked', 'not-now', 'refused', 'dismissed']);

/** Between an entry and the id of the item whose place the new one took: a raise key is used once, so the second item of one version has its own. */
const AFTER = ':after-';
/** Between a topic's question and its later round (asked again after a join of the topic was taken back): `:r2`, `:r3` … */
const ROUND = ':r';

/** The same act is the same request id, so a retry is a replay and never a second agenda. */
const requestIdOf = (verb: string, ...parts: readonly string[]): string =>
  `board.${verb}.${createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 40)}`;

/** What the title takes of the task's own: "Approve the spec: " is 18 of the 50. */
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
  constructor(
    private readonly asks: Pick<
      AsksApiV2,
      'find' | 'show' | 'close' | 'closeIfRevision' | 'readAgenda'
    >,
    private readonly door: SpecDoor,
    /** Whether a ferret can have an item now: the Agenda is on. */
    private readonly items?: () => boolean,
  ) {}

  async approval(draft: SpecApprovalDraft): Promise<void> {
    const make = draft.task.work?.kind === 'make';
    const off = draft.loopsOff === true;
    const rounds = make && !off && draft.noLoop !== true && draft.byMerge !== true;
    // Never a promise of a check that nobody makes; with Loops off no word of one.
    const alone = off
      ? draft.byMerge === true
        ? `Work starts. ${MERGED_GREEN}`
        : 'Work starts.'
      : `Work starts. ${draft.noLoop === true ? 'No other ferret checks it: the spec says no loop.' : DONE_BY_MERGE}`;
    const name = planName(draft);
    const { premise, whereWeAre, context, tabs } = planItemWords({
      name,
      goal: specIntent(draft.markdown),
      markdown: draft.markdown,
      riskTags: draft.task.work?.triage?.risk.tags ?? [],
      reasons: draft.reasons,
      fits: draft.fits,
      loop: draft.loop,
      design: draft.design,
      pulls: draft.pulls,
    });
    const entry = specEntry(draft.task.id, draft.version);
    await this.raise(draft.after === undefined ? entry : `${entry}${AFTER}${draft.after}`, draft.task.owner, {
      agenda: {
        title: `Approve the spec: ${clipAtWord(name, APPROVAL_TITLE_TASK)}`,
        ...(draft.topic === undefined ? {} : { topic: AskIdSchema.parse(draft.topic.id) }),
        premise,
        context,
        whereWeAre,
        rounds: [
          {
            action: {
              type: 'choice',
              options: [
                {
                  id: SPEC_APPROVE,
                  label: 'Approve',
                  detail: rounds
                    ? 'Work starts. When it is built, another ferret checks it.'
                    : make
                      ? alone
                      : 'Work starts.',
                },
                { id: SPEC_CHANGE, label: 'Change it', detail: 'Say what should be different.' },
                { id: SPEC_NOT_NOW, label: 'Not now', detail: 'Nothing happens until you ask for it again.' },
              ],
              recommended: SPEC_APPROVE,
              why: 'Approve only if what will be done is what you want.',
            },
            after: [
              'To change it, say what: its ferret writes a new spec and asks you again. If its ferret does not go on by itself, write it a line.',
              ...(rounds ? [ROUNDS_STOPS] : []),
            ].join(' '),
          },
        ],
        links: { tasks: [draft.task.id], artifacts: [] },
      },
      urgency: 1,
      tabs,
    });
  }

  /**
   * Whether the ferrets of a topic go on without asking is the owner's word, and the topic's own page has the press for it. Its lead hears once that it may
   * be worth a question; the Board asks nothing itself.
   */
  async autonomy(draft: AutonomyDraft): Promise<void> {
    await this.door.hand('autonomy', autonomyWord(draft));
  }

  async autonomySaid(draft: Pick<AutonomyDraft, 'topic' | 'tasks'>): Promise<boolean> {
    const what = autonomyWhat(draft.topic);
    for (const { id, createdAt } of draft.tasks)
      if (await this.door.begun({ task: id, what, since: createdAt })) return true;
    return false;
  }

  /**
   * The question of an entry ends with `reason`: an open one is closed with it; one the owner already ANSWERED (the agenda's own buttons)
   * keeps its answer and the time it ended and gains the reason, so the Log reads "approved", "changes asked" or "not now" and not "answered".
   */
  async withdraw(entry: string, reason: SpecClose, note?: string): Promise<void> {
    for (const ask of await this.rows(entry, ['open', 'answered']))
      await this.asks.close(ask.id, note === undefined ? { reason } : { reason, note }, {
        requestId: requestIdOf('spec-close', ask.id, reason),
      });
  }

  async raised(entry: string): Promise<boolean> {
    return await this.standing(await this.rows(entry, ['open', 'answered', 'dismissed', 'archived']));
  }

  /** Whether the rounds read stand as an asking. */
  private async standing(rows: readonly AskRow[]): Promise<boolean> {
    for (const row of rows) {
      if (row.state === 'open' || row.state === 'answered') return true;
      // A question a join withdrew (it was about the joined topic alone) is no asking: after an Undo the topic is asked again, as its next round.
      // One the owner answered, dismissed or closed stays the last word, and is asked no more.
      if ((await this.asks.show(row.id))?.closeReason !== 'superseded') return true;
    }
    return false;
  }

  async open(entry: string): Promise<string | undefined> {
    return (await this.rows(entry, ['open']))[0]?.id;
  }

  async last(entry: string): Promise<{ readonly id: string; readonly state: 'open' | 'no' | 'over' } | undefined> {
    const rows = await this.rows(entry, ['open', 'answered', 'dismissed', 'archived']);
    const newest = rows.toSorted((one, other) => Number(other.id.slice(1)) - Number(one.id.slice(1)))[0];
    if (newest === undefined) return undefined;
    if (newest.state === 'open') return { id: newest.id, state: 'open' };
    const read = await this.asks.show(newest.id);
    const choice = (read?.answer as { readonly choice?: unknown } | undefined)?.choice;
    const no = choice === SPEC_CHANGE || choice === SPEC_NOT_NOW || NO_REASONS.has(read?.closeReason ?? '');
    return { id: newest.id, state: no ? 'no' : 'over' };
  }

  async seen(entry: string): Promise<SeenNow | undefined> {
    // With the Agenda off no ferret has an item to show it on: the task's page has it.
    if (this.items?.() === false) return undefined;
    const question = await this.open(entry);
    const seen = question === undefined ? undefined : await seenNow(this.asks, question);
    if (seen === undefined || seen === 'nowhere') return seen;
    const alsoAsks = await buildAskedOn(this.asks, seen.item);
    return { ...seen, ...(alsoAsks === undefined ? {} : { alsoAsks }) };
  }

  async takeBack(
    entry: string,
    note: string,
    reason: 'superseded' | 'withdrawn' = 'superseded',
  ): Promise<{ readonly id: string } | 'busy' | undefined> {
    const [row] = await this.rows(entry, ['open']);
    const read = row === undefined ? undefined : await this.asks.show(row.id);
    if (row === undefined || read === undefined) return undefined;
    // The look and the close are one step in Asks: an answer of the owner's that comes in between wins.
    const closed = await this.asks.closeIfRevision(
      row.id,
      read.version,
      { reason, note },
      { requestId: requestIdOf('spec-take-back', row.id, String(read.version)) },
    );
    return closed.consumed ? { id: row.id } : 'busy';
  }

  /** The agendas an entry raised: its own, and each that took an earlier one's place. */
  private async rows(entry: string, state: AskState[]): Promise<readonly AskRow[]> {
    const key = boardKeyOf(entry);
    const own = await this.asks.find({ key, state });
    const later = await this.asks.find({ keyPrefix: `${key}${AFTER}`, state });
    // The later rounds of a topic's question (`:r2` …) are the same question asked again.
    const rounds = entry.startsWith('autonomy:')
      ? await this.asks.find({ keyPrefix: `${key}${ROUND}`, state })
      : { rows: [] };
    return [...own.rows, ...later.rows, ...rounds.rows];
  }

  /** `ferret`: whose chat has the question, and whose item it stands on when one shows the spec; the key alone says what the yes is for. */
  private async raise(entry: string, ferret: string, item: AgendaRaise): Promise<void> {
    // Never dropped without a word: the spec still stands, a note on its task says this, and `fy task approve` says the yes.
    await this.door.raise('spec', { entry, item, ferret });
  }
}
