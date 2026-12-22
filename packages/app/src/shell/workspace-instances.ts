import type { PanelInstanceGlyph, PanelInstanceState, PanelInstanceStatus } from '@ferretry/kernel/manifest';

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
  close(): unknown;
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
  close(key: string): Promise<void> {
    const running = this.#closing.get(key);
    if (running !== undefined) return running;
    const run = (async (): Promise<void> => {
      if ((await this.#actions.get(key)?.close()) === false) return;
      this.remove(key);
    })().finally(() => {
      this.#closing.delete(key);
    });
    this.#closing.set(key, run);
    return run;
  }
}
