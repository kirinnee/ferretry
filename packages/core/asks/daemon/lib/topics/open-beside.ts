/**
 * WHAT ELSE IS OPEN, told to a ferret that has just made an item: the open questions of the other ferrets of its project, so that it can see
 * whether one of them asks the same. No word rule finds "Pay of the driver" beside "Van and wheels", so nothing is judged here: the rule
 * only puts the likely ones first. The item stands, nothing waits for a reply, and with nothing open beside it nothing is said.
 */
import { type OpenBeside, quotedIn } from '../../../contract/v2/index.ts';
import { TOLD_SQL } from '../../find/plans.ts';
import { likenessTo, oneLine, type Quoting } from '../near.ts';
import { idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';
import { mayStand, roomFor } from './joining-items.ts';
import { maskedTexts, ofNeighbours, OTHERS_READ } from './neighbours.ts';
import { numberOf } from './service-parts.ts';
import { standsWith } from './standing-items.ts';
import { otherItemsSql } from './topic-writes.ts';

/** The most it names. */
export const BESIDE_NAMED = 15;
/** How often it looks at so many for one the join takes: each look reads the item whole, and nearly always the first one is enough. */
const LOOKS = 2;
/** How much of a title and of the words under it stands on its line. */
const LINE_PART = 60;

/** The open ones that wait for the owner, each with his words: the quoted lines of its "now", and what stands under "More" of its boxes. */
export const OPEN_BESIDE_SQL = otherItemsSql(
  `json_extract(o.body_json, '$.whereWeAre') AS now, (SELECT group_concat(json_extract(box.value, '$.more'), char(10)) FROM json_each(o.body_json, '$.page.overview') box) AS more, ${TOLD_SQL} AS tells`,
  " AND a.waiting IS NOT 'ferret'",
);

interface Row {
  readonly id: number;
  readonly title: string;
  readonly why: string;
  readonly raiser: string;
  readonly now: string | null;
  readonly more: string | null;
  readonly tells: number;
}

/** The owner's own words quoted in an item. */
const saidIn = (now: string, more: string): string => `${quotedIn(now)}\n${more}`.trim();

const cut = (words: string): string => {
  const line = oneLine(words);
  return line.length <= LINE_PART ? line : `${line.slice(0, LINE_PART - 1).trimEnd()}…`;
};

/** `undefined`: no other ferret of its project has one open that it could stand with, or none the join would take. */
export async function openBeside(
  ctx: TopicsContext,
  by: string,
  made: {
    readonly id: string;
    readonly title: string;
    readonly type: string;
    readonly now: string;
    readonly overview?: readonly { readonly text: string; readonly more?: string | undefined }[] | undefined;
  },
): Promise<OpenBeside | undefined> {
  const read = await ctx.deps.store.rows<Row>({ sql: OPEN_BESIDE_SQL, params: [by] });
  // One answer settles two questions, one press two things that are only told, and what was found goes to a question; never a question to one that tells.
  const kind = made.type === 'got-it' ? 'tells' : 'asks';
  const like = read.filter(row => standsWith(kind, row.tells === 1 ? 'tells' : 'asks'));
  const rows = (await ofNeighbours(ctx, by, like)).map(row => ({
    row,
    text: { title: row.title, ask: row.why, said: saidIn(row.now ?? '', row.more ?? '') } satisfies Quoting,
  }));
  // What the line offers is a join, so the join's own checks say what stands here: none for an item it would refuse, and none it would refuse.
  const mine = numberOf(made.id);
  if (rows.length === 0 || !(await mayStand(ctx, mine))) return undefined;
  const boxes = made.overview ?? [];
  const score = likenessTo({
    title: made.title,
    ask: boxes[0]?.text ?? made.title,
    said: saidIn(made.now, boxes.map(box => box.more ?? '').join('\n')),
  });
  // The rows come newest first, and a sort keeps the order of equals: the likely ones, then the newest.
  const likely = rows.map(each => ({ ...each, near: score(each.text) })).sort((one, other) => other.near - one.near);
  const hasRoom = await roomFor(ctx, mine);
  const named: typeof likely = [];
  let shut = 0;
  for (let look = 0; look < LOOKS && named.length < BESIDE_NAMED; look += 1) {
    const some = likely.slice(look * BESIDE_NAMED, (look + 1) * BESIDE_NAMED);
    const room = await Promise.all(some.map(async ({ row }) => await hasRoom(row.id)));
    shut += room.filter(each => !each).length;
    named.push(...some.filter((_, at) => room[at]).slice(0, BESIDE_NAMED - named.length));
  }
  if (named.length === 0) return undefined;
  // Masked whole, cut after it: a secret cut in half is no longer known as one.
  const words = await maskedTexts(
    ctx,
    named.flatMap(({ text }) => [text.title, text.said === '' ? text.ask : text.said]),
  );
  return {
    count: rows.length - shut,
    ...(read.length === OTHERS_READ ? { more: true as const } : {}),
    items: named.map(({ row }, at) => ({
      id: idText(row.id),
      from: row.raiser,
      title: cut(words[at * 2] ?? ''),
      words: cut(words[at * 2 + 1] ?? ''),
    })),
  };
}
