/**
 * THE OTHER FERRETS OF ONE PROJECT: whose open topics and items a ferret is told of, and on whose topics its own items may stand. A ferret of another
 * project is never one, nor is one the Warden started (what it asks is read as a notice, never plain). A ferret whose record cannot be
 * read is in no project, so nothing of it is shown. No project is no common one, so a ferret without one has no neighbours.
 */
import type { AskId } from '../../../contract/v2/index.ts';
import { type AskDb, idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';

/** What Ferrets writes for a ferret that works outside every project (a record from before the stamp has none). */
const NO_PROJECT = 'unfiled';
/** The most open topics or items of others one look reads, before those of other projects are left out. */
export const OTHERS_READ = 200;
/** The most of them a new one is compared with: the newest. */
const OTHERS_COMPARED = 50;
/** The titles one line names. */
const NAMED = 5;
/** The most ferrets whose project is remembered. */
const KEPT = 5_000;

/** The project of a ferret never changes after its start, so an answer is kept; "cannot be read" is asked again. */
const kept = new WeakMap<TopicsContext, Map<string, string>>();
const WARDENS = '#warden';

async function projectOf(ctx: TopicsContext, ferret: string): Promise<string | undefined> {
  const known = kept.get(ctx) ?? new Map<string, string>();
  kept.set(ctx, known);
  const found = known.get(ferret);
  if (found !== undefined) return found;
  const facts = await ctx.deps.ferretFacts?.(ferret);
  if (facts === undefined) return undefined;
  const project = facts.warden === true ? WARDENS : (facts.project ?? NO_PROJECT);
  if (known.size >= KEPT) known.clear();
  known.set(ferret, project);
  return project;
}

/** Whether two ferrets are neighbours. With nobody to ask (a daemon part put together without Ferrets) every ferret is. */
async function neighbours(ctx: TopicsContext, by: string, other: string): Promise<boolean> {
  if (ctx.deps.ferretFacts === undefined) return true;
  const [mine, theirs] = await Promise.all([projectOf(ctx, by), projectOf(ctx, other)]);
  return mine !== undefined && mine !== WARDENS && mine !== NO_PROJECT && mine === theirs;
}

/** The rows of `by` itself and of its neighbours, in the order they came. */
export async function ofNeighbours<Row extends { readonly raiser: string }>(
  ctx: TopicsContext,
  by: string,
  rows: readonly Row[],
): Promise<readonly Row[]> {
  const raisers = [...new Set(rows.map(row => row.raiser))].filter(raiser => raiser !== by);
  const near = new Set([by]);
  await Promise.all(raisers.map(async raiser => void ((await neighbours(ctx, by, raiser)) && near.add(raiser))));
  return rows.filter(row => near.has(row.raiser));
}

/** The newest of the neighbours' rows, as many as one check compares. */
export const newestOfNeighbours = async <Row extends { readonly raiser: string }>(
  ctx: TopicsContext,
  by: string,
  rows: readonly Row[],
): Promise<readonly Row[]> => (await ofNeighbours(ctx, by, rows)).slice(0, OTHERS_COMPARED);

/**
 * Whether a ferret's item may stand on a topic it does not lead: an OPEN one that a ferret of its project made. The topic's own text stays its
 * lead's, a topic of a plugin or of the program takes nobody's, and one that is put away takes no NEW item of another ferret (a new round of an
 * item that stands there already opens it, unless the owner closed it or it was deleted: `replacedOf`). A sub-ferret
 * never gets here: it raises nothing (`checkRaiseAuthority`, the route's own refusal), and is refused once more by its record.
 */
export const takesItemsOf = async (
  ctx: TopicsContext,
  by: string,
  topic: Pick<AskDb, 'kind' | 'state' | 'raised_by' | 'raise_key' | 'raiser'>,
): Promise<boolean> =>
  topic.kind === 'topic' &&
  topic.state === 'open' &&
  topic.raised_by === 'agent' &&
  topic.raise_key === null &&
  (await ctx.deps.isHelper?.(by)) !== true &&
  (await neighbours(ctx, by, topic.raiser));

/**
 * Why a ferret's item may not stand on this topic of another ferret, when it is because they share no project: `fy topic ls` names the topics of
 * every project, so the sentence says whose it is not and names the way. `undefined`: another reason.
 */
export const noNeighbourSentence = async (
  ctx: TopicsContext,
  by: string,
  topic: Pick<AskDb, 'id' | 'kind' | 'raised_by' | 'raise_key' | 'raiser'>,
): Promise<string | undefined> =>
  topic.kind !== 'topic' ||
  topic.raised_by !== 'agent' ||
  topic.raise_key !== null ||
  (await ctx.deps.isHelper?.(by)) === true ||
  (await neighbours(ctx, by, topic.raiser))
    ? undefined
    : `#T${String(topic.id)} is no topic of a ferret of your project, so your item cannot stand on it: name one of your project (\`topic:\`), or make your own (\`newTopic: "<its title>"\` instead of \`topic:\`)`;

/** The open topics of the neighbours: how many, and the newest by title. Titles are another ferret's words: masked here, drawn on one line by the page. */
export interface NeighbourTopics {
  readonly count: number;
  /** More were open than one look reads: `count` is then the least there are. */
  readonly more?: true;
  readonly topics: readonly { readonly id: AskId; readonly title: string }[];
}

export async function neighbourTopics(
  ctx: TopicsContext,
  by: string,
  /** The newest open topics of every other ferret, at most {@link OTHERS_READ}. */
  rows: readonly { readonly id: number; readonly title: string; readonly raiser: string }[],
): Promise<NeighbourTopics> {
  const theirs = await ofNeighbours(ctx, by, rows);
  const named = theirs.slice(0, NAMED);
  const titles = await maskedTexts(
    ctx,
    named.map(row => row.title),
  );
  return {
    count: theirs.length,
    ...(rows.length === OTHERS_READ ? { more: true as const } : {}),
    topics: named.map((row, at) => ({ id: idText(row.id), title: titles[at] ?? '' })),
  };
}

/** Every saved secret in these texts replaced by its marker: what a ferret reads of another ferret's words. */
export const maskedTexts = async (ctx: TopicsContext, texts: readonly string[]): Promise<readonly string[]> =>
  ctx.deps.mask === undefined || texts.length === 0 ? texts : await ctx.deps.mask(texts);
