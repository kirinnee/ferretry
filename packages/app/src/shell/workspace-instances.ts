import type {
  PanelInstanceCloseOptions,
  PanelInstanceGlyph,
  PanelInstanceState,
  PanelInstanceStatus,
} from '@ferretry/kernel/manifest';

/** One store belongs to one mounted ferret workspace, never to the module. */
export interface WorkspaceInstance {
  readonly key: string;
  readonly panel: string;
  readonly label: string;
  /** Who opened it, by name. */
  readonly opener?: string;
  /** Default `running`. */
  readonly state?: PanelInstanceState;
  /** A ferret or a job is using it. */
  readonly inUse?: boolean;
  /** What the panel says it is doing; absent reads `idle`. */
  readonly status?: PanelInstanceStatus;
  readonly glyph?: PanelInstanceGlyph;
  /** A `data:image/…` URL for the page's own icon. */
  readonly favicon?: string;
  /** Why the stand-in icon is drawn, for the tooltip. */
  readonly iconNote?: string;
}
export interface InstanceActions {
  select(): void;
  /** Rejecting, or resolving `false` (the person declined), keeps the tab open. The plugin's close owns the ask (T3/T5). */
  close(options?: PanelInstanceCloseOptions): unknown;
}
/** A tab a bulk close could not close, and the reason in words. */
export interface CloseFailure {
  readonly key: string;
  readonly message: string;
}
const sameTab = (a: WorkspaceInstance, b: WorkspaceInstance): boolean =>
  a.label === b.label &&
  a.panel === b.panel &&
  a.opener === b.opener &&
  (a.state ?? 'running') === (b.state ?? 'running') &&
  (a.inUse ?? false) === (b.inUse ?? false) &&
  a.status === b.status &&
  a.glyph === b.glyph &&
  a.favicon === b.favicon &&
  a.iconNote === b.iconNote;
export class WorkspaceInstances {
  /** Panel snapshots live with this ferret and are released with its workspace. */
  readonly remembered = new Map<string, unknown>();
  #tabs: readonly WorkspaceInstance[] = [];
  #actions = new Map<string, InstanceActions>();
  #listeners = new Set<() => void>();
  #active = '';
  #request = 0;
  #handled = new Map<string, number>();
  /** Closes in flight: a second press (grid and row, or a double tap) joins the first, so the plugin closes once. */
  #closing = new Map<string, Promise<void>>();
  #stood = new Set<string>();
  nextRequest(): number {
    return ++this.#request;
  }
  claimIntent(action: string, id: number): boolean {
    if ((this.#handled.get(action) ?? 0) >= id) return false;
    this.#handled.set(action, id);
    return true;
  }
  readonly list = (): readonly WorkspaceInstance[] => this.#tabs;
  readonly active = (): string => this.#active;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  #emit(): void {
    for (const listener of this.#listeners) listener();
  }
  open(tab: WorkspaceInstance, actions?: InstanceActions): void {
    if (actions !== undefined) this.#actions.set(tab.key, actions);
    const previous = this.#tabs.find(candidate => candidate.key === tab.key);
    if (previous !== undefined && sameTab(previous, tab)) return;
    this.#tabs =
      previous === undefined ? [...this.#tabs, tab] : this.#tabs.map(item => (item.key === tab.key ? tab : item));
    this.#emit();
  }
  /** A tab that is in the row from the start, first of all: put there once, so one the person closed stays closed for this visit. */
  stand(tab: WorkspaceInstance): void {
    if (this.#stood.has(tab.key)) return;
    this.#stood.add(tab.key);
    if (this.#tabs.some(candidate => candidate.key === tab.key)) return;
    this.#tabs = [tab, ...this.#tabs];
    this.#emit();
  }
  /** Its panel is not on this machine (any more): the tab goes, and stands again when the panel is back. */
  unstand(key: string): void {
    if (this.#stood.delete(key)) this.remove(key);
  }
  select(key: string): void {
    this.#active = key;
    this.#actions.get(key)?.select();
    this.#emit();
  }
  remove(key: string): void {
    if (!this.#tabs.some(tab => tab.key === key)) return;
    const index = this.#tabs.findIndex(tab => tab.key === key);
    this.#tabs = this.#tabs.filter(tab => tab.key !== key);
    this.#actions.delete(key);
    if (this.#active === key) this.select(this.#tabs[Math.min(index, this.#tabs.length - 1)]?.key ?? '');
    else this.#emit();
  }
  close(key: string, options?: PanelInstanceCloseOptions): Promise<void> {
    const running = this.#closing.get(key);
    if (running !== undefined) return running;
    const run = (async (): Promise<void> => {
      if ((await this.#actions.get(key)?.close(options)) === false) return;
      this.remove(key);
    })().finally(() => {
      this.#closing.delete(key);
    });
    this.#closing.set(key, run);
    return run;
  }
  /**
   * Closes `keys` one after another, so the person is asked at most what the plugins ask and the active tab does not flick through
   * every closing tab: the active one goes last, and its close alone picks the nearest remaining tab (else Chat). `asked` names
   * the tabs the host's one shared question already covered. A tab that cannot close stays, says why, and the rest still close.
   */
  async closeMany(keys: readonly string[], asked: ReadonlySet<string> = new Set()): Promise<readonly CloseFailure[]> {
    const wanted = new Set(keys);
    const order = this.#tabs.map(tab => tab.key).filter(key => wanted.has(key));
    const failures: CloseFailure[] = [];
    for (const key of [...order.filter(key => key !== this.#active), ...order.filter(key => key === this.#active)]) {
      try {
        await this.close(key, asked.has(key) ? { asked: true } : undefined);
        // The person already said yes to this one, so a tab still here can only be a refusal.
        if (asked.has(key) && this.#tabs.some(tab => tab.key === key))
          failures.push({ key, message: 'It was not closed. Its panel says why.' });
      } catch (error) {
        failures.push({ key, message: error instanceof Error ? error.message : 'Could not close the tab.' });
      }
    }
    return failures;
  }
}
