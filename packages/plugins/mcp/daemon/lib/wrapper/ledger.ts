import { EMPTY_MCP_WRAPPER_GRANTS, type McpWrapperGrantsFile } from '../../../contract/index.ts';

/** Where the grant file is kept. `damaged`: it exists and cannot be read. */
export interface GrantStore {
  read(): Promise<McpWrapperGrantsFile | 'damaged'>;
  write(file: McpWrapperGrantsFile): Promise<void>;
}

export interface GrantLedgerDeps {
  readonly store: GrantStore;
  /** What the directory holds now. */
  readonly snapshot: () => McpWrapperGrantsFile;
  /** A line for the daemon's log. Carries no digest and no address. */
  readonly say: (line: string) => void;
}

const DAMAGED =
  'the saved wrapper grants could not be read, so none was restored; ferrets that held one need a restart';
const NOT_SAVED = 'the wrapper grants could not be saved; a daemon restart would not restore them';

/**
 * THE SAVED GRANTS: the file the directory's grants and ports are kept in, so a restart does not strand a running ferret. It is
 * written after a change, one write at a time and no more than needed (changes that arrive while one is writing are one more
 * write). A damaged file reads as no grants at all (fail closed: nothing is granted that nobody can vouch for) and is said once.
 * A write that fails is said once and tried again at the next change; it never reaches a launch.
 */
export class GrantLedger {
  private writing: Promise<void> | undefined;
  private dirty = false;
  private stopped = false;
  private saidDamaged = false;
  private saidUnsaved = false;

  constructor(private readonly deps: GrantLedgerDeps) {}

  /** What was saved, or none when there is no file or it is damaged. */
  async load(): Promise<McpWrapperGrantsFile> {
    const read = await this.deps.store.read().catch((): 'damaged' => 'damaged');
    if (read !== 'damaged') return read;
    if (!this.saidDamaged) {
      this.saidDamaged = true;
      this.deps.say(DAMAGED);
    }
    return EMPTY_MCP_WRAPPER_GRANTS;
  }

  /** The directory changed: save it soon. */
  changed(): void {
    if (this.stopped) return;
    this.dirty = true;
    this.writing ??= this.drain();
  }

  /** Resolves when everything that changed so far is written. */
  async settled(): Promise<void> {
    while (this.writing !== undefined) await this.writing;
  }

  /** The daemon is stopping: what is saved stays as it is (the wrappers are ending, the grants are not). */
  stop(): void {
    this.stopped = true;
  }

  private async drain(): Promise<void> {
    await Promise.resolve();
    try {
      while (this.dirty && !this.stopped) {
        this.dirty = false;
        try {
          await this.deps.store.write(this.deps.snapshot());
        } catch {
          if (!this.saidUnsaved) {
            this.saidUnsaved = true;
            this.deps.say(NOT_SAVED);
          }
        }
      }
    } finally {
      this.writing = undefined;
    }
  }
}
