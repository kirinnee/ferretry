import { createHash } from 'node:crypto';
import { type AsksApiV2, AskIdSchema, AskStateSchema, clipAtWord } from '@ferretry/core-asks/contract/v2';
import { type AskRef, formatTaskRef, type HeldLine, type Task } from '../../contract/index.ts';
import type { LeadStop } from '../lib/work/lead-stop.ts';
import { allRows, boardKeyOf } from './asks.ts';

const LINES = 'lead-line:';
/** Whether an answer is to the question about a waiting line. It offers "Got it" only, so there is nothing to apply. */
export const isLineEntry = (entry: string): boolean => entry.startsWith(LINES);

const requestIdOf = (verb: string, key: string): string =>
  `board.${verb}.${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;

/** The one question about a ferret that is stopped while the owner's answer waits for it. It shows the way; nothing starts by it. */
export class LineAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'show' | 'close'>) {}

  async ask(task: Task, held: HeldLine, topic: AskRef, stop: LeadStop): Promise<string> {
    const when = stop.at === undefined ? '' : `:${String(Date.parse(stop.at))}`;
    const trunk = boardKeyOf(`${LINES}${held.task}:v${String(held.version)}:${stop.code}${when}:n`);
    const last = (await this.known(trunk)).at(-1);
    // One the owner closed stays closed for this answer of theirs. Another answer is their own word again.
    if (last !== undefined && (last.is === 'open' || (last.is === 'left' && held.asked !== undefined)))
      return trunk + String(last.nth);
    const key = trunk + String((last?.nth ?? 0) + 1);
    if (this.asks.raiseAgenda === undefined) throw new Error('there is no agenda');
    const name = `“${clipAtWord(task.title, 60)}”`;
    const did = held.verb === 'approve' ? 'You approved the plan of' : 'You asked for changes to the plan of';
    await this.asks.raiseAgenda(
      {
        agenda: {
          title: `Start the ferret of ${clipAtWord(task.title, 28)}`,
          topic: AskIdSchema.parse(topic.id),
          premise: `${did} ${name}, but its ferret does not run.`,
          context: `Task: ${formatTaskRef(task)}\nWhy: ${stop.why}.`,
          whereWeAre: `${name} waits: ${stop.why}.`,
          rounds: [
            {
              action: { type: 'got-it' },
              after:
                stop.code === 'gone'
                  ? 'Nothing starts by this answer. Ask any ferret to take over this task: it goes on from where it stands.'
                  : 'Nothing starts by this answer. Start its ferret on its own page: it then gets your answer and goes on.',
            },
          ],
          links: { tasks: [task.id], artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: requestIdOf('lead-line', key), raiseKey: key },
    );
    return key;
  }

  /** What was asked about this trouble so far, in order. Asks hands back the item it knows for a key, closed ones too, so each question has a number. */
  private async known(
    trunk: string,
  ): Promise<readonly { readonly nth: number; readonly is: 'open' | 'left' | 'over' }[]> {
    const known: { nth: number; is: 'open' | 'left' | 'over' }[] = [];
    for (const { id } of await allRows(this.asks, { keyPrefix: trunk, state: AskStateSchema.options })) {
      const ask = await this.asks.show(id);
      const nth = Number(ask?.raiseKey?.slice(trunk.length));
      if (ask === undefined || !Number.isInteger(nth)) continue;
      const left = ask.state === 'answered' || ask.closeReason === 'dismissed';
      known.push({ nth, is: ask.state === 'open' ? 'open' : left ? 'left' : 'over' });
    }
    return known.sort((a, b) => a.nth - b.nth);
  }

  async close(key: string): Promise<void> {
    for (const { id } of await allRows(this.asks, { key, state: ['open'] }))
      await this.asks.close(id, { reason: 'superseded' }, { requestId: requestIdOf('lead-line-close', id) });
  }
}
