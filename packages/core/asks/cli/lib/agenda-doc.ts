import {
  AgendaBodySchema,
  AskIdSchema,
  stripAskReferenceSigil,
  AgendaRoundSchema,
  AgendaCreateSchema,
  AgendaReplaceSchema,
  AgendaReplyInputSchema,
  ItemCreateSchema,
  ItemReplaceSchema,
  nullsAsWords,
  type ItemPage,
  NOT_NEEDED,
  itemOfRead,
  MAX_OBJECT_FILE_BYTES,
  agendaChanges,
  changesText,
  openBesideText,
  requireTopicId,
  topicReference,
} from '@ferretry/core-asks/contract/v2';
import { joinWords } from './join-words.ts';
import { documentYaml, lostWordsIn, readConfigText } from '@ferretry/std/yaml';
import { z } from 'zod';
import { FILL_IN } from './old-add.ts';

const ChangeReadSchema = z.object({
  etag: z.string(),
  previous: z.object({ at: z.string() }).optional(),
  agenda: z.unknown().optional(),
});
const ChangePreviousSchema = z.object({
  of: z.string(),
  at: z.string(),
  agenda: z.unknown().optional(),
});
/** What else is open, in the answer to a new item. An older daemon says nothing of it, and what cannot be read is not printed. */
const BesideSchema = z.object({
  count: z.number().int().positive(),
  more: z.literal(true).optional(),
  items: z.array(z.object({ id: z.string(), from: z.string(), title: z.string(), words: z.string() })),
});
/** The two names the agenda verbs go by (one set of verbs, two homes). */
export type AgendaVerbWords = 'topic agenda' | 'agenda doc';
const ReadAgendaSchema = AgendaBodySchema.omit({ rounds: true }).extend({ rounds: z.array(AgendaRoundSchema) });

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
 * `fy topic agenda …` and `fy agenda doc …`: create, read and replace an agenda, and answer its round. (The topic's own verbs, `fy topic new|show|put|ls|items|…`, are Topics'.) A document is
 * a YAML (or JSON) file; `show --yaml` prints the very file `put` takes back (the etag it was read at inside it), so a rewrite is
 * always the whole document and never a fragment. Every call carries one request id, so the daemon applies it once.
 */
export class AgendaDocController {
  constructor(
    private readonly client: TopicsClient,
    private readonly io: TopicsIo,
    /** The words the agenda verbs are run by: `topic agenda` (they go on working) or `agenda doc` (their home when topics are off); the sentences name the one that was run. */
    private readonly agendaVerb: AgendaVerbWords = 'topic agenda',
  ) {}

  /** `show <id> --changes`: this version against the one it replaced (the daemon's previous stored version), as plain text. */
  async #changes(id: string): Promise<void> {
    const route = 'GET /v1/agendas/:id';
    // A rewrite between these reads may make /previous newer than the current document we hold.
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = ChangeReadSchema.parse(await this.client.call(route, { params: { id } }));
      if (current.previous === undefined) {
        this.io.success(`${id} has no earlier version: it has been written once`);
        return;
      }
      const previous = ChangePreviousSchema.parse(await this.client.call(`${route}/previous`, { params: { id } }));
      if (previous.of !== current.etag) continue;
      const changes = agendaChanges(ReadAgendaSchema.parse(previous.agenda), ReadAgendaSchema.parse(current.agenda));
      this.io.success([`${id}: changed since ${previous.at}`, changesText(changes)].join('\n\n'));
      return;
    }
    throw new Error(`${id} is being rewritten right now, try again`);
  }

  async newAgenda(file: string | undefined, distinct = false, reason?: string): Promise<void> {
    const document = withTopicId(await this.#document(file, `${this.agendaVerb} new --file <path | ->`));
    if (distinct && (reason === undefined || reason.trim() === ''))
      throw new Error('--new needs --reason "<why this is a different agenda>"');
    if (!distinct && reason !== undefined) throw new Error('--reason goes with --new');
    const wrapped: unknown = distinct
      ? { ...(wrap(document, 'agenda') as object), newItem: { reason: (reason as string).trim() } }
      : wrap(document, 'agenda');
    this.#made('agenda', await this.#send('POST /v1/agendas', this.#parse(AgendaCreateSchema, wrapped, file)));
  }

  async showAgenda(id: string, yaml: boolean, changes = false): Promise<void> {
    if (changes) return await this.#changes(id);
    const read = (await this.client.call('GET /v1/agendas/:id', { params: { id } })) as {
      etag: string;
      agenda: unknown;
    };
    this.io.success(
      yaml
        ? documentYaml({ etag: read.etag, agenda: withTopicWord(read.agenda as object) }, [
            `${id} as one document: edit it, then \`fy ${this.agendaVerb} put ${id} --file <this file>\`.`,
            'An agenda is written whole. Keep the rounds already answered as they are; rewrite the last in place, or add one after a reply.',
          ])
        : JSON.stringify(read, null, 2),
    );
  }

  async putAgenda(id: string, file: string | undefined, stillTrue: readonly string[] = []): Promise<void> {
    const document = withTopicId(await this.#document(file, `${this.agendaVerb} put ${id} --file <path | ->`));
    needsEtag(document, this.agendaVerb, id);
    const written = this.#parse(AgendaReplaceSchema, withoutReplies(document), file);
    const body =
      stillTrue.length === 0 ? written : { ...written, stillTrue: [...(written.stillTrue ?? []), ...stillTrue] };
    this.#put(id, await this.#send('PUT /v1/agendas/:id', body, { id }));
  }

  /** `fy topic agenda answer <id> --etag E --reply got-it | --choice <option> | --values <file> | --later <instant>`. */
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
      /** The word a risky yes carries (a Request's match, like a branch name); the computer does not refuse a yes without it. */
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
  async addItem(
    file: string | undefined,
    distinct = false,
    reason?: string,
    json = false,
    sameAs?: string,
  ): Promise<void> {
    const other = sameAs === undefined ? undefined : sameAsId(sameAs, distinct, reason);
    const document = withTopicId(await this.#document(file, 'agenda add --file <path | ->'));
    if (distinct && (reason === undefined || reason.trim() === ''))
      throw new Error('--new needs --reason "<why this is a different question>"');
    if (!distinct && other === undefined && reason !== undefined)
      throw new Error('--reason goes with --new or --same-as');
    if (document === null || typeof document !== 'object' || !('type' in document))
      throw new Error(`${file ?? 'the file'} needs \`type:\` (todo, choice, form, long-form or got-it): ${ITEM_HELP}`);
    // The command the old flags are answered with says so where nothing was typed: a gap never reaches the owner.
    const gaps = Object.entries(document).filter(([, value]) => JSON.stringify(value)?.includes(FILL_IN) === true);
    if (gaps.length > 0)
      throw new Error(`write ${gaps.map(([key]) => key).join(', ')} first: "${FILL_IN.trim()}" still stands there`);
    const body = {
      item: document,
      ...(distinct ? { newItem: { reason: (reason as string).trim() } } : {}),
      ...(other === undefined ? {} : { sameAs: other }),
    };
    const made = await this.#sendItem('POST /v1/agendas', this.#parse(ItemCreateSchema, nullsAsWords(body), file));
    // An item that names no topic comes back with its own id, or none: then it stands on no topic and the line says so by saying nothing.
    if (json) return this.io.success(JSON.stringify(made, null, 2));
    const onTopic = made.topic !== undefined && made.topic !== made.id ? ` on ${topicReference(made.topic)}` : '';
    this.io.success(`item ${made.id ?? ''} created${onTopic} (${made.etag ?? ''})`);
    if (made.hint !== undefined) this.io.success(made.hint);
    if (made.joined !== undefined) this.io.success(joinedAtOnceText(made.id ?? '', made.joined));
    const beside = BesideSchema.safeParse(made.beside);
    if (beside.success) this.io.success(openBesideText(made.id ?? '', beside.data, document.type === 'got-it'));
  }

  /** `fy agenda put <id> --file f` for a file with `type:`: the item written whole under the etag its `show --yaml` printed. */
  async putItem(id: string, file: string | undefined, stillTrue: readonly string[] = []): Promise<void> {
    const document = withTopicId(await this.#document(file, `agenda put ${id} --file <path | ->`));
    needsEtag(document, 'agenda', id);
    const { etag, ...item } = (document ?? {}) as Record<string, unknown>;
    const written = this.#parse(
      ItemReplaceSchema,
      nullsAsWords({ etag, item, ...(stillTrue.length === 0 ? {} : { stillTrue }) }),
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
    if (result.hint !== undefined) this.io.success(result.hint);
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
          joinedInto?: string;
          beside?: readonly string[];
        }
      | undefined;
    if (read?.page === undefined) return false;
    const item = itemOfRead({ id, topic: read.topic, agenda: read.agenda, page: read.page });
    this.io.success(
      documentYaml({ etag: read.etag, ...withTopicWord(item) }, [
        `${id} as one file: edit it, then \`fy agenda put ${id} --file <this file>\`.`,
        `Say every part every time. overview: up to 3 boxes, or left out. now: about 80 words, and its last paragraph says what they do. No tabs this time: write ${NOT_NEEDED}.`,
        ...ticksComment(read.page),
        ...joinWords(id, read),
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
    readonly beside?: unknown;
    readonly joined?: { readonly undoUntil: string; readonly notes: readonly string[] };
    readonly changed?: boolean;
    readonly hint?: string;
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
  ): Promise<{ readonly id?: string; readonly etag?: string; readonly changed?: boolean; readonly until?: string }> {
    // One id per call, on every send of it: the daemon applies a request once per id.
    const headers = { 'x-fy-request-id': crypto.randomUUID() };
    return (await this.client.call(route, { ...(params === undefined ? {} : { params }), body, headers })) as never;
  }

  #made(what: string, result: { readonly id?: string; readonly etag?: string }): void {
    this.io.success(`${what} ${result.id ?? ''} created (${result.etag ?? ''})`);
  }

  #put(id: string, result: { readonly etag?: string; readonly changed?: boolean }): void {
    this.io.success(result.changed === true ? `${id} written (${result.etag ?? ''})` : `${id}: no change`);
  }
}

/** The item named with `--same-as`, and why this one belongs to it: both ask the same, or that question needs what was found. */
function sameAsId(typed: string, distinct: boolean, reason: string | undefined): { id: string; why: string } {
  if (distinct)
    throw new Error('--same-as and --new cannot go together: it belongs to that item, or it is an item of its own');
  const id = AskIdSchema.safeParse(stripAskReferenceSigil(typed.trim()));
  if (!id.success) throw new Error(`"${typed}" is no agenda item: write its number, like --same-as A7`);
  if (reason === undefined || reason.trim() === '')
    throw new Error('--same-as needs --reason "<why it belongs to that item>"');
  return { id: id.data, why: reason.trim() };
}

const undoDay = (instant: string): string =>
  new Date(instant).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' });

/** Below the line of the item that was made: what it stands with now, and the way back. */
const joinedAtOnceText = (
  id: string,
  joined: { readonly undoUntil: string; readonly notes: readonly string[] },
): string =>
  [...joined.notes, `Take it back with: fy agenda merge --undo ${id} (until ${undoDay(joined.undoUntil)})`].join('\n');

/** `topic: T12` (or `"#T12"`) of a file, or of its `agenda:`, as the id the topic is kept under. */
function withTopicId(document: unknown): unknown {
  if (document === null || typeof document !== 'object' || Array.isArray(document)) return document;
  const held = document as Record<string, unknown>;
  return {
    ...held,
    ...(typeof held.topic === 'string' ? { topic: requireTopicId(held.topic) } : {}),
    ...(typeof held.agenda === 'object' ? { agenda: withTopicId(held.agenda) } : {}),
  };
}

/** A document as its file is printed: its topic as a file names it (`T12`), so `put` takes the file back. */
const withTopicWord = (document: object): Record<string, unknown> => {
  const held = document as Record<string, unknown>;
  return typeof held.topic === 'string' ? { ...held, topic: topicReference(held.topic).slice(1) } : held;
};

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
  'overview is up to 3 boxes like {label: "Where we are", text: "It opens in three seconds, only the map is left."}, or is left out; now is about 80 words for somebody who knows nothing of it, and its last paragraph says what they do; tabs is a list, or the word not-needed; a link goes into its sentence: [what it is](address).';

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
  if (/unrecognized key/iu.test(message) && /\bsameAs\b/u.test(message))
    return new Error(
      'nothing was made: this daemon is older than this fy and does not take --same-as yet: update the daemon (`fy update`), then write the item again',
    );
  if (/unrecognized key/iu.test(message) && /\bitem\b/u.test(message))
    return new Error(
      'this daemon is older than this fy and does not take items yet: update the daemon (`fy update`), then write the item again',
    );
  if (/not found|404/iu.test(message) && /ticks/u.test(message))
    return new Error('this daemon is older than this fy and has no ticks yet: update the daemon (`fy update`)');
  return error;
}
