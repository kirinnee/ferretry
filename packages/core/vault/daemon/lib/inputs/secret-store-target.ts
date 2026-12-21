import {
  type InputTarget,
  type InputTargetFacts,
  type SecretName,
  type SecretTarget,
  scopedKey,
} from '../../../contract/index.ts';
import type { SecretLimitsAdmin, SecretLimitsSource } from '../secrets/limits.ts';
import { placeSecret } from './secret-place.ts';
import type { InputFieldValue, InputTargetPort, ObserveResult, TypeOptions, TypeResult } from './ports.ts';

/** The secret store as a paste needs it: which names it holds, and storing one if it is still as seen. Never a value back. */
export interface SecretStoreDirectory {
  /** Every secret at every scope, each naming its scope (`SecretDirectory.listAll`). */
  listAll(): Promise<readonly { readonly name: string; readonly scope?: string; readonly scopeId?: string }[]>;
  /** Checked and written in the store's own turn, against every other writer; see `SecretDirectory.putIf`. */
  putIf(
    /** The SCOPED key (`scopedKey`): the plain name for the machine, `project:<id>:NAME`, `ferret:<id>:NAME`. */
    key: SecretName,
    value: string,
    exists: boolean,
    /** Asked in that same turn, right before the write; a sentence refuses it (`refused`, nothing written). */
    proceed?: () => Promise<string | undefined>,
  ): Promise<'stored' | 'changed' | 'full' | 'unreadable' | 'refused'>;
}

/**
 * THE SECRET STORE AS AN INPUT TARGET (docs/secure-copy.md): the destination of a secure copy pasted "as the
 * secret NAME" at a scope (docs/secure-copy.md › Where a copy can go). What the daemon observes is where the Vault
 * resolved the paste (the ferret's project, the ferret itself, or the machine) and whether that SCOPED key already holds
 * a value, so the owner's card says whether the paste adds a secret or replaces one. The one write puts the value in the
 * vault, and only if that is still true: a name that gained or lost a value since the card was drawn types nothing
 * (`target_changed`), so a paste the owner allowed as "new" can never overwrite a secret created meanwhile. The check and
 * the write are one turn of the store's own, shared with every other writer (the routes, an import, an MCP sign-in
 * refresh), so nothing lands between them and two pastes into one new name cannot both find it empty. A secure paste's
 * own last check (is its copy still the live capture the card was raised for?) is asked in that same turn, right before
 * the write, so a copy that ended while the write waited behind another writer is never stored (`guard_refused`).
 *
 * The project is asked of Ferrets through `projectOf` (never the ferret's words); a place that moved between the card
 * and the write (the answer changed) types nothing.
 */
export class SecretStoreTarget implements InputTargetPort {
  constructor(
    private readonly directory: SecretStoreDirectory,
    /** The project a ferret was started in; absent or throwing is none (`callerOf`'s rule). */
    private readonly projectOf: (ferret: string) => Promise<string | undefined> = async () => undefined,
    /** Where a secret's host limit is read and written (`config/vault-limits`); absent: no limit is written. */
    private readonly limits?: SecretLimitsSource & SecretLimitsAdmin,
  ) {}

  async observe(sessionId: string, target: InputTarget): Promise<ObserveResult> {
    if (target.kind !== 'secret') return { ok: false, reason: 'unsupported' };
    const placed = await this.place(sessionId, target);
    if (!placed.ok) return { ok: false, reason: 'unsupported', sentence: placed.sentence };
    const exists = await this.holds(placed.target, target.key);
    return exists === undefined
      ? { ok: false, reason: 'unsupported' }
      : { ok: true, facts: { kind: 'secret', name: target.key, exists, ...scopeFacts(placed.target) } };
  }

  async type(
    sessionId: string,
    target: InputTarget,
    values: readonly InputFieldValue[],
    _submit: boolean,
    expected: InputTargetFacts,
    options?: TypeOptions,
  ): Promise<TypeResult> {
    const [only, ...rest] = values;
    if (target.kind !== 'secret' || expected.kind !== 'secret' || only === undefined || rest.length > 0)
      return 'target_changed';
    const placed = await this.place(sessionId, target);
    // The place the owner was shown is the place it is written: anything else types nothing.
    if (!placed.ok || !sameScope(scopeFacts(placed.target), expected)) return 'target_changed';
    let outcome: Awaited<ReturnType<SecretStoreDirectory['putIf']>>;
    const narrowed: { key?: string; before?: readonly string[] } = {};
    const key = scopedKey(placed.target, target.key);
    try {
      outcome = await this.directory.putIf(key, only.text, expected.exists, async () => {
        const taken = await options?.refuse?.();
        if (taken !== undefined) return taken;
        const sentence = await this.limit(key, options?.limitToHost, narrowed);
        if (sentence !== undefined) {
          options?.notSaved?.(sentence);
          return sentence;
        }
        // The config write above was awaited: the copy may have been discarded or have expired meanwhile, so it is asked again
        // right before the value commits.
        return await options?.refuse?.();
      });
    } catch {
      // It failed while writing: the value may or may not be there.
      return 'uncertain';
    }
    // The limit and the value go together: a replacement that was refused (or did not land) hands the existing secret back the
    // hosts it had, so a copy that ended mid-write never leaves it narrowed.
    if (outcome !== 'stored') await this.restore(narrowed, options);
    // A full or unreadable store refused before writing anything: nothing is there, so nothing is uncertain.
    if (outcome === 'refused') return 'guard_refused';
    return outcome === 'stored' ? 'typed' : outcome === 'changed' ? 'target_changed' : 'target_gone';
  }

  /**
   * A page copy's value is saved with its source host as its EXACT effective host list, written in the store's own turn
   * right before the value, so the secret never exists without it. An unrestricted name (new or replaced) is narrowed to
   * the host, keeping its program limits; a list that already holds the host is narrowed to it (narrowing is free); a list
   * that does not hold it cannot be narrowed to it and refuses the save, as does a limits service that is absent,
   * unreadable or throws. A sentence refuses the save; nothing is written.
   */
  private async limit(
    key: string,
    host: string | undefined,
    narrowed: { key?: string; before?: readonly string[] },
  ): Promise<string | undefined> {
    if (host === undefined) return undefined;
    if (this.limits === undefined) return LIMIT_UNAVAILABLE;
    const want = host.toLowerCase();
    try {
      const known = this.limits.of(key);
      if (known.kind === 'unreadable') return LIMIT_UNREADABLE;
      const hosts = known.limits.hosts;
      if (hosts.length === 1 && hosts[0]?.toLowerCase() === want) return undefined;
      if (hosts.length > 0 && !hosts.some(listed => listed.toLowerCase() === want)) return LIMIT_CANNOT_NARROW;
      const set = await this.limits.set(key, { hosts: [want] });
      if (set.kind === 'set' && set.result.held.length === 0) {
        narrowed.key = key;
        narrowed.before = [...hosts];
      }
      return set.kind === 'set' &&
        set.result.held.length === 0 &&
        set.result.hosts.length === 1 &&
        set.result.hosts[0]?.toLowerCase() === want
        ? undefined
        : LIMIT_NOT_SET;
    } catch {
      return LIMIT_NOT_SET;
    }
  }

  /** Puts back the hosts a refused save had narrowed. A widening is the owner's to confirm, so a held one is said, never hidden. */
  private async restore(
    narrowed: { key?: string; before?: readonly string[] },
    options: TypeOptions | undefined,
  ): Promise<void> {
    if (this.limits === undefined || narrowed.key === undefined || narrowed.before === undefined) return;
    try {
      const back = await this.limits.set(narrowed.key, { hosts: [...narrowed.before] });
      if (back.kind !== 'set' || back.result.held.length > 0) options?.notSaved?.(LIMIT_NOT_RESTORED);
    } catch {
      options?.notSaved?.(LIMIT_NOT_RESTORED);
    }
  }

  private async place(sessionId: string, target: Extract<InputTarget, { readonly kind: 'secret' }>) {
    const project = await this.projectOf(sessionId).catch(() => undefined);
    return placeSecret(sessionId, target.scope, project);
  }

  /** Whether the scoped key holds a value; nothing when the store cannot say (it is never read as "it does not"). */
  private async holds(place: SecretTarget, name: string): Promise<boolean | undefined> {
    try {
      return (await this.directory.listAll()).some(
        summary =>
          summary.name === name &&
          (summary.scope ?? 'machine') === place.scope &&
          (place.scope === 'machine' || summary.scopeId === place.id),
      );
    } catch {
      return undefined;
    }
  }
}

const LIMIT_UNREADABLE =
  "this name's host limit cannot be read, so nothing was saved (fix config/vault-limits for it, then ask again)";
const LIMIT_CANNOT_NARROW =
  "this name's host limit does not allow the page this copy came from, so nothing was saved (change its limit in Settings, or pick another name)";
const LIMIT_UNAVAILABLE = 'the host limit cannot be set right now, so nothing was saved';
const LIMIT_NOT_RESTORED =
  "nothing was saved, but this name's host limit was narrowed and could not be put back (check it in Settings)";
const LIMIT_NOT_SET = "the new secret's host limit could not be set, so nothing was saved";

/** The scope a card's facts carry: nothing for the machine, so a machine secret's facts are exactly what they were. */
const scopeFacts = (place: SecretTarget): { readonly scope?: 'project' | 'ferret'; readonly scopeId?: string } =>
  place.scope === 'machine' ? {} : { scope: place.scope, scopeId: place.id };

const sameScope = (
  now: { readonly scope?: string; readonly scopeId?: string },
  shown: { readonly scope?: string; readonly scopeId?: string },
): boolean => now.scope === shown.scope && now.scopeId === shown.scopeId;
