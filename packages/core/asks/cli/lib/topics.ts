import {
  AgendaBodySchema,
  AgendaRoundSchema,
  AgendaCreateSchema,
  AgendaReplaceSchema,
  AgendaReplyInputSchema,
  ItemCreateSchema,
  ItemReplaceSchema,
  type ItemPage,
  NOT_NEEDED,
  itemOfRead,
  MAX_OBJECT_FILE_BYTES,
  TopicCreateSchema,
  TopicBodySchema,
  TOPIC_OWNER_WRITE_HEADER,
  type TopicRead,
  TopicReplaceSchema,
  agendaChanges,
  changesText,
  topicChanges,
} from '@ferretry/core-asks/contract/v2';
import { documentYaml, readConfigText } from '@ferretry/std/yaml';
import { z } from 'zod';

const ChangeReadSchema = z.object({
  etag: z.string(),
  previous: z.object({ at: z.string() }).optional(),
  topic: z.unknown().optional(),
  agenda: z.unknown().optional(),
});
const ChangePreviousSchema = z.object({
  of: z.string(),
  at: z.string(),
  topic: z.unknown().optional(),
  agenda: z.unknown().optional(),
});
/** The two names the agenda verbs go by (one set of verbs, two homes). */
export type AgendaVerbWords = 'topic agenda' | 'agenda doc';
const ReadAgendaSchema = AgendaBodySchema.omit({ rounds: true }).extend({ rounds: z.array(AgendaRoundSchema) });

/** One row of the topic list, as far as `topic ls` reads it: `from` / `raiser` say whose it is. */
interface TopicRow {
  readonly id: string;
  readonly title: string;
  readonly from?: string;
  readonly raiser?: string;
}

/** How many topics that are not the ferret's own `topic ls` names (an item goes only on a topic it made, but "look first" needs the titles). */
const SHOWN_OTHERS = 20;

/** The page `topic ls` asks for (the route's most), and the most pages it reads before it says the list goes on. */
const LIST_PAGE = 200;
const MAX_LIST_PAGES = 50;

/** The daemon calls the two objects' verbs need; the controller never sees a status code. */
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
 * `fy topic …` and `fy topic agenda …`: create, read and replace a topic or an agenda, and answer an agenda round. A document is
 * a YAML (or JSON) file; `show --yaml` prints the very file `put` takes back (the etag it was read at inside it), so a rewrite is
 * always the whole document and never a fragment. Every call carries one request id, so the daemon applies it once.
 */
export class TopicsController {
  constructor(
    private readonly client: TopicsClient,
    private readonly io: TopicsIo,
    private readonly owner = true,
    /** The ferret this `fy` runs inside (`FY_SESSION_ID`): `topic ls` puts its own topics first. Absent at the owner's terminal. */
    private readonly ferret?: string,
    /** The words the agenda verbs are run by: `topic agenda` (they go on working) or `agenda doc` (their home when topics are off); the sentences name the one that was run. */
    private readonly agendaVerb: AgendaVerbWords = 'topic agenda',
  ) {}

  async newTopic(file: string | undefined, distinct = false, reason?: string): Promise<void> {
    const document = await this.#document(file, 'topic new --file <path | ->');
    if (distinct && (reason === undefined || reason.trim() === ''))
      throw new Error('--new needs --reason "<why this is a different topic>"');
    if (!distinct && reason !== undefined) throw new Error('--reason goes with --new');
    const wrapped: unknown = distinct
      ? { ...(wrap(document, 'topic') as object), newItem: { reason: (reason as string).trim() } }
      : wrap(document, 'topic');
    this.#made('topic', await this.#send('POST /v1/topics', this.#parse(TopicCreateSchema, wrapped, file)));
  }

  async showTopic(id: string, yaml: boolean, changes = false): Promise<void> {
    if (changes) return await this.#changes(id, 'topic');
    const read = (await this.client.call('GET /v1/topics/:id', { params: { id } })) as { etag: string; topic: unknown };
    this.io.success(
      yaml
        ? documentYaml({ etag: read.etag, topic: read.topic as Record<string, unknown> }, [
            `${id} as one document: edit it, then \`fy topic put ${id} --file <this file>\`.`,
            'A topic is written whole: send every tab you keep. `etag` is the read-before-write token: leave it.',
          ])
        : JSON.stringify(read, null, 2),
    );
  }

  /** `show <id> --changes`: this version against the one it replaced (the daemon's previous stored version), as plain text. */
  async #changes(id: string, kind: 'topic' | 'agenda'): Promise<void> {
    const route = kind === 'topic' ? 'GET /v1/topics/:id' : 'GET /v1/agendas/:id';
    // A rewrite between these reads may make /previous newer than the current document we hold.
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = ChangeReadSchema.parse(await this.client.call(route, { params: { id } }));
      if (current.previous === undefined) {
        this.io.success(`${id} has no earlier version: it has been written once`);
        return;
      }
      const previous = ChangePreviousSchema.parse(await this.client.call(`${route}/previous`, { params: { id } }));
      if (previous.of !== current.etag) continue;
      const changes =
        kind === 'topic'
          ? topicChanges(TopicBodySchema.parse(previous.topic), TopicBodySchema.parse(current.topic))
          : agendaChanges(ReadAgendaSchema.parse(previous.agenda), ReadAgendaSchema.parse(current.agenda));
      this.io.success([`${id}: changed since ${previous.at}`, changesText(changes)].join('\n\n'));
      return;
    }
    throw new Error(`${id} is being rewritten right now, try again`);
  }

  async putTopic(id: string, file: string | undefined): Promise<void> {
    const document = await this.#document(file, `topic put ${id} --file <path | ->`);
    this.#put(id, await this.#send('PUT /v1/topics/:id', this.#parse(TopicReplaceSchema, document, file), { id }));
  }

  /** Owner shortcuts still read and PUT the whole topic with its etag. */
  async changeTopic(id: string, change: 'autonomy' | 'pin' | 'unpin', value: string): Promise<void> {
    if (!this.owner)
      throw new Error("Topic autonomy and pinned suggestions are the owner's; a ferret may not change them.");
    const read = (await this.client.call('GET /v1/topics/:id', { params: { id } })) as TopicRead;
    const body = TopicBodySchema.parse(read.topic);
    if (change === 'unpin' && !body.pinned.some(pin => pin.id === value))
      throw new Error(`no pinned suggestion ${value} on ${id}`);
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

  async listTopics(): Promise<void> {
    if (this.ferret !== undefined) return await this.#listOwnTopics(this.ferret);
    const page = (await this.client.call('GET /v1/topics')) as {
      rows: readonly { id: string; title: string; state: string }[];
    };
    this.io.success(page.rows.length === 0 ? 'no topics' : page.rows.map(row => `${row.id}  ${row.title}`).join('\n'));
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
        lines.push(`${topic.id}  ${topic.title}`);
        const read = (await this.client.call('GET /v1/agendas', { query: { topic: topic.id, state: 'open' } })) as {
          agendas: readonly { id: string; title: string; action: string }[];
          next?: string;
        };
        if (read.agendas.length === 0) lines.push('  no open items');
        for (const item of read.agendas) lines.push(`  ${item.id}  [${item.action}]  ${item.title}`);
        if (read.next !== undefined)
          lines.push(`  more: fy topic agenda ls --topic ${topic.id} --state open --before ${read.next}`);
      }
    }
    if (theirs.length > 0) {
      lines.push('Not yours (newest first):');
      for (const topic of theirs) lines.push(`${topic.id}  ${topic.title}`);
    }
    if (others > theirs.length) lines.push(`${others - theirs.length} more that are not yours`);
    if (more) lines.push('the list goes on: more topics exist than were read');
    this.io.success(lines.join('\n'));
  }

  async newAgenda(file: string | undefined, distinct = false, reason?: string): Promise<void> {
    const document = await this.#document(file, `${this.agendaVerb} new --file <path | ->`);
    if (distinct && (reason === undefined || reason.trim() === ''))
      throw new Error('--new needs --reason "<why this is a different agenda>"');
    if (!distinct && reason !== undefined) throw new Error('--reason goes with --new');
    const wrapped: unknown = distinct
      ? { ...(wrap(document, 'agenda') as object), newItem: { reason: (reason as string).trim() } }
      : wrap(document, 'agenda');
    this.#made('agenda', await this.#send('POST /v1/agendas', this.#parse(AgendaCreateSchema, wrapped, file)));
  }

  async showAgenda(id: string, yaml: boolean, changes = false): Promise<void> {
    if (changes) return await this.#changes(id, 'agenda');
    const read = (await this.client.call('GET /v1/agendas/:id', { params: { id } })) as {
      etag: string;
      agenda: unknown;
    };
    this.io.success(
      yaml
        ? documentYaml({ etag: read.etag, agenda: read.agenda as Record<string, unknown> }, [
            `${id} as one document: edit it, then \`fy ${this.agendaVerb} put ${id} --file <this file>\`.`,
            'An agenda is written whole. Keep the rounds already answered as they are; rewrite the last in place, or add one after a reply.',
          ])
        : JSON.stringify(read, null, 2),
    );
  }

  async putAgenda(id: string, file: string | undefined, stillTrue: readonly string[] = []): Promise<void> {
    const document = await this.#document(file, `${this.agendaVerb} put ${id} --file <path | ->`);
    needsEtag(document, this.agendaVerb, id);
    const written = this.#parse(AgendaReplaceSchema, withoutReplies(document), file);
    const body =
      stillTrue.length === 0 ? written : { ...written, stillTrue: [...(written.stillTrue ?? []), ...stillTrue] };
    this.#put(id, await this.#send('PUT /v1/agendas/:id', body, { id }));
  }

  async listAgendas(topic: string | undefined, state: string | undefined, before?: string): Promise<void> {
    if (topic === undefined) throw new Error(`say which topic: \`fy ${this.agendaVerb} ls --topic A12\``);
    const read = (await this.client.call('GET /v1/agendas', {
      query: { topic, ...(state === undefined ? {} : { state }), ...(before === undefined ? {} : { before }) },
    })) as {
      agendas: readonly { id: string; title: string; state: string; action: string }[];
      next?: string;
    };
    const rows = read.agendas.map(row => `${row.id}  [${row.state}, ${row.action}]  ${row.title}`);
    this.io.success(
      read.agendas.length === 0
        ? 'no agendas'
        : [
            ...rows,
            ...(read.next === undefined
              ? []
              : [`more: ${state === undefined ? '' : `--state ${state} `}--before ${read.next}`]),
          ].join('\n'),
    );
  }

  /** `fy topic agenda answer <id> --etag E --got-it | --choice <option> | --values <file> | --later <instant>`. */
  async answerAgenda(
    id: string,
    flags: {
      readonly etag?: string;
      readonly reply?: string;
      readonly choice?: string;
      readonly values?: string;
      /** An instant, or `true` for a bare `--later`: 14 days. */
      readonly later?: string | true;
      readonly text?: string;
      /** What a risky yes needs typed in full (a Request's match, like a branch name). */
      readonly match?: string;
    },
  ): Promise<void> {
    const named = [
      flags.reply !== undefined,
      flags.choice !== undefined,
      flags.values !== undefined,
      flags.later !== undefined,
    ].filter(Boolean).length;
    if (named !== 1)
      throw new Error(
        'give exactly one reply: --reply got-it, --choice <option id>, --values <file> or --later <instant>',
      );
    if (flags.reply !== undefined && flags.reply !== 'got-it') throw new Error('--reply takes got-it');
    if (flags.etag === undefined) throw new Error(`give --etag: the one \`fy ${this.agendaVerb} show\` printed`);
    const reply =
      flags.reply === 'got-it'
        ? { type: 'got-it' }
        : flags.later !== undefined
          ? { type: 'later', ...(flags.later === true ? {} : { until: flags.later }) }
          : flags.choice !== undefined
            ? {
                type: 'choice',
                choice: flags.choice,
                ...(flags.text === undefined ? {} : { text: flags.text }),
                ...(flags.match === undefined ? {} : { match: flags.match }),
              }
            : {
                type: 'form',
                values: await this.#document(flags.values, `${this.agendaVerb} answer --values <path | ->`),
              };
    const sent = await this.#send(
      'POST /v1/agendas/:id/answer',
      this.#parse(AgendaReplyInputSchema, { etag: flags.etag, reply }, undefined),
      { id },
    );
    this.io.success(`${id} answered${sent.until === undefined ? '' : `, back on ${sent.until}`}`);
  }

  // ─── items (plan number 4): `fy agenda add --file`, `fy agenda put --file`, `fy agenda show --yaml` of an item ──────────────────────────────

  /** `fy agenda add --file f`: a ferret writes an item (a file with `type:` and `topic:` or `newTopic:`); the daemon projects it. */
  async addItem(file: string | undefined, distinct = false, reason?: string): Promise<void> {
    const document = await this.#document(file, 'agenda add --file <path | ->');
    if (distinct && (reason === undefined || reason.trim() === ''))
      throw new Error('--new needs --reason "<why this is a different question>"');
    if (!distinct && reason !== undefined) throw new Error('--reason goes with --new');
    if (document === null || typeof document !== 'object' || !('type' in document))
      throw new Error(`${file ?? 'the file'} needs \`type:\` (todo, choice, form, long-form or got-it): ${ITEM_HELP}`);
    const body = { item: document, ...(distinct ? { newItem: { reason: (reason as string).trim() } } : {}) };
    const made = await this.#sendItem('POST /v1/agendas', this.#parse(ItemCreateSchema, body, file));
    // An item that names no topic comes back with its own id, or none: then it stands on no topic and the line says so by saying nothing.
    const onTopic = made.topic !== undefined && made.topic !== made.id ? ` on ${made.topic}` : '';
    this.io.success(`item ${made.id ?? ''} created${onTopic} (${made.etag ?? ''})`);
  }

  /** `fy agenda put <id> --file f` for a file with `type:`: the item written whole under the etag its `show --yaml` printed. */
  async putItem(id: string, file: string | undefined, stillTrue: readonly string[] = []): Promise<void> {
    const document = await this.#document(file, `agenda put ${id} --file <path | ->`);
    needsEtag(document, 'agenda', id);
    const { etag, ...item } = (document ?? {}) as Record<string, unknown>;
    const written = this.#parse(
      ItemReplaceSchema,
      { etag, item, ...(stillTrue.length === 0 ? {} : { stillTrue }) },
      file,
    );
    const result = await this.#sendItem('PUT /v1/agendas/:id', written, { id }).catch((error: unknown) => {
      // An ask of an older kind (a choice, a yes-or-no …) is not an agenda: it is never written as an item.
      if (error instanceof Error && /not found/iu.test(error.message) && !/older than this fy/u.test(error.message))
        throw new Error(
          `there is no item ${id}: check the number (an ask of an older kind, a choice or a yes-or-no, is no item and is never written as one: add a new item with \`fy agenda add --file f\`)`,
        );
      throw error;
    });
    this.#put(id, result);
    if (result.hadTicked !== undefined && result.hadTicked.length > 0)
      this.io.success(
        `he had ticked: ${result.hadTicked.map(words => `«${words}»`).join(', ')} (no longer ticked: taken out or reworded)`,
      );
    if (result.detailChanged !== undefined && result.detailChanged.length > 0)
      this.io.success(
        `his tick stays on a step whose detail changed: ${result.detailChanged.map(words => `«${words}»`).join(', ')}`,
      );
  }

  /**
   * `fy agenda show <id> --yaml` for an item that has a page: the item as the one file to edit, with the etag, and his ticks as a comment (never
   * a key: a file never carries ticks). Returns false for any other agenda, which the caller shows as it always did.
   */
  async showItemYaml(id: string): Promise<boolean> {
    const read = (await this.client.call('GET /v1/agendas/:id', { params: { id } }).catch(() => undefined)) as
      | {
          etag: string;
          topic: string;
          agenda: Parameters<typeof itemOfRead>[0]['agenda'];
          page?: ItemPage;
        }
      | undefined;
    if (read?.page === undefined) return false;
    const item = itemOfRead({ id, topic: read.topic, agenda: read.agenda, page: read.page });
    this.io.success(
      documentYaml({ etag: read.etag, ...(item as Record<string, unknown>) }, [
        `${id} as one file: edit it, then \`fy agenda put ${id} --file <this file>\`.`,
        `Say every part every time. A part that is not useful this time: write ${NOT_NEEDED}. The first sentence of need is always in view: keep it under 45 characters.`,
        ...ticksComment(read.page),
        'Never write ticks: they are his.',
      ]),
    );
    return true;
  }

  async #sendItem(
    route: string,
    body: unknown,
    params?: Record<string, string>,
  ): Promise<{
    readonly id?: string;
    readonly etag?: string;
    readonly topic?: string;
    readonly changed?: boolean;
    readonly hadTicked?: readonly string[];
    readonly detailChanged?: readonly string[];
  }> {
    try {
      return (await this.#send(route, body, params)) as never;
    } catch (error) {
      throw olderDaemon(error);
    }
  }

  // ─── private ────────────────────────────────────────────────────────────────────────────────────────────────

  async #document(path: string | undefined, usage: string): Promise<unknown> {
    if (path === undefined) throw new Error(`say which file: \`fy ${usage}\``);
    const written = await this.io.readFile(path);
    if (Buffer.byteLength(written) > MAX_OBJECT_FILE_BYTES)
      throw new Error(`${path} is larger than a topic or an agenda may be: cut it down to the document itself`);
    const read = readConfigText(written, MAX_OBJECT_FILE_BYTES);
    if (!read.ok)
      throw new Error(
        `${path} does not parse: ${read.errors.map(each => `${each.position === undefined ? '' : `line ${each.position.line}: `}${each.message}`).join('; ')}`,
      );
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
  ): Promise<{ readonly id?: string; readonly etag?: string; readonly changed?: boolean; readonly until?: string }> {
    // One id per call, on every send of it: the daemon applies a request once per id.
    const headers = {
      'x-fy-request-id': crypto.randomUUID(),
      ...(ownerOnly ? { [TOPIC_OWNER_WRITE_HEADER]: '1' } : {}),
    };
    return (await this.client.call(route, { ...(params === undefined ? {} : { params }), body, headers })) as never;
  }

  #made(what: string, result: { readonly id?: string; readonly etag?: string }): void {
    this.io.success(`${what} ${result.id ?? ''} created (${result.etag ?? ''})`);
  }

  #put(id: string, result: { readonly etag?: string; readonly changed?: boolean }): void {
    this.io.success(result.changed === true ? `${id} written (${result.etag ?? ''})` : `${id}: no change`);
  }
}

/** A rewrite stands on the version it was read at: a file made by hand has none, so the refusal names the way that works, in one line to run. */
function needsEtag(document: unknown, verb: 'agenda' | AgendaVerbWords, id: string): void {
  if (document === null || typeof document !== 'object' || 'etag' in document) return;
  throw new Error(
    `nothing was written: the file has no \`etag\` (which version of ${id} you changed). Run \`fy ${verb} show ${id} --yaml > item.yaml\`, change the words in item.yaml, then run \`fy ${verb} put ${id} --file item.yaml\`.`,
  );
}

/** A file may be the document itself or the document under its key (`topic:` / `agenda:`); anything else is wrapped for the schema to refuse. */
function wrap(document: unknown, key: string): unknown {
  return document !== null && typeof document === 'object' && key in document ? document : { [key]: document };
}

/** A written agenda carries no replies (they are the owner's, frozen by the daemon): a file read back from `show` drops them. */
function withoutReplies(document: unknown): unknown {
  const doc = document as { agenda?: { rounds?: unknown } };
  const rounds = doc.agenda?.rounds;
  if (!Array.isArray(rounds)) return document;
  return {
    ...doc,
    agenda: {
      ...doc.agenda,
      rounds: rounds.map(round => {
        if (round === null || typeof round !== 'object') return round;
        const { reply: _reply, ...written } = round;
        return written;
      }),
    },
  };
}

/** What a ferret reads when its file has no `type`: the one sentence of how an item is written. */
const ITEM_HELP =
  'say every part every time (about, where, need, tabs: 1 to 3 sentences, or the word not-needed); the first sentence of need is always in view, keep it under 45 characters; a link goes into its sentence: [what it is](address).';

/** His ticks as comment lines: which steps are done and which are open, in the round they belong to. */
export function ticksComment(page: ItemPage): readonly string[] {
  const steps = page.steps ?? [];
  if (steps.length === 0) return [];
  const done = steps.filter(step => Object.hasOwn(page.ticks.done, step.id)).map(step => step.id);
  const open = steps.filter(step => !Object.hasOwn(page.ticks.done, step.id)).map(step => step.id);
  return [
    `His ticks, round ${page.ticks.round}: done ${done.length === 0 ? 'none' : done.join(', ')}; open ${open.length === 0 ? 'none' : open.join(', ')}.`,
  ];
}

/**
 * A daemon from before items takes none of this: its strict body refuses the key. Said plainly, so a new `fy` never shows a raw schema error
 * for what is only an old daemon.
 */
function olderDaemon(error: unknown): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (/unrecognized key/iu.test(message) && /\bitem\b/u.test(message))
    return new Error(
      'this daemon is older than this fy and does not take items yet: update the daemon (`fy daemon update`), then write the item again',
    );
  if (/not found|404/iu.test(message) && /ticks/u.test(message))
    return new Error('this daemon is older than this fy and has no ticks yet: update the daemon (`fy daemon update`)');
  return error;
}
