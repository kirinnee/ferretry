/**
 * THE OTHER FERRETS OF ONE PROJECT: whose open topics and items a ferret is told of, and on whose topics its own items may stand. A ferret of another
 * project is never one, nor is one the Warden started (what it asks is read as a notice, never plain). A ferret whose record cannot be
 * read is in no project, so nothing of it is shown. No project is no common one, so a ferret without one has no neighbours.
 */
import type { AskId } from '../../../contract/v2/index.ts';
import { type AskDb, idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';

/** Work outside every project stands on one board of this id: no project two ferrets share. */
const NO_PROJECT = 'unfiled';
/** The most open topics or items of others one look reads, before those of other projects are left out. */
export const OTHERS_READ = 200;
/** The most of them a new one is compared with: the newest. */
const OTHERS_COMPARED = 50;
/** The titles one line names. */
const NAMED = 5;
/** The most ferrets whose project is remembered. */
const KEPT = 5_000;
/** How long a project that was found is taken as known: a folder can be made a project, or stop being one, while the daemon runs. */
const KEPT_MS = 60_000;
/** How many ferrets are looked up side by side (the first look at a folder may ask Git). */
const AT_ONCE = 8;

interface Known {
  readonly project: string;
  readonly until: number;
}
const kept = new WeakMap<TopicsContext, Map<string, Known>>();

/**
 * The project a ferret shares with others: `undefined` for one in none, one the Warden started and one that cannot be read, or with nobody to
 * ask. Only a project that was found is kept, for a minute; "none" is asked again each time, so a folder that is made a project counts at once.
 */
async function sharedProjectOf(ctx: TopicsContext, ferret: string): Promise<string | undefined> {
  const known = kept.get(ctx) ?? new Map<string, Known>();
  kept.set(ctx, known);
  const now = Date.parse(ctx.deps.clock.now());
  const found = known.get(ferret);
  if (found !== undefined && found.until > now) return found.project;
  known.delete(ferret);
  const facts = await ctx.deps.ferretFacts?.(ferret);
  if (facts?.project === undefined || facts.project === NO_PROJECT || facts.warden === true) return undefined;
  if (known.size >= KEPT) known.clear();
  known.set(ferret, { project: facts.project, until: now + KEPT_MS });
  return facts.project;
}

/** Whether two ferrets are neighbours: each in a project, and in the same one. */
async function neighbours(ctx: TopicsContext, by: string, other: string): Promise<boolean> {
  const mine = await sharedProjectOf(ctx, by);
  return mine !== undefined && mine === (await sharedProjectOf(ctx, other));
}

/** The rows of `by` itself and of its neighbours, in the order they came. */
export async function ofNeighbours<Row extends { readonly raiser: string }>(
  ctx: TopicsContext,
  by: string,
  rows: readonly Row[],
): Promise<readonly Row[]> {
  const near = new Set([by]);
  const mine = await sharedProjectOf(ctx, by);
  const raisers = mine === undefined ? [] : [...new Set(rows.map(row => row.raiser))].filter(raiser => raiser !== by);
  for (let at = 0; at < raisers.length; at += AT_ONCE)
    await Promise.all(
      raisers
        .slice(at, at + AT_ONCE)
        .map(async raiser => void ((await sharedProjectOf(ctx, raiser)) === mine && near.add(raiser))),
    );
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
  ctx.deps.ferretFacts === undefined ||
  (await ctx.deps.isHelper?.(by)) === true ||
  (await neighbours(ctx, by, topic.raiser))
    ? undefined
    : (await sharedProjectOf(ctx, by)) === undefined
      ? `#T${String(topic.id)} is another ferret's topic, and you work in no project this machine knows of, so your item cannot stand on it: make your own (\`newTopic: "<its title>"\` instead of \`topic:\`)`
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
