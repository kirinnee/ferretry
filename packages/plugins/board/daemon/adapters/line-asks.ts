import { createHash } from 'node:crypto';
import { type AsksApiV2, AskIdSchema, AskStateSchema, clipAtWord } from '@ferretry/core-asks/contract/v2';
import type { AskRef, HeldLine, Task } from '../../contract/index.ts';
import type { LeadStop } from '../lib/work/lead-stop.ts';
import { wholeName } from '../lib/work/whole-words.ts';
import { allRows, boardKeyOf, leadOf } from './asks.ts';

const LINES = 'lead-line:';
/** Whether an answer is to the question about a waiting line. It offers "Got it" only, so there is nothing to apply. */
export const isLineEntry = (entry: string): boolean => entry.startsWith(LINES);

const requestIdOf = (verb: string, key: string): string =>
  `board.${verb}.${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;

/** How much of a task's name and of a ferret's the first line takes: more is left out, never cut. */
const NAME_ROOM = 70;
const FERRET_ROOM = 24;

const NOT_KEPT = ', and write it what you decided, because your answer could not be kept for it';

/** The one question about a ferret that is gone, or stopped by somebody whose stop the answer does not take back. It shows the way; nothing starts by it. */
export class LineAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'show' | 'close'>) {}

  /** `ferret`: its name, when it has one. `kept`: whether the answer goes to it by itself once it runs. */
  async ask(
    task: Task,
    held: HeldLine,
    topic: AskRef | null,
    stop: LeadStop,
    { ferret, kept }: { readonly ferret: string | undefined; readonly kept: boolean },
  ): Promise<string> {
    const when = stop.at === undefined ? '' : `:${String(Date.parse(stop.at))}`;
    const trunk = boardKeyOf(`${LINES}${held.task}:v${String(held.version)}:${stop.code}${when}:n`);
    const last = (await this.known(trunk)).at(-1);
    // One the owner closed stays closed for this answer of theirs. Another answer is their own word again.
    if (last !== undefined && (last.is === 'open' || (last.is === 'left' && held.asked !== undefined)))
      return trunk + String(last.nth);
    const key = trunk + String((last?.nth ?? 0) + 1);
    if (this.asks.raiseAgenda === undefined) throw new Error('there is no agenda');
    const quoted = wholeName(task.title, NAME_ROOM);
    const name = quoted ?? 'its task';
    const named = ferret === undefined || ferret.length > FERRET_ROOM ? undefined : ferret;
    // A design is a design and a spec is the plan: the answer's own id says which (`design-wiring.ts`), as the chat's line already does.
    const thing = held.sendId.startsWith('design-') ? 'design' : 'plan';
    const did = held.verb === 'approve' ? `You approved the ${thing} of` : `You asked for changes to the ${thing} of`;
    await this.asks.raiseAgenda(
      {
        agenda: {
          title:
            stop.code === 'gone'
              ? `Find a new ferret for ${clipAtWord(task.title, 28)}`
              : `${named === undefined ? `The ferret of ${clipAtWord(task.title, 22)}` : named} has stopped.`,
          ...(topic === null ? {} : { topic: AskIdSchema.parse(topic.id) }),
          premise: `${did} ${name}, but ${named ?? 'its ferret'} ${stop.code === 'gone' ? 'is gone' : 'does not run'}.`,
          context: `Why: ${stop.why}.`,
          whereWeAre: `${quoted ?? 'This task'} waits: ${stop.why}.`,
          rounds: [
            {
              action: { type: 'got-it' },
              after:
                stop.code === 'gone'
                  ? 'Nothing starts by this answer. Ask a ferret you started yourself in this project to take this task over: it goes on from where it stands.'
                  : `Nothing starts by this answer. Open ${ferret === undefined ? 'the page of its ferret' : `${ferret}'s page`} and press Resume${kept ? ': it then gets your answer and goes on' : NOT_KEPT}.`,
            },
          ],
          links: { tasks: [task.id], artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: requestIdOf('lead-line', key), raiseKey: key },
      // Nobody opens the chat of a ferret that is gone: it has no record, so Asks' own look (`whose-item.ts`) does not know it either and leaves the item.
      stop.code === 'gone' ? undefined : leadOf(task),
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
