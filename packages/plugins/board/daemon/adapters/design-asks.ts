import { createHash } from 'node:crypto';
import { type AskRow, type AsksApiV2, type AskState, AskIdSchema, clipAtWord } from '@ferretry/core-asks/contract/v2';
import type { TaskId } from '../../contract/index.ts';
import { designItemWords } from '../lib/work/design-item.ts';
import type { DesignAsks, DesignClose, DesignItem } from '../lib/work/design-ports.ts';
import { designEntry } from '../lib/work/design-rules.ts';
import type { SeenNow } from '../lib/work/seen-words.ts';
import { boardKeyOf, leadOf, type LeadsAbove, seenNow, seenOnItemOf } from './asks.ts';
import { SPEC_APPROVE, SPEC_CHANGE, SPEC_NOT_NOW } from './spec-asks.ts';

/** The same act is the same request id, so a retry is a replay and never a second item. */
const requestIdOf = (verb: string, ...parts: readonly string[]): string =>
  `board.${verb}.${createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 40)}`;

/** Between an entry and the id of the closed item whose place the new one takes, as a spec's question has it. */
const AFTER = ':after-';

/** What the title takes of the task's own: "Approve the design: " is 20 of the 50. */
const TITLE_TASK = 30;

/** The owner's yes to one version of a design, as ONE agenda item for each version (raise key `board.design:<task>:v<version>`), like a spec's.
 * One that a drop of its task took back (`superseded`, `DroppedAsks`) gets a new item in its place when the task is back: a raise key is used once.
 * After any other end the same version is not asked about again, so a command sent twice asks nothing.
 */
export class AsksDesignAsks implements DesignAsks {
  constructor(
    private readonly asks: Pick<
      AsksApiV2,
      'raiseAgenda' | 'find' | 'show' | 'close' | 'closeIfRevision' | 'readAgenda'
    >,
    private readonly above?: LeadsAbove,
    /** Whether a ferret can have an item now: the Agenda is on. */
    private readonly items?: () => boolean,
  ) {}

  async raise(item: DesignItem): Promise<void> {
    if (this.asks.raiseAgenda === undefined) throw new Error('this build has no agenda to raise it on');
    const rows = await this.rows(item.task.id, item.version, ['open', 'answered', 'dismissed', 'archived']);
    if (rows.some(row => row.state === 'open')) return;
    const last = rows.toSorted((one, other) => Number(other.id.slice(1)) - Number(one.id.slice(1)))[0];
    if (last !== undefined && (await this.asks.show(last.id))?.closeReason !== 'superseded') return;
    const entry = designEntry(item.task.id, item.version);
    const key = boardKeyOf(last === undefined ? entry : `${entry}${AFTER}${last.id}`);
    const { premise, context, whereWeAre, tabs } = designItemWords(item);
    const later = item.inForce !== undefined;
    const after =
      item.task.work.kind === 'find-out'
        ? 'The task is done: the design is its result.'
        : 'Its ferret writes the spec from it, and shows you that before work starts.';
    const ferret = leadOf(item.task);
    await this.asks.raiseAgenda(
      {
        agenda: {
          title: `Approve the design: ${clipAtWord(item.task.title, TITLE_TASK)}`,
          ...(item.topic === undefined ? {} : { topic: AskIdSchema.parse(item.topic.id) }),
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
                    detail: later ? 'This version counts from now on.' : after,
                  },
                  { id: SPEC_CHANGE, label: 'Change it', detail: 'Say what should be different.' },
                  { id: SPEC_NOT_NOW, label: 'Not now', detail: 'Nothing happens until you ask for it again.' },
                ],
                recommended: SPEC_APPROVE,
                why: 'Approve only if this is how you want it.',
              },
              after:
                'To change it, say what: its ferret goes back to finding out, writes a new version and asks you again. If its ferret does not go on by itself, write it a line.',
            },
          ],
          links: { tasks: [item.task.id], artifacts: [] },
        },
        urgency: 1,
        tabs,
      },
      { requestId: requestIdOf('design', key), raiseKey: key, ...(await seenOnItemOf(ferret, this.above, this.items)) },
      ferret,
    );
  }

  async open(task: TaskId, version: number): Promise<string | undefined> {
    return (await this.rows(task, version, ['open']))[0]?.id;
  }

  async seen(task: TaskId, version: number): Promise<SeenNow | undefined> {
    const question = await this.open(task, version);
    return question === undefined ? undefined : await seenNow(this.asks, question);
  }

  async close(task: TaskId, version: number, reason: DesignClose): Promise<void> {
    for (const row of await this.rows(task, version, ['open', 'answered']))
      await this.asks.close(row.id, { reason }, { requestId: requestIdOf('design-close', row.id, reason) });
  }

  async takeBack(task: TaskId, version: number, note: string): Promise<'taken' | 'busy' | 'none'> {
    const [row] = await this.rows(task, version, ['open']);
    const read = row === undefined ? undefined : await this.asks.show(row.id);
    // Answered, and the answer is on its way to the Board: the owner's word comes first.
    if (row === undefined || read === undefined)
      return (await this.rows(task, version, ['answered'])).length > 0 ? 'busy' : 'none';
    // The look and the close are one step in Asks: an answer of the owner's that comes in between wins.
    const closed = await this.asks.closeIfRevision(
      row.id,
      read.version,
      { reason: 'withdrawn', note: clipAtWord(note, 1_000) },
      { requestId: requestIdOf('design-take-back', row.id, String(read.version)) },
    );
    return closed.consumed ? 'taken' : 'busy';
  }

  private async rows(task: TaskId, version: number, state: AskState[]): Promise<readonly AskRow[]> {
    const key = boardKeyOf(designEntry(task, version));
    const own = await this.asks.find({ key, state });
    const later = await this.asks.find({ keyPrefix: `${key}${AFTER}`, state });
    return [...own.rows, ...later.rows];
  }
}
