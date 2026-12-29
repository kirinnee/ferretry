import type { z } from 'zod';
import type { CoreId, ItemKind } from './ids.ts';
import type { CapabilityAxis } from './policy.ts';

// ─── Ports ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A port token: a typed interface a subsystem offers, named in its contract (§7.4). A manifest lists tokens in
 * `needs`, `uses` and `provides`; `build` receives the implementations typed by them.
 */
export interface PortToken<Api> {
  readonly kind: 'port';
  readonly name: string;
  /** Kernel-bound ports are provided only by the named core piece and bound by the kernel after build. */
  readonly boundBy?: CoreId;
  /**
   * The only plugins that may hold this port (through `needs` or `uses`): anyone else is not started. Read from the
   * PROVIDER's token, so a look-alike token of the same name grants nothing. Absent: any plugin may ask.
   */
  readonly takers?: readonly string[];
  /** Phantom: carries the API type. Never read at run time. */
  readonly __api?: (api: Api) => Api;
}

export type ApiOf<T> = T extends PortToken<infer Api> ? Api : never;

export function definePort<Api>(name: string, options?: { readonly takers: readonly string[] }): PortToken<Api> {
  return Object.freeze({
    kind: 'port',
    name,
    ...(options === undefined ? {} : { takers: Object.freeze([...options.takers]) }),
  });
}

/** A kernel-bound port (§7.4): `Admission` (gate), `InputHolds`, `OutputGuard`, `Redaction` (vault), `WorkFolders` (ferrets). */
export function defineBoundPort<Api>(name: string, boundBy: CoreId): PortToken<Api> {
  return Object.freeze({ kind: 'port', name, boundBy });
}

// ─── Events ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A wake-up a subsystem publishes after its write landed (§7.4 rule 3): in-process, at most once, possibly lost in a
 * crash. No correctness depends on one; the truth is the owner's state, read through its port.
 */
export interface EventDef<Name extends string = string, Payload = unknown> {
  readonly kind: 'event';
  readonly name: Name;
  readonly schema: z.ZodType<Payload>;
}

export type PayloadOf<E> = E extends EventDef<string, infer P> ? P : never;

export function defineEvent<const Name extends string, Payload>(
  name: Name,
  schema: z.ZodType<Payload>,
): EventDef<Name, Payload> {
  return Object.freeze({ kind: 'event', name, schema });
}

// ─── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The five hook modes (§3.5). */
export type HookMode = 'observe' | 'decide' | 'transform' | 'provide' | 'contribute';

/**
 * A decide taker's answer. The first `no` wins, with its reason; a throw or timeout is a `no`. A `no` may carry a
 * `code` the OFFERER defined for its refusals (ADDITIVE): the kernel passes a string through untouched and never
 * interprets it; the offerer parses it against its own closed list, so a taker can never mint a code the offerer did not
 * declare. A failed, timed-out or throwing taker never carries one.
 */
export type HookDecision =
  | { readonly allow: true }
  | { readonly allow: false; readonly reason: string; readonly code?: string };

export const ALLOW: HookDecision = Object.freeze({ allow: true });

/**
 * How one live taker of a decide hook answered, in the order it was asked (ADDITIVE). `allowed` is its own
 * `allow === true`; `refused` is its own `{ allow: false }`; `unanswered` is everything the kernel turned into a no for it
 * (it failed, stopped running, timed out, threw, or answered something that is not a decision). A skeleton taker, or one
 * the walk never reached because an earlier taker said no, is not listed.
 */
export interface DecideTakerAnswer {
  readonly plugin: string;
  readonly outcome: 'allowed' | 'refused' | 'unanswered';
}

/** A decide hook's decision (exactly what `decide` answers), and who answered what on the way to it. */
export interface DecideAnswer {
  readonly decision: HookDecision;
  readonly answers: readonly DecideTakerAnswer[];
}

interface HookBase<Name extends string, Mode extends HookMode> {
  readonly kind: 'hook';
  readonly name: Name;
  readonly mode: Mode;
}

/** Takers hear that something happened, unordered, after the offerer's write. A failing taker is logged. */
export interface ObserveHook<Name extends string = string, Payload = unknown> extends HookBase<Name, 'observe'> {
  readonly payload?: z.ZodType<Payload>;
}

/**
 * Takers say yes or no to something about to happen; priority high first, then start order, then id. Synchronous or
 * bounded by `timeoutMs` (default 200). `securityPath`: only core offers or takes it (§3.5).
 */
export interface DecideHook<Name extends string = string, Input = unknown> extends HookBase<Name, 'decide'> {
  readonly input?: z.ZodType<Input>;
  readonly timeoutMs: number;
  readonly securityPath: boolean;
}

/** Takers change a value on its way; each sees the previous output; a failing taker refuses the whole operation. */
export interface TransformHook<Name extends string = string, Value = unknown> extends HookBase<Name, 'transform'> {
  readonly value?: z.ZodType<Value>;
  readonly timeoutMs: number;
}

/**
 * One taker per key is THE implementation for it; two takers of one key refuse the build. A security-path provide
 * hook names its allowed takers (`takers`); the build refuses any other (§3.5).
 */
export interface ProvideHook<Name extends string = string, Key extends string = string, Value = unknown>
  extends HookBase<Name, 'provide'> {
  readonly key: z.ZodType<Key>;
  readonly value?: z.ZodType<Value>;
  readonly takers?: readonly string[];
}

/** Takers add items to a list, ordered by the item's `order`, then id; duplicate ids refuse the build. */
export interface ContributeHook<Name extends string = string, Item = unknown> extends HookBase<Name, 'contribute'> {
  readonly item?: z.ZodType<Item>;
}

export type HookDef =
  | ObserveHook<string, any>
  | DecideHook<string, any>
  | TransformHook<string, any>
  | ProvideHook<string, string, any>
  | ContributeHook<string, any>;

/** A contributed item: an id unique within the hook, and an order. */
export interface Contribution<Item> {
  readonly id: string;
  readonly order?: number;
  readonly item: Item;
}

/** What a daemon half supplies for one taken hook, by mode. */
export type HookHandlerOf<H> =
  H extends ObserveHook<string, infer P>
    ? (payload: P) => void | Promise<void>
    : H extends DecideHook<string, infer I>
      ? (input: I) => HookDecision | Promise<HookDecision>
      : H extends TransformHook<string, infer V>
        ? (value: V) => V | Promise<V>
        : H extends ProvideHook<string, string, infer V>
          ? V
          : H extends ContributeHook<string, infer I>
            ? () => readonly Contribution<I>[]
            : never;

/** Uses `z.custom<T>()` for a value with functions (an interface), a real schema for data. */
export function defineHook<const Name extends string, Payload = unknown>(
  name: Name,
  spec: { readonly mode: 'observe'; readonly payload?: z.ZodType<Payload> },
): ObserveHook<Name, Payload>;
export function defineHook<const Name extends string, Input = unknown>(
  name: Name,
  spec: {
    readonly mode: 'decide';
    readonly input?: z.ZodType<Input>;
    readonly timeoutMs?: number;
    readonly securityPath?: boolean;
  },
): DecideHook<Name, Input>;
export function defineHook<const Name extends string, Value = unknown>(
  name: Name,
  spec: { readonly mode: 'transform'; readonly value?: z.ZodType<Value>; readonly timeoutMs?: number },
): TransformHook<Name, Value>;
export function defineHook<const Name extends string, Key extends string, Value = unknown>(
  name: Name,
  spec: {
    readonly mode: 'provide';
    readonly key: z.ZodType<Key>;
    readonly value?: z.ZodType<Value>;
    readonly takers?: readonly string[];
  },
): ProvideHook<Name, Key, Value>;
export function defineHook<const Name extends string, Item = unknown>(
  name: Name,
  spec: { readonly mode: 'contribute'; readonly item?: z.ZodType<Item> },
): ContributeHook<Name, Item>;
export function defineHook(name: string, spec: { readonly mode: HookMode } & Record<string, unknown>): HookDef {
  const base = { kind: 'hook' as const, name, ...spec };
  if (spec.mode === 'decide')
    return Object.freeze({
      ...base,
      timeoutMs: spec.timeoutMs ?? 200,
      securityPath: spec.securityPath ?? false,
    }) as HookDef;
  if (spec.mode === 'transform') return Object.freeze({ ...base, timeoutMs: spec.timeoutMs ?? 200 }) as HookDef;
  return Object.freeze(base) as HookDef;
}

// ─── State ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** How a declared file is stored. A `sqlite-cache` is dropped and rebuilt on mismatch (a cache rule). */
export type StateStore = 'json' | 'jsonl' | 'sqlite' | 'sqlite-cache' | 'secret' | 'opaque';

/**
 * What a file does when it is damaged (§9.3): the whole subsystem fails closed (`subsystem`), or a narrower, reviewed
 * reading that still refuses whatever the file grants (`sign-in-rules.json` reads as zero rules).
 */
export type DamagedPolicy = 'subsystem' | { readonly narrower: string };

/**
 * One declared file under `state/<id>/` (§9.2, §9.3). Every JSON document has `"format": <n>` first, starting at 1;
 * a reader accepts exactly one format (the `one-format` check). `path` may hold one `*` segment for a collection
 * (`cards/*.json`).
 */
export interface StateFileDef<Name extends string = string, Shape = unknown> {
  readonly kind: 'state';
  readonly name: Name;
  readonly path: string;
  readonly store: StateStore;
  readonly format: number;
  readonly schema?: z.ZodType<Shape>;
  readonly onDamaged: DamagedPolicy;
  /** Missing is damaged rather than empty. */
  readonly required?: true;
  /** File mode; secrets are `0o600`. */
  readonly mode?: number;
  /**
   * `json` only (CORE-1b): the most bytes one document may hold; a write over it is refused with a sentence. Absent, the
   * host's default (4 MiB) applies once CORE-1b enforces it. A read+parse over 20 ms is logged as a slice.
   */
  readonly maxBytes?: number;
  /**
   * `jsonl` only: `StatePort.pathOf` answers this file's path, so that reader can follow it from outside the port. It is
   * safe for a file that reader only READS, that is only appended to (a line counts at its newline) and whose every record is
   * masked before it is written; no other file's path leaves the port this way.
   */
  readonly outsideReader?: 'tail';
  /**
   * How a file written in the PREVIOUS format (`format - 1`) becomes this one (CORE-76), or why it never does. One step
   * per file, forward only: the next `format` bump REPLACES it, and a file two formats behind is damaged `too_old`,
   * never wiped. Absent on a def whose `format` is 1, and on a store that cannot have one.
   */
  readonly upgrade?: StateUpgrade;
}

/**
 * The step of a `json` or `jsonl` file: PURE (no IO, no clock), run once per document (per line for `jsonl`) on the old
 * body with `format` already taken off, and answering the new body (the host stamps `format`, then checks the schema).
 * `old` is `unknown`: no schema of the old shape is kept in the product, so the step checks what it reads and throws.
 */
export interface DocumentStep {
  readonly from: number;
  readonly run: (old: unknown) => unknown;
}

/**
 * The step of a worker-db `sqlite` file: `add` is `ALTER TABLE … ADD COLUMN` statements only, run in one transaction on
 * open; `backfill` is one `UPDATE … WHERE rowid > ? … LIMIT ?` run in batches of `batch` rows, each committing with its
 * cursor. Nothing else: no DROP, no RENAME, no other ALTER.
 */
export interface SqliteStep {
  readonly from: number;
  readonly add: readonly string[];
  readonly backfill?: { readonly sql: string; readonly batch: number };
}

export type StateStep = DocumentStep | SqliteStep;

/** A file whose data is NOT upgraded when its format changes (holds evidence): the reason is the review's to read. */
export interface NoStateStep {
  readonly none: string;
}

export type StateUpgrade = StateStep | NoStateStep;

/** The step a def carries, or `undefined` (no `upgrade`, or `none`). */
export const stepOf = (def: Pick<StateFileDef, 'upgrade'>): StateStep | undefined =>
  def.upgrade !== undefined && !('none' in def.upgrade) ? def.upgrade : undefined;

const ADD_COLUMN = /^\s*alter\s+table\s+\S+\s+add\s+column\s/iu;
const STEP_STARTS_WITH_COLUMN =
  'a sqlite step starts with at least one ALTER TABLE … ADD COLUMN; a new table alone is an append, not a format';
const CREATE = /^\s*create\s+(?:unique\s+)?(?:table|index|view|trigger)\s/iu;

function checkUpgrade(spec: {
  readonly name: string;
  readonly store: StateStore;
  readonly format: number;
  readonly upgrade: StateUpgrade;
}): void {
  const { name, store, format, upgrade } = spec;
  if ('none' in upgrade) {
    if (typeof upgrade.none !== 'string' || upgrade.none.trim() === '')
      throw new TypeError(`state ${name}: upgrade 'none' names its reason`);
    if (store !== 'json' && store !== 'jsonl' && store !== 'sqlite')
      throw new TypeError(`state ${name}: a ${store} file has no format to upgrade, so it takes no upgrade`);
    return;
  }
  if (store === 'sqlite-cache' || store === 'secret' || store === 'opaque')
    throw new TypeError(`state ${name}: a ${store} file cannot have an upgrade step`);
  if (upgrade.from !== format - 1)
    throw new TypeError(`state ${name}: an upgrade step is from format ${format - 1} only (it says ${upgrade.from})`);
  if (format < 2) throw new TypeError(`state ${name}: format 1 has nothing to upgrade from`);
  if (store === 'sqlite') {
    if (!('add' in upgrade) || !Array.isArray(upgrade.add) || upgrade.add.length === 0)
      throw new TypeError(`state ${name}: a sqlite upgrade is { from, add: [ALTER TABLE … ADD COLUMN …], backfill? }`);
    if (typeof upgrade.add[0] !== 'string' || !ADD_COLUMN.test(upgrade.add[0]))
      throw new TypeError(`state ${name}: ${STEP_STARTS_WITH_COLUMN}`);
    let created = false; // CREATEs may follow the ADD COLUMNs: tables appended while the step is live (docs/upgrade-step.md)
    const refused = upgrade.add.find(statement => {
      if (typeof statement !== 'string') return true;
      if (CREATE.test(statement)) created = true;
      else if (created || !ADD_COLUMN.test(statement)) return true;
      return false;
    });
    if (refused !== undefined)
      throw new TypeError(
        `state ${name}: a sqlite upgrade may only ALTER TABLE … ADD COLUMN, then CREATE TABLE/INDEX/VIEW/TRIGGER: ${String(refused)}`,
      );
    const { backfill } = upgrade;
    if (
      backfill !== undefined &&
      (!Number.isInteger(backfill.batch) || backfill.batch < 1 || backfill.sql.trim() === '')
    )
      throw new TypeError(`state ${name}: a sqlite backfill is { sql, batch } with a whole batch size of at least 1`);
    return;
  }
  if (!('run' in upgrade) || typeof upgrade.run !== 'function')
    throw new TypeError(`state ${name}: a ${store} upgrade is { from, run }`);
}

export function defineState<const Name extends string, Shape = unknown>(spec: {
  readonly name: Name;
  readonly path: string;
  readonly store: StateStore;
  readonly format: number;
  readonly schema?: z.ZodType<Shape>;
  readonly onDamaged?: DamagedPolicy;
  readonly required?: true;
  readonly mode?: number;
  readonly maxBytes?: number;
  readonly outsideReader?: 'tail';
  readonly upgrade?: StateUpgrade;
}): StateFileDef<Name, Shape> {
  if (!Number.isInteger(spec.format) || spec.format < 1) throw new TypeError(`state ${spec.name}: format starts at 1`);
  if (spec.upgrade !== undefined) checkUpgrade({ ...spec, upgrade: spec.upgrade });
  return Object.freeze({ kind: 'state', ...spec, onDamaged: spec.onDamaged ?? 'subsystem' });
}

// ─── Config ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Which edits loosen spend or authority (§7.2). An empty list = not loosening; a loosening edit is held for the owner.
 * Each entry is a plain sentence naming what widened.
 *
 * A DELETION is judged too (lead decision 9, K5): `after` is the schema's defaults, or `undefined` when it has none.
 * A judgement written against this type does not expect `undefined`, so the kernel holds a deletion whose judgement
 * throws ({@link judgeLoosening}) rather than letting it through unjudged; one that answers a deletion in words is a
 * {@link LoosensWithRemoval}.
 */
export type Loosens<Shape> = (before: Shape | undefined, after: Shape) => readonly string[];

/** A {@link Loosens} that judges a deletion itself: `after` is `undefined` when the file is gone with no defaults. */
export type LoosensWithRemoval<Shape> = (before: Shape | undefined, after: Shape | undefined) => readonly string[];

/**
 * Where the judged file stands. Something may be in effect that no file holds (Runtimes makes a runtime for a login that has
 * none), so "there was no file before" is not "there was nothing before": a def that has such things tells from the file's name
 * and from which other files there are. Names only, never a value, so no plugin reads another's settings through it.
 */
export interface LooseningPlace {
  /** The file's own name in its collection; absent for a single file. */
  readonly name?: string;
  /** The names of the files in a collection under `config/`, whichever plugin owns it: on the disk, or in effect. */
  names(collection: string): readonly string[];
  /** Whether a plugin says of itself that it is off without a line (`Manifest.startsOff`); absent, none is. */
  startsOff?(plugin: string): boolean;
  /** The name a person reads for a plugin (`Manifest.title`); absent, or for an id nobody knows, there is none. */
  titleOf?(plugin: string): string | undefined;
  /** The memory shares and defaults are counted from ({@link SettingFacts}), where the caller knows it; absent, a size is judged by what is written alone. */
  readonly memoryBytes?: number;
}

/**
 * The kernel's call of a def's `loosens`: a judgement that throws (a `loosens` written before `after` could be
 * `undefined`) is a loosening that waits for the owner, never an unjudged edit.
 */
export function judgeLoosening<Shape>(
  def: { loosens(before: Shape | undefined, after: Shape | undefined, place?: LooseningPlace): readonly string[] },
  before: Shape | undefined,
  after: Shape | undefined,
  place?: LooseningPlace,
): readonly string[] {
  try {
    return def.loosens(before, after, place);
  } catch {
    return [
      after === undefined
        ? 'Removing this file could not be judged, so it waits for the owner.'
        : 'This edit could not be judged, so it waits for the owner.',
    ];
  }
}

/**
 * The judgement a def's `heldForAgents` makes, where a throw is a hold: what an AGENT's write, or a text that arrived on
 * disk unacknowledged (a hand edit, a copied file), adds for the owner to read. Never asked of the owner's own write or of
 * a plugin's own write, and never of a removal (`after` is always there).
 */
export function judgeHeldForAgents<Shape>(
  def: { heldForAgents?(before: Shape | undefined, after: Shape | undefined): readonly HeldWords[] },
  before: Shape | undefined,
  after: Shape | undefined,
): readonly HeldWords[] {
  if (def.heldForAgents === undefined) return [];
  try {
    return def.heldForAgents(before, after);
  } catch {
    const words = 'This change could not be checked, so you cannot allow it here. Open the file and add it yourself.';
    return [{ words, plain: words }];
  }
}

/**
 * One hold a def says for agents, twice: `words` is what will start or be reached (the program and its arguments, an
 * address); `plain` is the program and nothing else, for when the kernel's masking will not clear `words` (a value in it
 * may be a credential). The kernel adds the file to `plain`; neither carries a secret's value.
 */
export interface HeldWords {
  readonly words: string;
  readonly plain: string;
}

/** A sentence a def says about a file: a plain string (its fix is the default of its kind) or one that brings its own fix. */
export type ConfigNote = string | { readonly message: string; readonly fix: string };

/**
 * The ONE warning a file gets for settings it may name but nothing acts on yet. Each is named in the words the
 * page and the held change use, its key behind it ("how many lesson miners one run may start (maxMinersPerRun)"), so a reader sees that both
 * mean the same setting:
 * one per file, however many settings, and nothing at all when `settings` is empty (one that stands at its default is not named).
 * `instead` says what does hold, when something does. A def's `notes` returns this after it has PROVED that they have no effect.
 */
export function notInEffectYet(settings: readonly string[], instead?: string): readonly ConfigNote[] {
  if (settings.length === 0) return [];
  return [
    {
      message: `Not in effect yet: ${settings.join('; ')}. ${settings.length === 1 ? 'This version does not use it; a later update may, with the value that stands here.' : 'This version does not use them; a later update may, with the values that stand here.'}${instead === undefined ? '' : ` ${instead}`}`,
      fix:
        settings.length === 1
          ? 'Do not rely on it today. Write only a value that may hold later, or take it out.'
          : 'Do not rely on them today. Write only values that may hold later, or take them out.',
    },
  ];
}

/** What this computer brings to the settings that depend on it. */
export interface SettingFacts {
  /** The memory all ferrets may be given a share of; absent when nobody measured it. */
  readonly memoryBytes?: number;
}

interface ConfigBase<Shape> {
  readonly kind: 'config';
  readonly schema: z.ZodType<Shape>;
  /** The grant axis a remote editor needs; Gate applies it to `fy config write` and the app's editor. */
  readonly axis: CapabilityAxis;
  /** Method syntax on purpose: bivariant, so a typed `defineConfig` result is a `ConfigDef` (lead decision 4). */
  loosens(before: Shape | undefined, after: Shape | undefined, place?: LooseningPlace): readonly string[];
  /**
   * What an AGENT's write of this file, or a text that arrived on disk and nobody acknowledged (a hand edit, a copied
   * file), is HELD for the owner for, in words; empty when it holds nothing. Asked ONLY for those: the owner's own write
   * (the app, `fy`, `PUT /v1/config/file`), a plugin's own write on the owner's behalf (an install, an import) and a
   * removal are never asked, so a def whose owner paths must stay as they are (no passkey, no prompt) says its hold here
   * and keeps `loosens: neverLoosens`. Method syntax on purpose, as `loosens`.
   */
  heldForAgents?(before: Shape | undefined, after: Shape | undefined): readonly HeldWords[];
  /**
   * What a file that checks says is "not active yet": a key it may still NAME (so no file is refused) that nothing acts on.
   * `fy config check` shows each sentence as a warning on that file. Given the file as written, before defaults; never throws.
   */
  notes?(written: unknown, name?: string): readonly ConfigNote[];
  /**
   * What a SAVE may not put into this file, beyond its schema: a key the file may still carry that nothing acts on, and so
   * must not be newly written or changed (an accepted setting that does nothing is worse than a refused one). Called by
   * the one place every writer shares (an agent, `fy config`, the app's editors, a plugin's own route) with the value in
   * effect before (`undefined` for a new file), the value that would be written and the file's name (a collection item's id).
   * A save that leaves the key as it was, or takes it out, must answer nothing. Never throws; each sentence refuses the save.
   */
  refuses?(before: Shape | undefined, after: Shape, name?: string): readonly ConfigNote[];
  /**
   * Plain names of its settings, by their dotted key ("fleet.memoryMax"; `*` stands for any one part of the key): what a person reads on a
   * request that asks to change one. A setting with no name here is shown by its key.
   */
  readonly names?: Readonly<Record<string, string>>;
  /**
   * What holds with this file as written, every setting stated, so a request can say what an unset one comes to. Without it the schema's own
   * defaults are said. A size or a share is given as the words a person reads ("28 GB").
   */
  inForce?(written: Shape | undefined, facts: SettingFacts): unknown;
  /** Person-only and passkey-checked (`plugins.yaml`, `gate.yaml`). */
  readonly personOnly?: true;
  /**
   * The files of this def are CREDENTIAL RECORDS: each one names the secrets a credential it describes is made from
   * (Logins' login records). Only the `${secret:NAME}` references in effect in a def marked so count as the owning plugin's
   * own secrets for a provider that acts for it (the Vault's spend rule); a reference in any other file counts for nothing.
   * It also means the file's TEXT is never shown by `config_read` when the file fails its check, whatever the reason
   * (it does not parse, an unknown key, a key outside `env`, a schema that throws): the located issues stay. This
   * covers every def marked so, Logins' `logins/<id>.yaml` and MCP's `mcp/<name>.yaml` alike, and costs a file whose
   * only fault is a typo key its text too.
   */
  readonly credentialRecords?: true;
  /**
   * A file of this def may carry `clonedFromKey` at its top level: the origin key of an item copied from another machine (16
   * random bytes in base32). It ends in "key" and reads as random but opens nothing, so the check of such a file, and only
   * that check, takes a value of exactly that form there for what it is. Every other rule about secrets, here and in every
   * scanner that hides text, stays as it is. The field and the form are the kernel's: a def only says that it has one.
   */
  readonly originKey?: true;
}

/** One path under `config/` (YAML). */
export interface ConfigFileDef<Shape = unknown> extends ConfigBase<Shape> {
  readonly shape: 'file';
  readonly file: string;
}

/** A folder of `<name>.yaml` files with one schema. */
export interface ConfigCollectionDef<Shape = unknown> extends ConfigBase<Shape> {
  readonly shape: 'collection';
  readonly collection: string;
  readonly name: RegExp;
  /**
   * The item kind whose items THIS collection holds (an item plugin's `itemKind: 'mcp'` on `config/mcp/`): the one
   * declaration that makes `{ items: 'mcp' }` count these files' `command` and `url` as reach, live. A collection
   * that does not say so is never a reach source, whatever it is called.
   */
  readonly itemKind?: ItemKind;
}

export type ConfigDef<Shape = unknown> = ConfigFileDef<Shape> | ConfigCollectionDef<Shape>;

export function defineConfig<Shape>(spec: {
  readonly file: string;
  readonly schema: z.ZodType<Shape>;
  readonly axis: CapabilityAxis;
  /**
   * Method syntax, `after: Shape` for an inline judgement; a named {@link Loosens} (whose `after` may be
   * `undefined`) fits too. On a deletion with no defaults the kernel passes `undefined`, and a judgement that
   * throws on it is held for the owner (`judgeLoosening`), so an older inline one fails closed.
   */
  loosens(before: Shape | undefined, after: Shape, place?: LooseningPlace): readonly string[];
  heldForAgents?(before: Shape | undefined, after: Shape | undefined): readonly HeldWords[];
  notes?(written: unknown, name?: string): readonly ConfigNote[];
  refuses?(before: Shape | undefined, after: Shape, name?: string): readonly ConfigNote[];
  readonly names?: Readonly<Record<string, string>>;
  inForce?(written: Shape | undefined, facts: SettingFacts): unknown;
  readonly personOnly?: true;
  readonly credentialRecords?: true;
}): ConfigFileDef<Shape>;
export function defineConfig<Shape>(spec: {
  readonly collection: string;
  readonly name: RegExp;
  readonly itemKind?: ItemKind;
  readonly schema: z.ZodType<Shape>;
  readonly axis: CapabilityAxis;
  loosens(before: Shape | undefined, after: Shape, place?: LooseningPlace): readonly string[];
  heldForAgents?(before: Shape | undefined, after: Shape | undefined): readonly HeldWords[];
  notes?(written: unknown, name?: string): readonly ConfigNote[];
  refuses?(before: Shape | undefined, after: Shape, name?: string): readonly ConfigNote[];
  readonly names?: Readonly<Record<string, string>>;
  inForce?(written: Shape | undefined, facts: SettingFacts): unknown;
  readonly personOnly?: true;
  readonly credentialRecords?: true;
  readonly originKey?: true;
}): ConfigCollectionDef<Shape>;
export function defineConfig(spec: Record<string, unknown>): ConfigDef {
  return Object.freeze(
    'file' in spec ? { kind: 'config', shape: 'file', ...spec } : { kind: 'config', shape: 'collection', ...spec },
  ) as ConfigDef;
}

/** A `loosens` for a file nothing in which can widen authority or spend. */
export const neverLoosens = (): readonly string[] => [];
