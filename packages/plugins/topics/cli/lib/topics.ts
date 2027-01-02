import {
  MAX_OBJECT_FILE_BYTES,
  TOPIC_OWNER_WRITE_HEADER,
  TopicBodySchema,
  TopicCreateSchema,
  TopicJoinResultSchema,
  type TopicRead,
  TopicReplaceSchema,
  TidyLinesSchema,
  TopicUnjoinResultSchema,
  askReference,
  changesText,
  whoseMark,
  topicChanges,
  topicReference,
} from '@ferretry/core-asks/contract/v2';
import { documentYaml, lostWordsIn, readConfigText } from '@ferretry/std/yaml';
import { z } from 'zod';

const ChangeReadSchema = z.object({
  etag: z.string(),
  previous: z.object({ at: z.string() }).optional(),
  goal: z.string().optional(),
  topic: z.record(z.string(), z.unknown()),
});
const ChangePreviousSchema = z.object({
  of: z.string(),
  at: z.string(),
  goal: z.string().optional(),
  topic: z.record(z.string(), z.unknown()),
});

/** The topic as one document: a read gives the goal beside the topic, a file holds it under the title. */
const whole = (read: { readonly goal?: string | undefined; readonly topic: object }): Record<string, unknown> => {
  const { title, ...rest } = read.topic as { readonly title?: unknown };
  return { title, ...(read.goal === undefined ? {} : { goal: read.goal }), ...rest };
};

/** A topic in a command to run: without the sign, which a shell would drop. */
const typed = (id: string): string => topicReference(id).slice(1);

/** One row of the topic list, as far as `topic ls` reads it: `from` / `raiser` say whose it is. */
interface TopicRow {
  readonly id: string;
  readonly title: string;
  readonly from?: string;
  readonly raiser?: string;
}

/** How many topics that are not the ferret's own `topic ls` names ("look first" needs the titles, and an item may go on one that fits). */
const SHOWN_OTHERS = 20;

/** Said beside EVERY item, from the side of the one who reads: whose it is, never unmarked (`whoseMark`). */
const whose = (item: { readonly whose?: string }, reader: string | undefined): string =>
  `  · ${whoseMark(reader, item.whose)}`;

/** The page `topic ls` asks for (the route's most), and the most pages it reads before it says the list goes on. */
const LIST_PAGE = 200;
const MAX_LIST_PAGES = 50;
/** How many more lines a read for one ferret has than it sent: read apart from the contract's own schema, which does not carry it. */
const MORE = z.looseObject({ more: z.number().int().nonnegative().optional() });

/** The daemon calls the topic verbs need; the controller never sees a status code. */
export interface TopicsClient {
  call(
    route: string,
    request?: {
      readonly params?: Record<string, string>;
      readonly query?: Record<string, string>;
      readonly body?: unknown;
      readonly headers?: Record<string, string>;
    },
  ): Promise<unknown>;
}

export interface TopicsIo {
  success(message: string): void;
  readFile(path: string): Promise<string>;
}

/**
 * `fy topic …`: create, read, replace and list a topic, and list the items on it. A topic is a YAML (or JSON) file; `show --yaml` prints
 * the very file `put` takes back (the etag it was read at inside it), so a rewrite is always the whole document and never a fragment.
 * Every write carries one request id, so the daemon applies it once. The routes are the topic's own (`/v1/topics…`) and, for the items on
 * a topic, Asks' list of items.
 */
export class TopicsController {
  constructor(
    private readonly client: TopicsClient,
    private readonly io: TopicsIo,
    private readonly owner = true,
    /** The ferret this `fy` runs inside (`FY_SESSION_ID`): `topic ls` puts its own topics first. Absent at the owner's terminal. */
    private readonly ferret?: string,
  ) {}

  async newTopic(file: string | undefined, distinct = false, reason?: string): Promise<void> {
    const document = await this.#document(file, 'topic new --file <path | ->');
    const why = reason?.trim() ?? '';
    const wrapped: unknown = distinct
      ? { ...(wrap(document, 'topic') as object), newItem: why === '' ? {} : { reason: why } }
      : wrap(document, 'topic');
    this.#made(await this.#send('POST /v1/topics', this.#parse(TopicCreateSchema, wrapped, file)));
  }

  async showTopic(id: string, yaml: boolean, changes = false): Promise<void> {
    if (changes) return await this.#changes(id);
    const read = (await this.client.call('GET /v1/topics/:id', { params: { id } })) as TopicRead;
    this.io.success(
      yaml
        ? documentYaml({ etag: read.etag, topic: whole(read) }, [
            `${typed(id)} as one document: edit it, then \`fy topic put ${typed(id)} --file <this file>\`.`,
            'A topic is written whole: send every tab you keep. `etag` is the read-before-write token: leave it.',
            '`goal` is what the topic is for (one line, at most 200 characters); `goal: ""` takes it away.',
          ])
        : JSON.stringify(
            // Each item of the list says whose it is from the side of the reader, as every other list does (`whoseMark`).
            { ...read, agendas: read.agendas.map(each => ({ ...each, mark: whoseMark(this.ferret, each.whose) })) },
            null,
            2,
          ),
    );
  }

  /** `show <id> --changes`: this version against the one it replaced (the daemon's previous stored version), as plain text. */
  async #changes(id: string): Promise<void> {
    // A rewrite between these reads may make /previous newer than the current document we hold.
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = ChangeReadSchema.parse(await this.client.call('GET /v1/topics/:id', { params: { id } }));
      if (current.previous === undefined) {
        this.io.success(`${topicReference(id)} has no earlier version: it has been written once`);
        return;
      }
      const previous = ChangePreviousSchema.parse(
        await this.client.call('GET /v1/topics/:id/previous', { params: { id } }),
      );
      if (previous.of !== current.etag) continue;
      const changes = topicChanges(TopicBodySchema.parse(whole(previous)), TopicBodySchema.parse(whole(current)));
      this.io.success([`${topicReference(id)}: changed since ${previous.at}`, changesText(changes)].join('\n\n'));
      return;
    }
    throw new Error(`${topicReference(id)} is being rewritten right now, try again`);
  }

  async putTopic(id: string, file: string | undefined): Promise<void> {
    const document = await this.#document(file, `topic put ${typed(id)} --file <path | ->`);
    this.#put(id, await this.#send('PUT /v1/topics/:id', this.#parse(TopicReplaceSchema, document, file), { id }));
  }

  /** Owner shortcuts still read and PUT the whole topic with its etag. */
  async changeTopic(id: string, change: 'autonomy' | 'pin' | 'unpin', value: string): Promise<void> {
    if (!this.owner)
      throw new Error("Topic autonomy and pinned suggestions are the owner's; a ferret may not change them.");
    const read = (await this.client.call('GET /v1/topics/:id', { params: { id } })) as TopicRead;
    const body = TopicBodySchema.parse(read.topic);
    if (change === 'unpin' && !body.pinned.some(pin => pin.id === value))
      throw new Error(`no pinned suggestion ${value} on ${topicReference(id)}`);
    const topic =
      change === 'autonomy'
        ? { ...body, autonomy: value }
        : {
            ...body,
            pinned:
              change === 'unpin'
                ? body.pinned.filter(pin => pin.id !== value)
                : [...body.pinned, { id: `pin-${crypto.randomUUID().slice(0, 8)}`, text: value }],
          };
    const written = this.#parse(TopicReplaceSchema, { etag: read.etag, topic }, undefined);
    this.#put(id, await this.#send('PUT /v1/topics/:id', written, { id }, true));
  }

  /** The owner closes a topic; the daemon says who may. */
  async closeTopic(id: string, why: string | undefined): Promise<void> {
    const done = (await this.#send('POST /v1/topics/:id/close', why === undefined ? {} : { why }, { id })) as {
      closed?: boolean;
    };
    this.io.success(
      done.closed === true ? `${topicReference(id)} is closed` : `${topicReference(id)} is not open: nothing to close`,
    );
  }

  /** Joins topics into one; the daemon says who may, and what moved, what is still open and until when it can be taken back. */
  async mergeTopics(from: readonly string[], into: string, why: string | undefined): Promise<void> {
    const done = TopicJoinResultSchema.parse(
      await this.#send('POST /v1/topics/:id/merge', { from, ...(why === undefined ? {} : { why }) }, { id: into }),
    );
    const names = done.joined.map(topicReference).join(', ');
    this.io.success(
      [
        done.joined.length === 0
          ? `nothing to join: ${done.already.map(topicReference).join(', ')} were joined into ${topicReference(done.into)} already`
          : `${names} joined into ${topicReference(done.into)}: ${String(done.items)} items moved (${String(done.open)} still wait for an answer), ${String(done.tabs)} tabs added`,
        ...done.notes,
        done.joined.length === 0 ? '' : `take it back with: fy topic merge --undo <topic> (until ${done.undoUntil})`,
      ]
        .filter(line => line !== '')
        .join('\n'),
    );
  }

  /** Takes the join of a topic back. */
  async unmergeTopic(id: string): Promise<void> {
    const done = TopicUnjoinResultSchema.parse(await this.#send('POST /v1/topics/:id/unmerge', {}, { id }));
    this.io.success(
      [`${topicReference(done.topic)} is on its own again: ${String(done.items)} items went back`, ...done.notes].join(
        '\n',
      ),
    );
  }

  /** Deletes a topic: the daemon says who may (the owner, or a lead ferret for its own, with a reason). */
  async deleteTopic(id: string, why: string | undefined): Promise<void> {
    const done = (await this.#send('POST /v1/topics/:id/delete', why === undefined ? {} : { why }, { id })) as {
      deleted?: boolean;
    };
    this.io.success(
      done.deleted === true
        ? `${topicReference(id)} is deleted; ${this.owner ? 'topic open brings it back' : 'the owner can bring it back for 30 days'}`
        : `${topicReference(id)} is deleted already: nothing to delete`,
    );
  }

  async openTopic(id: string): Promise<void> {
    const done = (await this.#send('POST /v1/topics/:id/open', {}, { id })) as { opened?: boolean };
    this.io.success(
      done.opened === true
        ? `${topicReference(id)} is open again`
        : `${topicReference(id)} was not closed by the owner: left as it is`,
    );
  }

  async listTopics(): Promise<void> {
    if (this.ferret !== undefined) return await this.#listOwnTopics(this.ferret);
    const page = (await this.client.call('GET /v1/topics')) as {
      rows: readonly { id: string; title: string; state: string }[];
    };
    this.io.success(
      page.rows.length === 0 ? 'no topics' : page.rows.map(row => `${topicReference(row.id)}  ${row.title}`).join('\n'),
    );
  }

  /**
   * `topic ls` inside a ferret: its own open topics first, each with the items open on it, then the newest few that are someone else's and how many more.
   * The list route has no "mine" filter and is left as it is, so every page is read here and the rows are told apart by who raised them.
   */
  async #listOwnTopics(ferret: string): Promise<void> {
    const mine: TopicRow[] = [];
    const theirs: TopicRow[] = [];
    let others = 0;
    let more = false;
    let cursor: string | undefined;
    for (let pages = 0; ; pages++) {
      if (pages === MAX_LIST_PAGES) {
        more = true;
        break;
      }
      const page = (await this.client.call('GET /v1/topics', {
        query: { limit: String(LIST_PAGE), ...(cursor === undefined ? {} : { cursor }) },
      })) as { rows: readonly TopicRow[]; next?: string | null };
      for (const row of page.rows) {
        if (row.from === ferret || row.raiser === ferret) mine.push(row);
        else {
          // The route lists newest first, so the first ones met are the newest.
          if (theirs.length < SHOWN_OTHERS) theirs.push(row);
          others += 1;
        }
      }
      if (page.next === undefined || page.next === null) break;
      cursor = page.next;
    }
    const lines: string[] = [];
    if (mine.length === 0) lines.push('Yours: none. (A topic is made with `fy topic new --file t.yaml`.)');
    else {
      lines.push('Yours:');
      for (const topic of mine) {
        lines.push(`${topicReference(topic.id)}  ${topic.title}`);
        const read = (await this.client.call('GET /v1/agendas', { query: { topic: topic.id, state: 'open' } })) as {
          agendas: readonly { id: string; title: string; action: string; whose?: string }[];
          next?: string;
        };
        if (read.agendas.length === 0) lines.push('  no open items');
        for (const item of read.agendas)
          lines.push(`  ${item.id}  [${item.action}]  ${item.title}${whose(item, this.ferret)}`);
        if (read.next !== undefined)
          lines.push(`  more: fy topic items ${typed(topic.id)} --state open --before ${read.next}`);
      }
    }
    if (theirs.length > 0) {
      lines.push('Not yours (newest first):');
      for (const topic of theirs) lines.push(`${topicReference(topic.id)}  ${topic.title}`);
    }
    if (others > theirs.length) lines.push(`${others - theirs.length} more that are not yours`);
    if (more) lines.push('the list goes on: more topics exist than were read');
    lines.push(...(await this.#tidiedByOthers(ferret)));
    this.io.success(lines.join('\n'));
  }

  /**
   * What other ferrets closed, deleted or joined of this ferret's own things in the last 30 days (the daemon keeps the five newest and counts the rest):
   * one line each, and NOTHING at all, not even a heading, when there is none or the read fails. What was taken back is not in it.
   */
  async #tidiedByOthers(ferret: string): Promise<string[]> {
    const read = await this.client.call('GET /v1/tidy', { query: { ferret } }).then(
      answer => TidyLinesSchema.safeParse(answer),
      () => undefined,
    );
    if (read === undefined || !read.success || read.data.lines.length === 0) return [];
    const reference = (what: 'topic' | 'item', id: string): string =>
      what === 'topic' ? topicReference(id) : askReference(id);
    const rows = read.data.lines.map(line => {
      const act =
        line.kind === 'joined' && line.into !== undefined
          ? `joined into ${reference(line.what, line.into)}`
          : line.kind === 'deleted'
            ? 'deleted'
            : 'closed';
      return `${reference(line.what, line.ask)} '${line.title}' ${act} by ${line.byName}${line.why === undefined ? '' : `: ${line.why}`}`;
    });
    const more = MORE.safeParse(read.data).data?.more ?? 0;
    return ['Tidied by other leads:', ...rows, ...(more > 0 ? [`and ${String(more)} more`] : [])];
  }

  /** `fy topic items <id> [--state S] [--before ID]`: the items on a topic, newest first; the closed ones go on by `--before`. */
  async listItems(topic: string, state: string | undefined, before?: string): Promise<void> {
    const read = (await this.client.call('GET /v1/agendas', {
      query: { topic, ...(state === undefined ? {} : { state }), ...(before === undefined ? {} : { before }) },
    })) as {
      agendas: readonly { id: string; title: string; state: string; action: string; whose?: string }[];
      next?: string;
    };
    const rows = read.agendas.map(
      row => `${row.id}  [${row.state}, ${row.action}]  ${row.title}${whose(row, this.ferret)}`,
    );
    this.io.success(
      read.agendas.length === 0
        ? 'no items'
        : [
            ...rows,
            ...(read.next === undefined
              ? []
              : [
                  `more: fy topic items ${typed(topic)} ${state === undefined ? '' : `--state ${state} `}--before ${read.next}`,
                ]),
          ].join('\n'),
    );
  }

  // ─── private ────────────────────────────────────────────────────────────────────────────────────────────────

  async #document(path: string | undefined, usage: string): Promise<unknown> {
    if (path === undefined) throw new Error(`say which file: \`fy ${usage}\``);
    const written = await this.io.readFile(path);
    if (Buffer.byteLength(written) > MAX_OBJECT_FILE_BYTES)
      throw new Error(`${path} is larger than a topic may be: cut it down to the document itself`);
    const read = readConfigText(written, MAX_OBJECT_FILE_BYTES);
    if (!read.ok)
      throw new Error(
        `${path} does not parse: ${read.errors.map(each => `${each.position === undefined ? '' : `line ${each.position.line}: `}${each.message}`).join('; ')}`,
      );
    const lost = lostWordsIn(written);
    if (lost !== undefined) throw new Error(`${path}, ${lost}`);
    return read.read.value;
  }

  #parse<Schema extends z.ZodType>(schema: Schema, value: unknown, path: string | undefined): z.output<Schema> {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    throw new Error(
      `${path ?? 'the reply'} is not a valid document — ${parsed.error.issues.map(issue => `${issue.path.join('.') || 'file'}: ${issue.message}`).join('; ')}`,
    );
  }

  async #send(
    route: string,
    body: unknown,
    params?: Record<string, string>,
    ownerOnly = false,
  ): Promise<{ readonly id?: string; readonly etag?: string; readonly changed?: boolean }> {
    // One id per call, on every send of it: the daemon applies a request once per id.
    const headers = {
      'x-fy-request-id': crypto.randomUUID(),
      ...(ownerOnly ? { [TOPIC_OWNER_WRITE_HEADER]: '1' } : {}),
    };
    return (await this.client.call(route, { ...(params === undefined ? {} : { params }), body, headers })) as never;
  }

  #made(result: {
    readonly id?: string;
    readonly etag?: string;
    readonly hint?: string;
    readonly existing?: boolean;
  }): void {
    const named = result.id === undefined ? '' : topicReference(result.id);
    if (result.existing !== true) this.io.success(`topic ${named} created (${result.etag ?? ''})`);
    if (result.hint !== undefined) this.io.success(result.hint);
  }

  #put(id: string, result: { readonly etag?: string; readonly changed?: boolean; readonly hint?: string }): void {
    this.io.success(
      result.changed === true
        ? `${topicReference(id)} written (${result.etag ?? ''})${result.hint === undefined ? '' : `\n${result.hint}`}`
        : `${topicReference(id)}: no change`,
    );
  }
}

/** A file may be the document itself or the document under its key (`topic:`); anything else is wrapped for the schema to refuse. */
function wrap(document: unknown, key: string): unknown {
  return document !== null && typeof document === 'object' && key in document ? document : { [key]: document };
}
