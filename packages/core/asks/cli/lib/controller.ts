import {
  isAgendaHeader,
  isMachineAgendaId,
  type AgendaId,
  type AgendaListSnapshot,
  AskDocumentSchema,
  MAX_DOCUMENT_FILE_BYTES,
} from '@ferretry/core-asks/contract';
import { documentYaml, lostWordsIn, readConfigText } from '@ferretry/std/yaml';
import { parseAnswer } from './answer.ts';
import type { IAgendaBriefInput, IAgendaGateway, IAgendaOutput, OpenCount } from './ports.ts';
import { agendaReference, parseAgendaReference } from './reference.ts';
import {
  renderAgendaHistory,
  renderAgendaItem,
  renderAgendaList,
  renderAgendaMutation,
  wasWithdrawn,
} from './item-render.ts';
import { tabText } from './tab-text.ts';
import type { AgendaCommandOptions, AgendaPutOptions, AgendaResolveOptions, AgendaSnoozeOptions } from './options.ts';
import { parseNeededBy } from './when.ts';

/** The HTTP status a refusal carried, when it carried one. */
const statusOf = (error: unknown): number | undefined =>
  typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined;

/**
 * Drives `fy agenda …`.
 *
 * Every verb defaults to the session the command runs inside, so an agent following its own item
 * needs no id; `--session` targets another board for a human working the fleet. The daemon still
 * decides who may mutate what — this default is a convenience, not authority.
 */
export class AsksController {
  constructor(
    private readonly gateway: IAgendaGateway,
    private readonly out: IAgendaOutput,
    private readonly ownSessionId: string | undefined,
    /** Reads the file `put` names; absent where no command can name one. */
    private readonly input?: IAgendaBriefInput,
    /** The clock `--until` reads relative and clock times against; injected so it is testable. */
    private readonly now: () => number = Date.now,
  ) {}

  async list(options: AgendaCommandOptions): Promise<void> {
    const snapshot = await this.gateway.snapshot(this.#target(options));
    // The board leaves out what is written on the Agenda: the list is the Agenda's own, the one the app shows in the chat of the ferret.
    const ferret = this.#target(options);
    const open = isMachineAgendaId(ferret) ? undefined : ((await this.gateway.openItems(ferret)) ?? 'unread');
    if (options.json === true) {
      const openItems = open === undefined || open === 'unread' ? undefined : open.items;
      this.out.success(JSON.stringify({ ...snapshot, ...(openItems === undefined ? {} : { openItems }) }, null, 2));
      return;
    }
    this.out.success(renderAgendaList(snapshot, new Date(this.now()).toISOString(), open));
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
        'Rewrite every field for now. What you left word for word as it was is told after the write.',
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
    await this.#acted(verb, id, snapshot, options);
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
    await this.#acted(`snoozed until ${until}`, id, snapshot, options);
  }

  /** The owner brings a parked item (snoozed, or replied to) back to their list now. */
  async unsnooze(reference: string, options: AgendaCommandOptions): Promise<void> {
    const id = parseAgendaReference(reference);
    const snapshot = await this.gateway.apply(this.#target(options), { action: 'unsnooze', id });
    await this.#acted('back on the list', id, snapshot, options);
  }

  async dismiss(reference: string, options: AgendaResolveOptions): Promise<void> {
    const id = parseAgendaReference(reference);
    const note = text(options.note);
    const snapshot = await this.gateway.apply(this.#target(options), {
      action: 'dismiss',
      id,
      ...(note === undefined ? {} : { note }),
    });
    await this.#acted('dismissed', id, snapshot, options);
  }

  /** A file a flag names (`-` is standard input). */
  async #read(path: string): Promise<string> {
    if (this.input === undefined) throw new Error(`${path} cannot be read here`);
    return await this.input.read(path);
  }

  /** Which session this invocation acts on. */
  #target(options: AgendaCommandOptions): string {
    const explicit = options.session?.trim() ?? '';
    if (explicit !== '') return explicit;
    const own = this.ownSessionId?.trim() ?? '';
    if (own !== '') return own;
    throw new Error('no session id — run inside a session or pass --session <id>');
  }

  /** The Agenda's own number for the words of a command; `--json` prints the board alone and asks for none. */
  async #openBeside(options: AgendaCommandOptions): Promise<OpenCount | undefined> {
    return options.json === true ? undefined : await this.gateway.openCount(this.#target(options));
  }

  /** What an act did, with what stands open after it as the Agenda counts it. */
  async #acted(verb: string, id: AgendaId, snapshot: AgendaListSnapshot, options: AgendaCommandOptions): Promise<void> {
    const open = await this.#openBeside(options);
    this.#report(snapshot, options, () => renderAgendaMutation(verb, agendaReference(id), snapshot, open));
  }

  #report(snapshot: AgendaListSnapshot, options: AgendaCommandOptions, human: () => string): void {
    this.out.success(options.json === true ? JSON.stringify(snapshot, null, 2) : human());
  }
}

/** A trimmed flag value, or nothing when the flag was absent or blank. */
function text(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? undefined : trimmed;
}
