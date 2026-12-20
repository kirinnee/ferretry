import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import type { McpItem, McpCatalogStateFile } from '../../../contract/index.ts';
import type { LiveCatalog, McpCatalog } from '../../lib/catalog/service.ts';
import type { McpScreenBinding } from '../../../contract/screens.ts';
import { machineScreenBinding, repoScreenBinding } from './identity.ts';

/** Bind original definitions to FINAL harness-visible names, after wrappers/neutral launch rewriting and omission. */
export function screenBindingsOf(
  parts: readonly LaunchPart[],
  items: ReadonlyMap<string, McpItem>,
  repo: LiveCatalog['repo'],
): Readonly<Record<string, McpScreenBinding>> {
  const bindings: Record<string, McpScreenBinding> = {};
  for (const part of parts) {
    if (part.kind !== 'mcp') continue;
    if (
      typeof part.config === 'object' &&
      part.config !== null &&
      !Array.isArray(part.config) &&
      part.config.enabled === false
    )
      continue;
    const source = repo.find(entry => entry.name === part.name);
    const item = items.get(part.name);
    if (source !== undefined)
      bindings[part.name] =
        source.screenIdentity ??
        repoScreenBinding(source.server.repo.root, source.server.declaration.name, source.server.digest);
    else if (item !== undefined) bindings[part.name] = machineScreenBinding(part.name, item);
  }
  return bindings;
}

/** Durable launch identities share catalog.json and its write queue. A failed save never stops a ferret starting. */
export class ScreenLaunchBindings {
  readonly #refused = new Set<string>();
  readonly #pending = new Set<string>();
  constructor(
    private readonly deps: {
      readonly state: { read(): Promise<McpCatalogStateFile>; update: McpCatalog['update'] };
      readonly warn: (ferret: string) => void;
      readonly changed?: (ferretId: string) => void;
    },
  ) {}

  async record(ferret: string, bindings: Readonly<Record<string, McpScreenBinding>>): Promise<void> {
    this.#refused.add(ferret);
    try {
      await this.deps.state.update(file => ({
        file: { ...file, screenBindings: { ...file.screenBindings, [ferret]: { ...bindings } } },
        result: undefined,
      }));
      this.#refused.delete(ferret);
      this.#pending.delete(ferret);
      this.deps.changed?.(ferret);
    } catch {
      this.deps.warn(ferret);
      await this.forget(ferret, true);
    }
  }

  async identity(ferret: string, server: string): Promise<McpScreenBinding | undefined> {
    if (this.#refused.has(ferret)) return undefined;
    return (await this.deps.state.read()).screenBindings[ferret]?.[server];
  }

  async forget(ferret: string, keepRefused = false): Promise<void> {
    this.#refused.add(ferret);
    this.#pending.add(ferret);
    try {
      await this.deps.state.update(file => {
        const bindings = { ...file.screenBindings };
        delete bindings[ferret];
        return { file: { ...file, screenBindings: bindings }, result: undefined };
      });
      this.#pending.delete(ferret);
      this.deps.changed?.(ferret);
      if (!keepRefused) this.#refused.delete(ferret);
    } catch {
      this.deps.warn(ferret);
    }
  }

  /** Retry failed invalidations before the next screen approval/switch writes the shared catalog. */
  async retry(): Promise<void> {
    for (const ferret of [...this.#pending]) await this.forget(ferret, true);
  }

  async prune(live: ReadonlySet<string>): Promise<void> {
    try {
      await this.deps.state.update(file => {
        const removed = Object.keys(file.screenBindings).filter(id => !live.has(id));
        if (removed.length === 0) return { result: undefined };
        const bindings = { ...file.screenBindings };
        for (const id of removed) {
          this.#refused.add(id);
          this.#pending.add(id);
          delete bindings[id];
        }
        return { file: { ...file, screenBindings: bindings }, result: undefined };
      });
      for (const id of [...this.#refused])
        if (!live.has(id)) {
          this.#refused.delete(id);
          this.#pending.delete(id);
        }
    } catch {
      this.deps.warn('boot');
    }
  }
}
