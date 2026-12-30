/**
 * ONE PRESS FOR ONE PLAN. The yes to a plan stands on the item of its ferret (`hung/statements.ts`). When that item also asks "Build it?", the owner
 * reads one thing twice: the Approve of the plan IS that question. An item whose ferret marked it so loses its own question and shows the buttons
 * of the plan alone; of any other its ferret is told, and nothing is changed.
 *
 * THE MARK IS WHAT THE FERRET SET, never a guess from its sentences: the item itself shows this plan, in a tab `from-work: spec` it wrote itself, and its answers are
 * "Build it" and a no. An item that only names the task may ask to build something else beside it. IN DOUBT THE QUESTION STAYS. And never the other
 * way: "Build it" says no yes to a plan, whose end was perhaps not on the screen.
 */
import {
  type AgendaRead,
  AskRefusedError,
  type AskRef,
  type ItemDocument,
  ItemReplaceSchema,
  itemOfRead,
  MAX_ITEM_TABS,
  NOT_NEEDED,
  needOf,
  paragraphs,
  saysHeavy,
} from '../../../contract/v2/index.ts';
import { actTabId } from '../hung/reads.ts';
import { ASK_BESIDE } from '../hung/statements.ts';
import { idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';
import { replaceItem } from './item-writes.ts';
import { readAgenda } from './reads.ts';
import { numberOf, type StoredAgenda } from './service-parts.ts';
import { objectOf } from './write-parts.ts';

const plain = (label: string): string =>
  label
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
/** The labels the Board takes for "build it" too (`saysBuild`): the whole label, so "Build it later" is none. */
const saysBuild = (label: string): boolean =>
  /^(?:yes )?(?:please )?build (?:it|this|that)(?: please)?$/u.test(plain(label));
/** Answers that say nothing the buttons of the plan do not say. Any other answer makes it another question. */
const saysNo = (label: string): boolean => /^(?:no|no thanks|not now|not yet|later|change it)$/u.test(plain(label));
/** Beside the words of `saysHeavy` (money, something deleted, something public). */
const SIGN_IN = /\b(?:sign|log)(?:s|ged|ging|ing)?[ -]?in\b|\b(?:logins?|passwords?|passkeys?)\b/iu;

const TAB = 'why-build-it';
const NEED = 'Read the plan in its tab. Approve starts the work, Not now leaves it.';

type Written = Omit<ItemDocument, 'urgency' | 'newTopic'>;

/** What is to be done about the item's own question: the item without it, or a word to its ferret. `undefined`: it asks nothing a plan on it asks. */
interface OnePress {
  readonly tell: string;
  /** The item without its question; absent: the question stays. */
  readonly item?: Written;
}

/** `page`: the item as its ferret WROTE it. A read adds a tab for each plan that waits on an item, so in a read every such item seems to show it. */
function onePressOf(read: AgendaRead, page: AgendaRead['page']): OnePress | undefined {
  const { action } = read;
  if (read.state !== 'open' || read.answering === true || read.request !== undefined) return undefined;
  // The owner wrote something: it is the ferret's turn, and only its own next word brings a button back.
  if (read.waiting !== 'owner' || read.hung?.some(act => act.state === 'resting') === true) return undefined;
  if (page?.type !== 'choice' || action.type !== 'choice') return undefined;
  const build = action.options.find(option => saysBuild(option.label));
  const waiting = (read.hung ?? []).filter(act => act.state !== 'ended');
  const [plan] = waiting.filter(act => act.kind === 'spec');
  if (build === undefined || plan === undefined) return undefined;
  const tell = `^${read.id} asks "${build.label}" of its own beside the Approve of the plan of &${plan.thing}, so the owner may answer one thing twice. If it is the same question, write the item again as \`type: got-it\`, without options: Approve is its button. If it asks for anything else, say in its answers what, instead of "${build.label}".`;
  const item = itemOfRead({ id: read.id, topic: read.topic, agenda: read.agenda, page });
  const { options = [], why = '', recommended: _recommended, now, tabs, ...rest } = item;
  const own = tabs === NOT_NEEDED ? [] : tabs;
  const plans = own.flatMap(tab => ('from-work' in tab && tab['from-work'] === 'spec' ? [tab] : []));
  // Joined with another item, it holds more than its own words, and an Undo gives back what stands there: its ferret writes it, never this.
  const joined = read.joinedInto !== undefined || read.joinedHere !== undefined || read.beside !== undefined;
  const marked =
    !joined &&
    waiting.length === 1 &&
    plans.length === 1 &&
    plans[0]?.task === plan.thing &&
    // Added by the machine at a read, and written back with the file: the ferret put no plan there.
    !plans[0].id.startsWith(actTabId(plan)) &&
    options.every(option => saysBuild(option.label) || saysNo(option.label));
  const asked = [item.title, now, why, item.after, ...options.map(option => option.detail)];
  const room = own.length < MAX_ITEM_TABS && !own.some(tab => tab.id === TAB);
  if (!marked || !room || saysHeavy(asked) || asked.some(text => text !== undefined && SIGN_IN.test(text)))
    return { tell };
  // Nothing the ferret wrote is lost: the paragraph that asks for the press that is gone moves into the tab, whole.
  const asks = needOf(now) === undefined ? undefined : paragraphs(now).at(-1);
  const told = asks === undefined ? now : paragraphs(now).slice(0, -1).join('\n\n');
  const says = options.flatMap(({ label, detail }) => (detail === undefined ? [] : [`- **${label}:** ${detail}`]));
  return {
    tell,
    item: {
      ...rest,
      type: 'got-it',
      now: [told, NEED].filter(Boolean).join('\n\n'),
      tabs: [
        ...own,
        { id: TAB, title: 'Why build it', body: [asks, why, says.join('\n')].filter(Boolean).join('\n\n') },
      ],
    } as Written,
  };
}

/**
 * Takes the item's own question off it when it is the one its plan asks. It goes through the one door, under the etag just read: a write or an answer that came
 * in between wins, and the next look ({@link foldAll}) tries again. The answer is what the command of its ferret says.
 */
export async function foldOne(
  ctx: TopicsContext,
  ref: AskRef,
): Promise<{ readonly etag?: string; readonly hint?: string }> {
  const read = await readAgenda(ctx, ref, { existing: false });
  if (read?.hung === undefined || read.action.type !== 'choice') return {};
  const stored = JSON.parse((await objectOf(ctx, numberOf(ref))).body_json) as StoredAgenda;
  const press = onePressOf(read, stored.page);
  if (press === undefined) return {};
  // One that would not fit, or that today's rules take no more, stays as it is.
  const input = ItemReplaceSchema.safeParse({ etag: read.etag, item: press.item });
  if (press.item === undefined || !input.success || read.lead === undefined) return { hint: press.tell };
  try {
    const { etag } = await replaceItem(
      ctx,
      'asks',
      ref,
      input.data,
      { requestId: `one-press:${read.etag}`, by: read.lead },
      { ferret: false },
    );
    return {
      etag,
      hint: `^${read.id} asks nothing of its own any more: the Approve of its plan is that question, and it is the button of the item now. Before you write it again, read it anew (fy agenda show ${read.id} --yaml).`,
    };
  } catch (error) {
    if (error instanceof AskRefusedError) return {};
    throw error;
  }
}

/**
 * Every so often, and when a plan is put up: an item written before its plan, or by an older program. Each by itself: one that breaks holds up no other. The
 * answer says which broke, and why.
 */
export async function foldAll(ctx: TopicsContext): Promise<readonly string[]> {
  const broke: string[] = [];
  for (const { id } of await ctx.deps.store.rows<{ readonly id: number }>(ASK_BESIDE))
    await foldOne(ctx, idText(id)).catch((error: unknown) => broke.push(`${idText(id)}: ${String(error)}`));
  return broke;
}
