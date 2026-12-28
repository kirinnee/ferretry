import type { StatePort } from '@ferretry/kernel/contract';
import { TOOL_GRANTS_STATE } from '../../../contract/index.ts';
import {
  type Grant,
  live,
  MAX_GRANTS,
  take,
  standing,
  type ToolCall,
  withdraw,
  withoutProject,
} from '../../../contract/tool-acts/grants.ts';

/**
 * The yes that lasts, on disk. Every change is ONE read-modify-write on the file's own chain (`StatePort.update`), so two runs at once
 * cannot both take the last use of a count: the second sees the first's write. A damaged file is no yes at all (it is put away and
 * begun anew): the worst a damaged file can do is ask again.
 */
export class GrantStore {
  constructor(
    private readonly state: StatePort,
    private readonly nowMs: () => number,
  ) {}

  async list(): Promise<readonly Grant[]> {
    const read = await this.state.read(TOOL_GRANTS_STATE).catch(() => undefined);
    return read?.ok === true ? live(read.value?.grants ?? [], this.nowMs()) : [];
  }

  /**
   * Takes one use for a call, at the START of the command. `undefined` when nothing covers it, or when the use could not be written down
   * (then it is not given: what cannot be counted is not allowed).
   */
  async take(call: ToolCall): Promise<Grant | undefined> {
    let taken: Grant | undefined;
    const done = await this.change(current => {
      const used = take(current, call, this.nowMs());
      taken = used.taken;
      return used.grants;
    });
    return done ? taken : undefined;
  }

  /** Adds a yes that lasts; `false` when the list is full or it could not be written. */
  async add(grant: Grant): Promise<boolean> {
    let room = true;
    const done = await this.change(current => {
      if (live(current, this.nowMs()).length >= MAX_GRANTS) {
        room = false;
        return current;
      }
      return [...live(current, this.nowMs()), grant];
    });
    return done && room;
  }

  async withdraw(id: string): Promise<boolean> {
    return await this.change(current => withdraw(current, id));
  }

  /** An install taken off, or given another login, ends its yes: `stands` says which installs are still the ones a yes was given for. */
  async sweep(stands: (grant: Grant) => boolean): Promise<boolean> {
    return await this.change(current => {
      const kept = standing(current, stands);
      return kept.length === current.length ? current : kept;
    });
  }

  /** A project taken off ends its yes. */
  async endProject(project: string): Promise<boolean> {
    return await this.change(current => withoutProject(current, project));
  }

  private async change(fn: (current: readonly Grant[]) => readonly Grant[]): Promise<boolean> {
    const written = await this.state.update(TOOL_GRANTS_STATE, current => {
      const before = current ?? { grants: [] };
      const after = fn(before.grants);
      return after === before.grants ? before : { grants: [...after] };
    });
    if (written.ok) return true;
    // A damaged file: put away, and begun anew once.
    await this.state.remove(TOOL_GRANTS_STATE).catch(() => undefined);
    const again = await this.state.update(TOOL_GRANTS_STATE, current => ({ grants: [...fn(current?.grants ?? [])] }));
    return again.ok;
  }
}
