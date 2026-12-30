import {
  type AgendaRead,
  type AskFull,
  type AskRow,
  AnswerInputSchema,
  type AsksApiV2,
  isOwner,
  isProgramsItem,
  withoutSaidOnJoined,
} from '@ferretry/core-asks/contract/v2';
import type { Task } from '../../contract/index.ts';
import { isOnNamedTopic, putOnTopicAt } from '../lib/work/threads.ts';
import { agreesToBuild, type HisPress, type SaidBeside, saysBuild } from '../lib/work/his-press.ts';

type Asks = Pick<AsksApiV2, 'find' | 'show' | 'child' | 'readAgenda' | 'topicsJoinedAll'>;
type Item = AskFull['id'];
type AskState = AskRow['state'];

/** The newest items of a ferret, and of a task, that are looked at. */
const MAX_ITEMS = 200;
/** How many such pages of a ferret's own items are looked through for his presses: he may answer the oldest of them today. */
const MAX_PAGES = 5;
/** How many of them are read at one moment: Asks answers "busy" to a ferret's two hundred at once, every time. */
const AT_ONCE = 4;
/** How long a read that failed waits before it is tried once more. */
const AGAIN_MS = 250;

/** The line of an item that says how to answer it ("What I need from you: Choose Build it or No."): it shows nothing of the work. */
const NEED = /^\W*what i need from you\b.*$/gimu;

/** How the item is about this task: it is NAMED (its links, else the task it stands on), else it lies on the task's topic. Nothing: it is not. */
const aboutBy = (task: Task, about: AskFull['about'], agenda: AgendaRead | undefined): 'name' | 'topic' | undefined => {
  const named = [...(agenda?.agenda.links.tasks ?? []), ...(about.kind === 'task' ? [about.ref] : [])];
  if (named.length > 0) return named.includes(task.id) ? 'name' : undefined;
  // One that names no task counts only on the task's own topic. A plain item lies on none, and one raised with no topic has its own id
  // there: his "just do it" on either opens no task it does not name.
  return agenda !== undefined && agenda.topic === task.work.topic?.id ? 'topic' : undefined;
};

const valuesOf = (values: Readonly<Record<string, string | readonly string[]>> | undefined): readonly string[] =>
  Object.values(values ?? {}).flat();

/**
 * WHAT THE OWNER WROTE ON HIS AGENDA (docs/board.md "The owner says: no plan"), from the answers Asks STORED, never from a message
 * that says so: that message carries the item's title and questions, and those are a ferret's words.
 *
 * Three things are his: a text he typed, a form field he filled, and the LABEL of the option he pressed. An option's id is the ferret's
 * word and nobody showed it to him, so it never counts; a lead that answers for its helper is not the owner.
 */
export class OwnerAnswers {
  constructor(
    private readonly asks: Asks,
    private readonly wait: (ms: number) => Promise<unknown> = async ms => await Bun.sleep(ms),
  ) {}

  /**
   * Whether anything is joined into the topic an item lies on. A word of his on an item that names no task counts by its topic, and a join moves
   * the items of the joined topic onto it: what he said about THAT work must not open a task that stood on the other topic. In doubt (the
   * read of the joins fails) it is joined too, so he is asked.
   */
  private async joinedInto(topic: string): Promise<boolean> {
    if (this.asks.topicsJoinedAll === undefined) return false;
    try {
      const all = await this.twice(async () => await this.asks.topicsJoinedAll?.(topic as never));
      return (all?.length ?? 0) > 1;
    } catch {
      return true;
    }
  }

  /** A read that fails is tried once more before the failure counts: Asks may only be busy at this moment. */
  private async twice<T>(read: () => Promise<T>): Promise<T> {
    return await read().catch(async () => {
      await this.wait(AGAIN_MS);
      return await read();
    });
  }

  /** The agendas this ferret raised, in any of these states. Only these hold rounds of his answers. */
  private async raisedBy(ferret: string, state: AskState[]): Promise<readonly AskRow[]> {
    const query = { in: `ferret:${ferret}` as const, type: ['agenda' as const], state, limit: MAX_ITEMS };
    // An item whose state changes meanwhile may stand on two pages: it counts once, as it was read last.
    const rows = new Map<Item, AskRow>();
    let next: { cursor?: string } = {};
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const from = next;
      const page = await this.twice(async () => await this.asks.find({ ...query, sort: '-at', ...from }));
      for (const row of page.rows) if (row.raiser === ferret) rows.set(row.id, row);
      if (page.next == null) break;
      next = { cursor: page.next };
    }
    return [...rows.values()];
  }

  /** What `read` finds on each of the items, a few at a time, however many there are. */
  private async each<T>(rows: readonly AskRow[], read: (row: AskRow) => Promise<readonly T[]>): Promise<readonly T[]> {
    const found: T[] = [];
    for (let from = 0; from < rows.length; from += AT_ONCE) {
      const few = rows.slice(from, from + AT_ONCE);
      found.push(...(await Promise.all(few.map(async row => await this.twice(async () => await read(row))))).flat());
    }
    return found;
  }

  /** His words since `task` was made (or since `from`), on the items of this ferret and of this task, where the item names no other task or topic. */
  async to(ferret: string, task: Task, from?: string): Promise<readonly string[]> {
    const pages = await Promise.all(
      [`ferret:${ferret}` as const, `task:${task.id}` as const].map(
        async scope =>
          await this.asks.find({
            in: scope,
            state: ['open', 'answered', 'dismissed', 'archived'],
            sort: '-at',
            limit: MAX_ITEMS,
          }),
      ),
    );
    // A press on the program's own item (the yes to a plan) answers the Board: it is no word to this ferret.
    const ids = new Set(pages.flatMap(page => page.rows.filter(row => !isProgramsItem(row)).map(row => row.id)));
    const found: string[] = [];
    for (const id of ids) found.push(...(await this.wordsOn(id, task, from)));
    return found;
  }

  /**
   * His "build it" on the items this ferret raised since `task` was made ({@link HisPress}). The last question on an item counts,
   * and not when he wrote anything after it: those words may change what he said yes to. What he wrote BESIDE the press goes along with it as
   * part of the order (owner, 2026-12-26: "the ferret will decide what to do").
   */
  async presses(ferret: string, task: Task): Promise<readonly HisPress[]> {
    // One that was withdrawn or dismissed asks nothing any more, whatever he pressed on it before.
    const rows = await this.raisedBy(ferret, ['open', 'answered']);
    const since = rows.filter(row => Date.parse(row.at) >= Date.parse(task.createdAt));
    return await this.each(since, async row => await this.pressOn(row.id, row.at));
  }

  /**
   * The words beside EVERY "build it" he pressed on an item of this ferret, for the look that brakes ({@link besideWarning}): in any state, whatever
   * came after it. Wider than {@link presses} on purpose: a press that is in doubt is no yes, but its words still warn.
   */
  async besides(ferret: string): Promise<readonly SaidBeside[]> {
    // None is left out for its age: the list is sorted by when an item was raised, and he may answer an old one today.
    const rows = await this.raisedBy(ferret, ['open', 'answered', 'dismissed', 'archived']);
    return await this.each(rows, async row => await this.besidesOn(row.id, ferret));
  }

  private async besidesOn(id: Item, ferret: string): Promise<readonly SaidBeside[]> {
    const agenda = (await this.asks.readAgenda?.(id))?.agenda;
    return (agenda?.rounds ?? []).flatMap(({ action, reply }) => {
      if (action.type !== 'choice' || reply === undefined || !isOwner(reply.by)) return [];
      const beside = (reply.answer.text ?? '').trim();
      const builds = action.options.some(option => option.id === reply.answer.choice && saysBuild(option.label));
      if (!builds || beside === '') return [];
      return [{ item: id, ferret, names: agenda?.links.tasks ?? [], at: reply.at, beside }];
    });
  }

  private async pressOn(id: Item, raisedAt: string): Promise<readonly HisPress[]> {
    const agenda = await this.asks.readAgenda?.(id);
    if (agenda === undefined || agenda.request !== undefined) return [];
    // Only a plain Got it may come after it: another question, answered or still waiting, may change what he said yes to.
    const round = agenda.agenda.rounds.findLast(each => each.action.type !== 'got-it');
    if (round?.action.type !== 'choice' || round.reply === undefined || !isOwner(round.reply.by)) return [];
    const { options } = round.action;
    const { at, answer } = round.reply;
    const pressed = options.find(option => option.id === answer.choice);
    const builds = options.filter(option => saysBuild(option.label));
    // Typed instead of pressed: he answers the one option that says so.
    const typed = pressed === undefined && builds.length === 1 && agreesToBuild(answer.text ?? '');
    const option = typed ? builds[0] : builds.find(each => each === pressed);
    if (option === undefined) return [];
    const words = typed ? (answer.text as string) : option.label;
    const beside = typed ? '' : (answer.text ?? '').trim();
    const later = (await this.talk(id)).filter(
      line => isOwner(line.who) && Date.parse(line.at) >= Date.parse(at) && ![answer.choice, words].includes(line.text),
    );
    // The words that went WITH the press are one line of the talk, at its very instant. Any other line of his is a word after it.
    const own = later.findIndex(line => line.text === answer.text && Date.parse(line.at) === Date.parse(at));
    if (later.some((_, index) => index !== own)) return [];
    // The answer moved the item one version on; any later version is a rewrite, and what it says now he may never have read.
    const unchanged = answer.version !== undefined && agenda.etag === `${id}.v${String(answer.version + 1)}`;
    const joined = agenda.agenda.links.tasks.length === 0 && (await this.joinedInto(agenda.topic));
    return [
      {
        item: id,
        topic: agenda.topic,
        ...(joined ? { joinedInto: true } : {}),
        names: agenda.agenda.links.tasks,
        raisedAt,
        words,
        ...(beside === '' ? {} : { beside }),
        at,
        option: option.detail ?? '',
        shown: [option.detail ?? '', unchanged ? agenda.agenda.context.replace(NEED, '') : ''].join('\n'),
        unchanged,
      },
    ];
  }

  private async wordsOn(id: Item, task: Task, from?: string): Promise<readonly string[]> {
    const [ask, agenda] = await Promise.all([this.asks.show(id), this.asks.readAgenda?.(id)]);
    const by = ask === undefined ? undefined : aboutBy(task, ask.about, agenda);
    if (ask === undefined || by === undefined || (by === 'topic' && isOnNamedTopic(task))) return [];
    if (by === 'topic' && agenda !== undefined && (await this.joinedInto(agenda.topic))) return [];
    // What he said on a topic the task was put on later is no word for it.
    const putOn = by === 'topic' ? putOnTopicAt(task) : undefined;
    const since = Math.max(Date.parse(from ?? task.createdAt), putOn === undefined ? 0 : Date.parse(putOn));
    const his = (by: string | undefined, at: string | undefined): boolean =>
      by !== undefined && isOwner(by) && Date.parse(at ?? '') >= since;

    const rounds = agenda?.agenda.rounds ?? [];
    const options = rounds.flatMap(round => (round.action.type === 'choice' ? round.action.options : []));
    const replied = rounds.flatMap(({ action, reply }) => {
      if (reply === undefined || !his(reply.by, reply.at)) return [];
      const pressed =
        action.type === 'choice' ? action.options.find(option => option.id === reply.answer.choice)?.label : undefined;
      return [...(pressed === undefined ? [] : [pressed]), ...valuesOf(reply.answer.values)];
    });
    // An item from before the agenda had rounds: its form's values stand in its one answer.
    const old =
      agenda === undefined && his(ask.answeredBy, ask.closedAt) ? AnswerInputSchema.safeParse(ask.answer) : undefined;
    // What he typed is a line of the item's talk, with his name and the time. A press is one too: with the option's id on an agenda.
    // What he said on the number of an item that was joined into this one stands here too, and is about that other item: it opens nothing here.
    const typed = withoutSaidOnJoined(await this.talk(id)).filter(
      line => his(line.who, line.at) && !options.some(option => option.id === line.text),
    );
    return [...replied, ...(old?.success === true ? valuesOf(old.data.values) : []), ...typed.map(line => line.text)];
  }

  private async talk(id: Item) {
    const lines = [];
    let cursor: string | undefined;
    do {
      const page = await this.asks.child(id, 'messages', cursor === undefined ? {} : { cursor });
      lines.push(...page.rows);
      cursor = page.next ?? undefined;
    } while (cursor !== undefined);
    return lines;
  }
}
