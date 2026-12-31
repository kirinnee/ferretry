/**
 * OWN ACCOUNTS of the tools that sign in by themselves (`contract/tool-logins.ts`): the list, the four changes and the one door to an
 * account's sign-in. No log line and no error of this file names a folder; a sentence for a person names the account.
 */
import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import {
  type LentSignIn,
  OWN_ACCOUNT_TOOLS,
  TOOL_LOGIN_USED,
  type ToolLogin,
  type ToolLoginAdd,
  type ToolLoginChanged,
  type ToolLoginCredential,
  type ToolLoginEdit,
  type ToolLoginFile,
  toolLoginFolderNotOwn,
  type ToolLoginList,
  toolLoginMissing,
  toolLoginOff,
  toolLoginSignedOut,
  type ToolLoginSlot,
  toolLoginTwice,
  toolLoginUnknown,
  type ToolLoginView,
  type ToolSignIn,
} from '../../../contract/index.ts';
import { activeDisable } from '../shared/disabled.ts';

/** A change that was not made, in one sentence. `unknown`: there is no such account; `used`: a ferret of an account that is gone has the id. */
export class ToolLoginRefusal extends Error {
  constructor(
    readonly code: 'tool_login_refused' | 'tool_login_unknown' | typeof TOOL_LOGIN_USED,
    message: string,
  ) {
    super(message);
    this.name = 'ToolLoginRefusal';
  }
}
const refuse = (message: string): never => {
  throw new ToolLoginRefusal('tool_login_refused', message);
};

interface ToolLoginDeps {
  readonly files: () => ReadonlyMap<string, ToolLoginFile>;
  /** Whether there is nothing at all under this id: a file that cannot be read is something. */
  readonly free: (id: string) => boolean;
  /** Whether a login of the other kind has this id: one id is one login. */
  readonly otherLogin: (id: string) => boolean;
  /** The name a person reads for a tool. */
  readonly toolName: (tool: string) => string;
  readonly signIn: (tool: string) => ToolSignIn | undefined;
  readonly folders: {
    make(tool: string, id: string): Promise<void>;
    lend(tool: string, id: string): Promise<LentSignIn | undefined>;
    clear(tool: string, id: string): Promise<boolean>;
  };
  /** The runtimes on a login, by name; throws when nobody can say. */
  readonly usedBy: (id: string) => Promise<readonly string[]>;
  /** Whether a ferret that has not ended is on it; `undefined` when that cannot be told. */
  readonly ferretOn: (id: string) => Promise<boolean | undefined>;
  /** Whether the record of any ferret that is kept here names it, an ended or archived one too; `undefined` when that cannot be told. */
  readonly keptOn: (id: string) => Promise<boolean | undefined>;
  readonly create: (id: string, file: ToolLoginFile) => Promise<ConfigWriteOutcome>;
  readonly patch: (id: string, patch: Readonly<Record<string, unknown>>) => Promise<ConfigWriteOutcome>;
  readonly remove: (id: string) => Promise<ConfigWriteOutcome>;
  readonly changed: (id: string, change: ToolLoginChanged['change']) => void;
  readonly nowMs: () => number;
}

const isOwnAccountTool = (tool: string): boolean => (OWN_ACCOUNT_TOOLS as readonly string[]).includes(tool);

export class ToolLoginService {
  constructor(private readonly deps: ToolLoginDeps) {}

  #file(id: string): ToolLoginFile {
    const file = this.deps.files().get(id);
    if (file === undefined)
      throw new ToolLoginRefusal('tool_login_unknown', `There is no account ${id} on this computer`);
    return file;
  }

  get(id: string): ToolLogin | undefined {
    const file = this.deps.files().get(id);
    return file === undefined
      ? undefined
      : { id, harness: file.harness, ...(file.label === undefined ? {} : { label: file.label }) };
  }

  all(): readonly ToolLogin[] {
    return [...this.deps.files().keys()].flatMap(id => this.get(id) ?? []).toSorted((a, b) => a.id.localeCompare(b.id));
  }

  said(id: string): 'yes' | 'no' | 'unknown' {
    const file = this.deps.files().get(id);
    return (file === undefined ? undefined : this.deps.signIn(file.harness)?.lastSaid(id)) ?? 'unknown';
  }

  /** Why no ferret of `tool` may start on this account, from its settings alone; nothing of the tool is run. */
  refusal(id: string, tool: string): string | undefined {
    const name = this.deps.toolName(tool);
    const file = this.deps.files().get(id);
    if (file === undefined || file.harness !== tool) return toolLoginMissing(name, id);
    if (this.deps.otherLogin(id)) return toolLoginTwice(name, id);
    const off = activeDisable(file.disabled, this.deps.nowMs());
    if (off !== undefined) return toolLoginOff(name, id, off.until);
    return this.deps.signIn(tool)?.refusal();
  }

  /** The one door: the sign-in file, for the plugin of the very tool the account belongs to. `asker` is the kernel's word, never the caller's. */
  async lend(asker: string, id: string): Promise<ToolLoginCredential> {
    const name = this.deps.toolName(asker);
    // A sign-in asks for a switched-off account's file too; a start asks `refusal` first.
    if (!isOwnAccountTool(asker) || this.deps.files().get(id)?.harness !== asker)
      return err(toolLoginMissing(name, id));
    if (this.deps.otherLogin(id)) return err(toolLoginTwice(name, id));
    const lent = await this.deps.folders.lend(asker, id);
    return lent === undefined ? err(toolLoginFolderNotOwn(name, id)) : ok(lent);
  }

  async #usedBy(id: string): Promise<readonly string[] | undefined> {
    try {
      return [...(await this.deps.usedBy(id))].toSorted((left, right) => left.localeCompare(right));
    } catch {
      return undefined;
    }
  }

  async #view(id: string, file: ToolLoginFile): Promise<ToolLoginView> {
    const tool = this.deps.toolName(file.harness);
    const refusal = this.refusal(id, file.harness);
    // A tool is run only for an account whose folder is its own; whatever goes wrong is "it did not say".
    const usable = (await this.deps.folders.lend(file.harness, id)) !== undefined;
    const asked = usable
      ? await this.deps
          .signIn(file.harness)
          ?.signedIn(id)
          .catch(() => 'unknown' as const)
      : undefined;
    const signedIn = asked ?? 'unknown';
    const usedBy = await this.#usedBy(id);
    const off = activeDisable(file.disabled, this.deps.nowMs());
    const problem =
      refusal ??
      (!usable
        ? toolLoginFolderNotOwn(tool, id)
        : signedIn === 'no'
          ? toolLoginSignedOut(tool, id)
          : signedIn === 'unknown'
            ? toolLoginUnknown(tool, id)
            : undefined);
    return {
      id: id as ToolLoginView['id'],
      harness: file.harness,
      tool,
      ...(file.label === undefined ? {} : { label: file.label }),
      ...(off === undefined
        ? {}
        : {
            disabled: {
              ...(off.reason === undefined ? {} : { reason: off.reason }),
              ...(off.until === undefined ? {} : { until: off.until }),
            },
          }),
      signedIn,
      ...(usedBy === undefined ? {} : { usedBy }),
      ...(file.clonedFrom === undefined ? {} : { clonedFrom: file.clonedFrom }),
      ...(problem === undefined ? {} : { problem }),
    };
  }

  async list(): Promise<ToolLoginList> {
    const files = [...this.deps.files()].toSorted(([left], [right]) => left.localeCompare(right));
    return {
      toolLogins: await Promise.all(files.map(async ([id, file]) => await this.#view(id, file))),
      tools: OWN_ACCOUNT_TOOLS.flatMap(tool => {
        const signIn = this.deps.signIn(tool);
        if (signIn === undefined) return [];
        const refused = signIn.refusal();
        return [{ harness: tool, tool: this.deps.toolName(tool), ...(refused === undefined ? {} : { refused }) }];
      }),
    };
  }

  /** Throws when there cannot be such an account: asked before the passkey and again right before anything is made. */
  async assertNew({ id, harness }: Pick<ToolLoginAdd, 'id' | 'harness'>): Promise<void> {
    const signIn = this.deps.signIn(harness);
    if (!isOwnAccountTool(harness) || signIn === undefined)
      return refuse(`${this.deps.toolName(harness)} takes no accounts of its own here`);
    const refused = signIn.refusal();
    if (refused !== undefined) return refuse(refused);
    if (id === harness) return refuse(`${id} is the name of this computer’s own sign-in. Choose another name`);
    if (!this.deps.free(id) || this.deps.otherLogin(id))
      return refuse(`There is a login ${id} here already. Choose another name`);
    const kept = await this.deps.keptOn(id);
    if (kept === undefined)
      return refuse(`Ferretry cannot check right now whether ${id} was used before, so nothing was changed. Try again`);
    // Woken, that ferret would go on with the sign-in of whoever has the id now.
    if (kept)
      throw new ToolLoginRefusal(
        TOOL_LOGIN_USED,
        `A ferret here was on an earlier account ${id}, so this name is not given out again. Choose another name`,
      );
  }

  async add(asked: ToolLoginAdd, clonedFrom?: string): Promise<ToolLoginChanged> {
    await this.assertNew(asked);
    const { id, harness, label } = asked;
    // Emptied BEFORE the name exists: from then on a start can only find what this account's own sign-in wrote.
    await this.deps.folders
      .make(harness, id)
      .catch(() => refuse(`The folder of ${id} could not be made; nothing was changed`));
    this.#written(
      await this.deps.create(id, {
        harness,
        ...(label === undefined ? {} : { label }),
        ...(clonedFrom === undefined ? {} : { clonedFrom }),
      }),
    );
    this.deps.changed(id, 'added');
    return { id, change: 'added' };
  }

  /**
   * The slots a copy of a setup names, each made like one a person adds: an empty folder and a name. One whose name is taken here or was an
   * earlier account's, or whose tool takes none on this computer, is left out; nothing that is here changes.
   */
  async adopt(slots: readonly ToolLoginSlot[], from: string): Promise<readonly string[]> {
    const made: string[] = [];
    for (const slot of slots)
      try {
        await this.add(slot, from);
        made.push(slot.id);
      } catch (error) {
        if (!(error instanceof ToolLoginRefusal)) throw error;
      }
    return made;
  }

  async edit(id: string, edit: ToolLoginEdit): Promise<ToolLoginChanged> {
    const file = this.#file(id);
    this.#written(
      await this.deps.patch(id, {
        ...(edit.label === undefined ? {} : { label: edit.label ?? undefined }),
        ...(edit.disabled === undefined ? {} : { disabled: edit.disabled ? (file.disabled ?? {}) : undefined }),
      }),
    );
    this.deps.changed(id, 'edited');
    return { id: id as ToolLoginChanged['id'], change: 'edited' };
  }

  /** Throws when the account cannot be removed now: asked before the passkey and again right before the write. */
  async assertFree(id: string): Promise<void> {
    this.#file(id);
    const users = await this.#usedBy(id);
    const running = await this.deps.ferretOn(id);
    if (users === undefined || (users.length === 0 && running === undefined))
      refuse(`Ferretry cannot check what uses ${id} right now, so it was not removed. Try again`);
    else if (users.length > 0)
      refuse(
        `${users.length === 1 ? 'A runtime still uses' : 'Runtimes still use'} ${id} (${users.join(', ')}). Choose another account there first`,
      );
    if (running === true) refuse(`A ferret is still on ${id}. Stop it first`);
  }

  async remove(id: string): Promise<ToolLoginChanged> {
    await this.assertFree(id);
    const { harness } = this.#file(id);
    await this.deps.signIn(harness)?.release(id);
    this.#written(await this.deps.remove(id));
    const gone = await this.deps.folders.clear(harness, id);
    this.deps.changed(id, 'removed');
    return { id: id as ToolLoginChanged['id'], change: 'removed', ...(gone ? {} : { folderStays: true as const }) };
  }

  #written(outcome: ConfigWriteOutcome): void {
    if (outcome.kind === 'written') return;
    if (outcome.kind === 'held' || (outcome.kind === 'refused' && outcome.reason === 'would_hold'))
      refuse('This change needs the owner’s yes, so nothing was changed');
    refuse(
      outcome.kind === 'conflict'
        ? 'This account changed at the same moment. Look at it again, then press once more'
        : 'The account’s settings could not be written; nothing was changed',
    );
  }
}
