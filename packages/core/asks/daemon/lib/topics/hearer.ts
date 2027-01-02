/**
 * WHO HEARS THE NEWS OF A TOPIC OR AN ITEM: one ferret, asked of one rule (`whoHears`, Ferrets' contract) and of nothing else. The ferret the
 * thing belongs to hears it when it is interactive; else the first interactive ferret above it; else its nearest lead still there; else nobody,
 * and the news stands on the topic or the item. The facts come from the same read every tidy-up rule uses (`ferretFacts`): who started the ferret,
 * whether a person's own ferret runs it, whether it has ended for good.
 */
import { type HearerReader, whoHears } from '@ferretry/core-ferrets/contract/who-hears';
import { isOwner } from '../../../contract/v2/index.ts';
import type { TopicsContext } from './context.ts';
import { tellWhileStopped } from './tidied-while-stopped.ts';

/** What the rule reads of a ferret: the facts of the tidy-up rules, with a ferret whose mode is not said counted as automatic. */
const readerOf =
  (ctx: TopicsContext): HearerReader =>
  async ferret => {
    const facts = await ctx.deps.ferretFacts?.(ferret);
    return facts === undefined
      ? undefined
      : {
          ended: facts.ended,
          mode: facts.mode ?? 'auto',
          ...(facts.parent === undefined ? {} : { parent: facts.parent }),
        };
  };

/** The ONE ferret that hears news about something that belongs to `ferret`; `undefined`: nobody. */
export async function hearerOf(ctx: TopicsContext, ferret: string): Promise<string | undefined> {
  return (await whoHears(ferret, readerOf(ctx))).hearer;
}

/** One quiet line of news and who it is for. */
export interface News {
  readonly text: string;
  /** The id of the send: a repeat is the same message. A function gets the ferret that is told, for lines that go to one ferret per item. */
  readonly sendId: string | ((told: string) => string);
  /** The ferret that did it: never told of its own act, and what it made is not news to it. */
  readonly actor?: string | undefined;
  /** The ferret whose act a stopped hearer is told of, in one line for all of them (`tidied-while-stopped.ts`). */
  readonly tidy?: string | undefined;
  /** A ferret already told of this act another way: it is not told twice. */
  readonly except?: string | undefined;
}

const usable = (ferret: string | null | undefined): ferret is string =>
  ferret !== null && ferret !== undefined && ferret !== '' && !isOwner(ferret);

/**
 * Tells `ferret` itself, once and held (it starts nobody): for the line a ferret needs to write its own answer, which is not news for whoever
 * stands above it. Nobody is told when `ferret` is the owner or the one that did it. A hearer that was stopped reads the one line for all that was
 * done meanwhile (`tidied-while-stopped.ts`). A failure to tell never undoes what was done.
 */
async function tellTo(ctx: TopicsContext, ferret: string | null | undefined, news: News): Promise<void> {
  if (ctx.deps.tell === undefined || !usable(ferret) || ferret === news.actor || ferret === news.except) return;
  try {
    if (await tellWhileStopped(ctx, ferret, news.tidy)) return;
    await ctx.deps.tell(ferret, news.text, typeof news.sendId === 'string' ? news.sendId : news.sendId(ferret));
  } catch {
    // What was done stays done; a ferret that was not told reads it from the refusal of its next write.
  }
}

/**
 * Tells the ONE hearer of news about what `maker` made. Nobody is told when `maker` is the owner, when it is the one that did it, or when the
 * rule finds no hearer (the news stands on the topic or item).
 */
export async function tellHearer(ctx: TopicsContext, maker: string | null | undefined, news: News): Promise<void> {
  if (ctx.deps.tell === undefined || !usable(maker) || maker === news.actor) return;
  try {
    await tellTo(ctx, await hearerOf(ctx, maker), news);
  } catch {
    // The rule could not be read: what was done stays done.
  }
}
