import {
  isAgendaHeader,
  type AgendaActionRequest,
  type AgendaId,
  type AgendaListSnapshot,
  agendaBriefRequiredProblems,
  AskDocumentSchema,
  MAX_DOCUMENT_FILE_BYTES,
} from '@ferretry/core-asks/contract';
import { documentYaml, lostWordsIn, readConfigText } from '@ferretry/std/yaml';
import { parseAnswer } from './answer.ts';
import { type BriefFile, composeAddRequest, linkFlagNotices, parseBriefFile } from './brief.ts';
import { resolveCardFlag } from './card-flag.ts';
import type { IAgendaBriefInput, IAgendaGateway, IAgendaOutput } from './ports.ts';
import { agendaReference, parseAgendaReference } from './reference.ts';
import {
  renderAgendaHistory,
  renderAgendaItem,
  renderAgendaList,
  renderAgendaMutation,
  wasWithdrawn,
} from './item-render.ts';
import { newItemTabs, tabFieldsOf, tabText } from './tab-flags.ts';
import type {
  AgendaAddOptions,
  AgendaCommandOptions,
  AgendaPutOptions,
  AgendaResolveOptions,
  AgendaSnoozeOptions,
} from './options.ts';
import { twoDecisionsWarning } from './two-decisions.ts';
import { parseNeededBy } from './when.ts';

/**
 * Refuses a new item that does not say what is going on and the facts around it: the owner reads it cold, so the premise
 * and the context are required (the daemon refuses too).
 */
const requireBrief = (request: Extract<AgendaActionRequest, { action: 'add' }>): void => {
  const missing = agendaBriefRequiredProblems(request);
  if (missing.length === 0) return;
  const flags = missing.map(problem => (problem.startsWith('premise') ? '--premise' : '--context')).join(' and ');
  throw new Error(
    `agenda add needs ${flags}: ${missing.join('; ')}. The owner reads the item cold, so say --premise "<what is going on>" --context "<the facts around it>"`,
  );
};

/**
 * Drives `fy agenda …` (and the deprecated `fy attention …`).
 *
 * Every verb defaults to the session the command runs inside, so an agent raising its own blocker
 * needs no id; `--session` targets another board for a human working the fleet. The daemon still
 * decides who may mutate what — this default is a convenience, not authority.
 */
/** The HTTP status a refusal carried, when it carried one. */
const statusOf = (error: unknown): number | undefined =>
  typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined;

export class AsksController {
  constructor(
    private readonly gateway: IAgendaGateway,
    private readonly out: IAgendaOutput,
    private readonly ownSessionId: string | undefined,
    /** Reads `--json-file`; absent where no command can name one. */
    private readonly input?: IAgendaBriefInput,
    /** The clock `--by` reads relative and clock times against; injected so it is testable. */
    private readonly now: () => number = Date.now,
  ) {}

  async list(options: AgendaCommandOptions): Promise<void> {
    const snapshot = await this.gateway.snapshot(this.#target(options));
    this.#report(snapshot, options, () => renderAgendaList(snapshot, new Date(this.now()).toISOString()));
  }

  /** Prints one item, open or resolved; read-only, so a mistyped verb can never raise anything. */
  async show(
    reference: string,
    options: AgendaCommandOptions & { readonly tab?: string; readonly yaml?: boolean },
  ): Promise<void> {
    if (options.yaml === true) return await this.#showDocument(reference, options);
    const id = parseAgendaReference(reference);
    const sessionId = this.#target(options);
    const snapshot = await this.gateway.snapshot(sessionId);
    const open = snapshot.items.find(item => item.id === id);
    const resolved = snapshot.resolved.find(item => item.id === id);
    const listed = open ?? resolved;
    // The lists are a window on the board (the open and the resolved ones it holds); an item that is not in them is asked for by its number: the same read `show --yaml` does.
    const found = listed === undefined || isAgendaHeader(listed) ? await this.#readById(sessionId, id) : listed;
    if (found === undefined) throw new Error(`no agenda item ${agendaReference(id)} in ${sessionId}`);
    if (options.tab !== undefined) {
      this.out.success(tabText(found, options.tab));
      return;
    }
    this.out.success(
      options.json === true
        ? JSON.stringify(found, null, 2)
        : renderAgendaItem(found, new Date(this.now()).toISOString()),
    );
  }

  /** An item read by its number: only the daemon's "not found" (404) says there is none; a busy or restarting daemon is an error as it is. */
  async #readById(sessionId: string, id: string) {
    try {
      return await this.gateway.readItem?.(sessionId, id);
    } catch (error) {
      if (statusOf(error) === 404) return undefined;
      throw error;
    }
  }

  /** `show --yaml`: the item as the one document its raiser edits, then `put --file` writes it back. */
  async #showDocument(reference: string, options: AgendaCommandOptions & { readonly tab?: string }): Promise<void> {
    if (options.json === true || options.tab !== undefined)
      throw new Error('--yaml prints the whole item as a file to edit: it cannot go with --json or --tab');
    const id = parseAgendaReference(reference);
    const { document } = await this.gateway.readDocument(this.#target(options), id);
    this.out.success(
      documentYaml({ ...document }, [
        `${agendaReference(id)} as one document: edit it, then \`fy agenda put ${id} --file <this file>\`.`,
        'Rewrite every field for now. A field left word for word as it was is named back: rewrite it, or list it that still holds: --still-true premise,context.',
        'To answer the owner\'s question, add a line  answer: "<text>"  in the same file.',
        'Change any words, options, tabs (add, remove, reorder, rename). `etag` and `kind` are the read-before-write token and what it is: leave them.',
        'A key that is not here is refused, so nothing is silently ignored.',
      ]),
    );
  }

  /**
   * `put <id> --file f`: replaces the item with the document in `f` (what `show --yaml` printed, edited). Read against the
   * etag it carries: an item that moved since is refused and nothing is written; a file that says what the item already says is
   * "no change".
   */
  async put(reference: string, options: AgendaPutOptions): Promise<void> {
    const id = parseAgendaReference(reference);
    const path = text(options.file);
    if (path === undefined) throw new Error(`say which file: \`agenda put ${id} --file <path | ->\``);
    const written = await this.#read(path);
    if (Buffer.byteLength(written) > MAX_DOCUMENT_FILE_BYTES)
      throw new Error(
        `${path} is larger than the ${Math.round(MAX_DOCUMENT_FILE_BYTES / 1_024)} KiB an item document may be (the most an item can hold): cut it down to the item itself`,
      );
    const read = readConfigText(written, MAX_DOCUMENT_FILE_BYTES);
    if (!read.ok)
      throw new Error(
        `${path} does not parse: ${read.errors.map(each => `${each.position === undefined ? '' : `line ${each.position.line}: `}${each.message}`).join('; ')}`,
      );
    const lost = lostWordsIn(written);
    if (lost !== undefined) throw new Error(`${path}, ${lost}`);
    const parsed = AskDocumentSchema.safeParse(read.read.value);
    if (!parsed.success)
      throw new Error(
        `${path} is not an item document — ${parsed.error.issues.map(issue => `${issue.path.join('.') || 'file'}: ${issue.message}`).join('; ')}`,
      );
    const named = (text(options.stillTrue) ?? '')
      .split(',')
      .map(each => each.trim())
      .filter(each => each !== '');
    const stillTrue = [...(parsed.data.stillTrue ?? []), ...named];
    const result = await this.gateway.putDocument(this.#target(options), id, {
      ...parsed.data,
      ...(stillTrue.length === 0 ? {} : { stillTrue }),
    });
    for (const warning of result.warnings ?? []) this.out.diagnostic(warning);
    this.out.success(
      options.json === true
        ? JSON.stringify(result, null, 2)
        : result.changed
          ? `agenda ${agendaReference(id)} written (${result.etag})`
          : `agenda ${agendaReference(id)}: no change`,
    );
  }

  async history(options: AgendaCommandOptions): Promise<void> {
    const snapshot = await this.gateway.snapshot(this.#target(options));
    this.#report(snapshot, options, () => renderAgendaHistory(snapshot));
  }

  async add(typed: readonly string[], given: AgendaAddOptions): Promise<void> {
    const [file, body] = await this.#inputs(given.jsonFile, given.bodyFile);
    const words = typed;
    const options = given;
    const flag = resolveCardFlag(words, options);
    const tabbed = await tabFieldsOf(options, options.where, path => this.#read(path), stdinCount(options));
    const tabs = newItemTabs(tabbed.tabEdits);
    const written = composeAddRequest(
      flag.words,
      {
        ...withoutBy(options),
        task: flag.todo,
        ...this.#neededBy(options.by),
        ...(body === undefined ? {} : { body }),
      },
      file,
    );
    const composed = {
      ...written,
      ...(tabbed.whereWeAre === undefined ? {} : { whereWeAre: tabbed.whereWeAre }),
      ...(tabs === undefined ? {} : { tabs: [...tabs] }),
    };
    requireBrief(composed);
    const reason = text(options.reason);
    if (options.newItem === true && reason === undefined)
      throw new Error('--new needs --reason "<why this is a different question>"');
    if (options.newItem !== true && reason !== undefined) throw new Error('--reason goes with --new');
    for (const notice of linkFlagNotices(options.link)) this.out.diagnostic(notice);
    const sessionId = this.#target(options);
    // The board is read first so the item just raised can be named by identity rather than guessed at
    // by matching its subject text — kteam's match reported the wrong id for two identical subjects.
    const before = await this.gateway.snapshot(sessionId);
    const warning = twoDecisionsWarning(composed);
    if (warning !== undefined) this.out.diagnostic(warning);
    const closing = options.offerClose === true ? { ...composed, offerClose: true as const } : composed;
    const request = reason === undefined ? closing : { ...closing, newItem: { reason } };
    const carded = flag.card === undefined ? request : { ...request, task: flag.card };
    const after = await this.gateway.apply(sessionId, carded);

    const raised = onlyNewId(before, after);
    const verb = raised === undefined ? 'agenda item recorded' : `agenda ${agendaReference(raised)} recorded`;
    this.#report(after, options, () => renderAgendaMutation(verb, undefined, after, raised));
  }

  async resolve(reference: string, options: AgendaResolveOptions): Promise<void> {
    const id = parseAgendaReference(reference);
    const response = parseAnswer(options);
    const note = text(options.reason) ?? text(options.note);
    const result = text(options.result);
    if (options.ack === true && options.noAck === true) throw new Error('say --ack or --no-ack, not both');
    const snapshot = await this.gateway.apply(this.#target(options), {
      action: 'resolve',
      id,
      ...(note === undefined ? {} : { note }),
      ...(result === undefined ? {} : { result }),
      ...(options.ack === true || options.noAck === true ? { ack: options.ack === true } : {}),
      ...(response === undefined ? {} : { response }),
    });
    const closed = snapshot.resolved.find(item => item.id === id);
    const verb = closed !== undefined && wasWithdrawn(closed) ? 'withdrew the unanswered question' : 'resolved';
    this.#report(snapshot, options, () => renderAgendaMutation(verb, agendaReference(id), snapshot));
  }

  /** The owner puts an item away for a while (`--for 4h`) or until a time (`--until 17:00`); it comes back fresh. */
  async snooze(reference: string, options: AgendaSnoozeOptions): Promise<void> {
    const id = parseAgendaReference(reference);
    const span = text(options.for);
    const at = text(options.until);
    if ((span === undefined) === (at === undefined)) {
      throw new Error('say how long or until when: --for <time> (like 4h) or --until <time> (like 17:00), not both');
    }
    const until =
      span === undefined
        ? parseNeededBy(at ?? '', this.now(), '--until')
        : parseNeededBy(`in ${span}`, this.now(), '--for');
    const snapshot = await this.gateway.apply(this.#target(options), { action: 'snooze', id, until });
    this.#report(snapshot, options, () =>
      renderAgendaMutation(`snoozed until ${until}`, agendaReference(id), snapshot),
    );
  }

  /** The owner brings a parked item (snoozed, or replied to) back to their list now. */
  async unsnooze(reference: string, options: AgendaCommandOptions): Promise<void> {
    const id = parseAgendaReference(reference);
    const snapshot = await this.gateway.apply(this.#target(options), { action: 'unsnooze', id });
    this.#report(snapshot, options, () => renderAgendaMutation('back on the list', agendaReference(id), snapshot));
  }

  async dismiss(reference: string, options: AgendaResolveOptions): Promise<void> {
    const id = parseAgendaReference(reference);
    const note = text(options.note);
    const snapshot = await this.gateway.apply(this.#target(options), {
      action: 'dismiss',
      id,
      ...(note === undefined ? {} : { note }),
    });
    this.#report(snapshot, options, () => renderAgendaMutation('dismissed', agendaReference(id), snapshot));
  }

  /** The JSON body and the Markdown body the flags name, each read once: standard input serves only one. */
  async #inputs(
    jsonPath: string | undefined,
    bodyPath: string | undefined,
  ): Promise<[BriefFile | undefined, string | undefined]> {
    if (text(jsonPath) === '-' && text(bodyPath) === '-') {
      throw new Error('--json-file and --body-file cannot both read standard input; give one a file');
    }
    const file = await this.#briefFile(jsonPath);
    const named = text(bodyPath);
    if (named === undefined) return [file, undefined];
    if (this.input === undefined) throw new Error('--body-file cannot be read here');
    return [file, await this.input.read(named)];
  }

  /** A file a flag names (`-` is standard input). */
  async #read(path: string): Promise<string> {
    if (this.input === undefined) throw new Error(`${path} cannot be read here`);
    return await this.input.read(path);
  }

  /** The JSON body `--json-file` names, or none. */
  async #briefFile(path: string | undefined): Promise<BriefFile | undefined> {
    const named = text(path);
    if (named === undefined) return undefined;
    if (this.input === undefined) throw new Error('--json-file cannot be read here');
    return parseBriefFile(await this.input.read(named));
  }

  /** `--by` read against the clock, as the request's `neededBy`; nothing when it was not given. */
  #neededBy(by: string | undefined): { neededBy?: string } {
    const typed = text(by);
    return typed === undefined ? {} : { neededBy: parseNeededBy(typed, this.now()) };
  }

  /** Which session this invocation acts on. */
  #target(options: AgendaCommandOptions): string {
    const explicit = options.session?.trim() ?? '';
    if (explicit !== '') return explicit;
    const own = this.ownSessionId?.trim() ?? '';
    if (own !== '') return own;
    throw new Error('no session id — run inside a session or pass --session <id>');
  }

  #report(snapshot: AgendaListSnapshot, options: AgendaCommandOptions, human: () => string): void {
    this.out.success(options.json === true ? JSON.stringify(snapshot, null, 2) : human());
  }
}

/** The options minus `--by`, which is read separately into `neededBy`. */
function withoutBy<T extends { readonly by?: string }>(options: T): Omit<T, 'by'> {
  const { by: _by, ...rest } = options;
  return rest;
}

/** A trimmed flag value, or nothing when the flag was absent or blank. */
function text(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? undefined : trimmed;
}

/** The single id present after a write and absent before it, if the write produced exactly one. */
function onlyNewId(before: AgendaListSnapshot, after: AgendaListSnapshot): AgendaId | undefined {
  const known = new Set(before.items.map(item => item.id));
  const added = after.items.filter(item => !known.has(item.id));
  const [first] = added;
  return added.length === 1 ? first?.id : undefined;
}

/** How many of a command's `--json-file` and `--body-file` read standard input: the tab files may take one more. */
const stdinCount = (options: { readonly jsonFile?: string; readonly bodyFile?: string }): number =>
  [options.jsonFile, options.bodyFile].filter(path => path?.trim() === '-').length;
