import type { SavedCopyDatabase } from '../../../../app/lib/saved-copy-db.ts';

export class MemorySavedCopyDatabase implements SavedCopyDatabase {
  value: unknown;
  readonly bodies = new Map<string, unknown>();
  fail = false;
  beforeCommit?: () => void;
  async index(): Promise<unknown> {
    if (this.fail) throw new Error('storage refused');
    return structuredClone(this.value);
  }
  async body(key: string): Promise<unknown> {
    return structuredClone(this.bodies.get(key));
  }
  async commit(
    expected: number,
    index: unknown,
    bodies: ReadonlyMap<string, unknown>,
    remove: readonly string[],
  ): Promise<boolean> {
    this.beforeCommit?.();
    this.beforeCommit = undefined;
    if (this.fail) throw new Error('storage refused');
    const current = this.value as { version?: number } | undefined;
    const version = current === undefined ? 0 : typeof current?.version === 'number' ? current.version : -1;
    if (expected !== version) return false;
    this.value = structuredClone(index);
    for (const key of remove) this.bodies.delete(key);
    for (const [key, value] of bodies) this.bodies.set(key, structuredClone(value));
    return true;
  }
  async sweep(): Promise<void> {
    const index = this.value as { copies: { items: { key: string }[] }[] };
    const live = new Set(index.copies.flatMap(copy => copy.items.map(item => item.key)));
    for (const key of this.bodies.keys()) if (!live.has(key)) this.bodies.delete(key);
  }
}
