/**
 * Logins' own change path (today's reviewed `credential.*` account changes): stage one intent, show what it would do,
 * apply exactly what was shown.
 *
 * A change edits this plugin's own `config/logins/<id>.yaml` through the kernel's config write port, so the one
 * writer's rules hold as they did: only the changed keys are edited (comments survive), a raw secret is refused, the
 * last good version is kept, and an edit that LOOSENS spend (a removed budget) is held for the owner. Signing out runs
 * the harness's own logout against the one store. The review authorizes the act; the capability layer already decided
 * whether the caller may ask.
 */
import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import { secretReferenceNamesIn } from '@ferretry/std/secret-reference';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import { z } from 'zod';
import {
  keyRouteSentences,
  type LoginChange,
  LoginChangeError,
  type LoginChangeOutcome,
  type LoginChangeRefusalCode,
  type LoginChangeView,
  type LoginFile,
  LoginFileSchema,
  type LoginRuntimePreview,
  type LoginView,
} from '../../../contract/index.ts';
import type { LoginSignOutOutcome } from '../credentials/credentials-service.ts';
import type { ProviderPreset } from '../presets/schema.ts';
import {
  deriveLoginChange,
  inUseSentence,
  type LoginEdit,
  LoginChangeRefusal,
  OWNER_REMOVES_SENTENCE,
  USERS_UNKNOWN_SENTENCE,
} from './derive.ts';
import { FreshAdds } from './fresh-adds.ts';
import { type HeldChange, LoginChangeHoldRefusal, LoginChangeStore } from './store.ts';

/** The refusal class lives in the contract, so a plugin that stages through the port can tell it apart. */
export { LoginChangeError };

const HOLD_CODES: Readonly<Record<LoginChangeHoldRefusal['problem'], LoginChangeRefusalCode>> = {
  unknown: 'login_change_unknown',
  expired: 'login_change_expired',
  consumed: 'login_change_consumed',
  exhausted: 'login_change_refused',
};

type Payload<Write = LoginEdit['writes'][number]> =
  | {
      readonly kind: 'edit';
      readonly change: Exclude<LoginChange, { kind: 'login.signout' }>;
      readonly edit: Omit<LoginEdit, 'writes'> & { readonly writes: readonly Write[] };
    }
  | { readonly kind: 'sign-out'; readonly id: string };

type Held = HeldChange<{
  readonly change: LoginChange;
  readonly addsSecretReferences: boolean;
  readonly summary: string;
  readonly consequences: readonly string[];
  readonly orphanedSecrets: readonly string[];
  /** The config-relative login files an apply writes (never a removal's), for the preview's "Saves:". */
  readonly saves: readonly string[];
  /** The runtimes on the login, by name, when the change edits a login a runtime may use (best effort). */
  readonly runtimes: readonly LoginRuntimePreview[];
  /** Each held write carries the disk revision checked under the kernel writer's lock. */
  readonly run: Payload<LoginEdit['writes'][number] & { readonly ifMatch: string }>;
  /**
   * Runtimes the caller said it moves off the login first (a removal through Runtimes); not counted as users AT STAGE.
   * Never at apply: by then the move has landed, so the hook is asked plainly. A change that carries any is applied
   * only through the port.
   */
  readonly movedFirst: readonly string[];
}>;

/** What the hook may answer: names. Anything else is not an answer. */
const UsersAnswerSchema = z.array(z.string());

/** Which door applies a held change: the route (a person's), or the port (Runtimes', right after its own move). */
export type LoginChangeDoor = 'route' | 'port';

/** What only an in-process caller can say (the port); a route never carries it. */
export interface StageOptions {
  readonly usersMovedFirst?: readonly string[];
  /** The paired device whose request stages it (a route says it; the port never does). */
  readonly by?: string | undefined;
}

export interface LoginChangeServiceDeps {
  readonly files: () => ReadonlyMap<string, LoginFile>;
  readonly etag: (id: string) => Promise<string>;
  readonly presets: () => Promise<readonly ProviderPreset[]>;
  readonly machineName: () => string;
  /**
   * The store for a new key that comes with a change: create-only (`exists` wrote nothing), and taking back exactly what this
   * plugin put there. Throws when the store cannot take it.
   */
  readonly newKeys: {
    readonly add: (name: string, value: string) => Promise<'stored' | 'exists'>;
    readonly takeBack: (name: string) => Promise<boolean>;
  };
  /** Whether this machine's secret store holds a key of that name. Throws when that cannot be known. */
  readonly savedKey: (name: string) => Promise<boolean>;
  /** The runtimes on a login, by name (`logins.used-by`). Throws when that cannot be known: a removal then fails closed. */
  readonly usedBy: (id: string) => Promise<readonly string[]>;
  /** The runtimes on the login as a change would leave them (`LoginUsers.after`); `undefined` when nothing can say. */
  readonly runtimesAfter?: (change: LoginChange) => Promise<readonly LoginRuntimePreview[] | undefined>;
  /** One login as the list shows it, for a sign-out's sentence. */
  readonly view: (id: string) => Promise<LoginView | undefined>;
  readonly signOut: (id: string) => Promise<LoginSignOutOutcome>;
  /** Write or remove one of this plugin's own login files through the kernel config port. */
  readonly write: (
    id: string,
    patch: Readonly<Record<string, unknown>>,
    ifMatch: string,
  ) => Promise<ConfigWriteOutcome>;
  /**
   * Remove one of this plugin's login files. Always with `refuseIfHeld`: a removal the kernel would hold comes back
   * `refused` / `would_hold` with the file untouched and nothing held. `takenBackBy`: the person who added this very version a moment
   * ago and takes it back (`fresh-adds.ts`), so nobody is asked.
   */
  readonly remove: (id: string, ifMatch: string, takenBackBy?: string) => Promise<ConfigWriteOutcome>;
  /** Whether no file of that name is there: none in effect and none waiting for the owner. */
  readonly absent: (id: string) => boolean;
  /**
   * Whether something counts on this login by now: a budget names it or a ferret runs on it. `true` as well when that cannot be known:
   * then taking it back asks like every removal.
   */
  readonly countedOn: (id: string) => Promise<boolean>;
  readonly changed: (
    id: string,
    change: 'added' | 'removed' | 'edited' | 'signed-out' | 'enabled' | 'disabled',
  ) => void;
  readonly now: () => number;
  readonly mintId: () => string;
}

/** A small deterministic fingerprint of the logins in effect: what a staged change was derived from. */
function fingerprint(files: ReadonlyMap<string, LoginFile>): string {
  const text = JSON.stringify([...files].toSorted(([a], [b]) => (a < b ? -1 : 1)));
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/**
 * What the patch, applied the way the kernel writer applies it (a key it gives a value is set, one it gives `undefined` is
 * removed), would send the login's key to: an address, or another secret, it did not go to before (`keyRouteSentences`), new host
 * first and the old one after. A patch the schema refuses is no write at all, so it moves nothing.
 */
function keyRouteOf(
  who: string,
  before: LoginFile | undefined,
  patch: Readonly<Record<string, unknown>>,
): readonly string[] {
  if (before === undefined) return [];
  const merged = Object.fromEntries(Object.entries({ ...before, ...patch }).filter(([, value]) => value !== undefined));
  const after = LoginFileSchema.safeParse(merged);
  return after.success ? keyRouteSentences(who, before, after.data) : [];
}

const sendsKeyElsewhere = (before: LoginFile | undefined, patch: Readonly<Record<string, unknown>>): boolean =>
  keyRouteOf('this login', before, patch).length > 0;

export class LoginChangeService {
  readonly #held: LoginChangeStore<Held['payload']>;
  readonly #fresh: FreshAdds;

  constructor(private readonly deps: LoginChangeServiceDeps) {
    this.#held = new LoginChangeStore({ now: deps.now, mintId: deps.mintId });
    this.#fresh = new FreshAdds(deps.now);
  }

  async stage(change: LoginChange, options: StageOptions = {}): Promise<LoginChangeView> {
    const files = this.deps.files();
    try {
      const staged = structuredClone(await this.#derive(files, change, options.usersMovedFirst ?? []));
      const run: Held['payload']['run'] =
        staged.run.kind === 'edit'
          ? {
              ...staged.run,
              edit: {
                ...staged.run.edit,
                writes: await Promise.all(
                  staged.run.edit.writes.map(async write => ({ ...write, ifMatch: await this.deps.etag(write.id) })),
                ),
              },
            }
          : staged.run;
      // An etag read after an intervening reload must never be attached to the older derived snapshot.
      if (fingerprint(files) !== fingerprint(this.deps.files())) {
        throw new LoginChangeError(
          'login_change_stale',
          'the logins changed while this change was previewed; review it again',
        );
      }
      // Scan only the detached derived patches that #run will write, including metadata copied from presets.
      const addsSecretReferences =
        run.kind === 'edit' &&
        run.edit.writes.some(write => {
          if ('remove' in write) return false;
          const had = secretReferenceNamesIn(files.get(write.id));
          return (
            [...secretReferenceNamesIn(write.patch)].some(name => !had.has(name)) ||
            sendsKeyElsewhere(files.get(write.id), write.patch)
          );
        });
      const held = this.#holdOf(() =>
        this.#held.open({
          revision: fingerprint(files),
          payload: { ...staged, run, addsSecretReferences },
          by: options.by,
        }),
      );
      return this.#view(held);
    } catch (error) {
      throw asError(error);
    }
  }

  view(id: string): LoginChangeView {
    return this.#view(this.#holdOf(() => this.#held.require(id)));
  }

  /** Whether this held change only takes back a login the same person added a moment ago: then its route asks for no passkey. */
  async takesBack(id: string, by: string | undefined): Promise<boolean> {
    const { run } = this.#holdOf(() => this.#held.require(id)).payload;
    if (run.kind !== 'edit' || run.change.kind !== 'login.remove') return false;
    const own = await Promise.all(run.edit.writes.map(write => this.#ownAdd(write, by)));
    return own.every(Boolean);
  }

  /** A login's file moved on the disk or in state, whoever moved it. */
  moved(id: string, etag: string, absent: boolean): void {
    this.#fresh.moved(id, etag, absent);
  }

  async #ownAdd(write: { readonly id: string; readonly ifMatch: string }, by: string | undefined): Promise<boolean> {
    if (!this.#fresh.takesBack(write.id, by, write.ifMatch)) return false;
    return !(await this.deps.countedOn(write.id).catch(() => true));
  }

  /** Forget a change that is still waiting (Runtimes, when what it moved first is done and the removal cannot follow). */
  discard(id: string, door: LoginChangeDoor = 'port', by?: string): void {
    // The route gives back only a change the route itself could apply: one that waits for runtimes to move off its login is Runtimes' own.
    if (door === 'route' && (this.#held.peek(id)?.payload.movedFirst.length ?? 0) > 0) return;
    this.#held.discard(id, door === 'route' ? by : undefined);
  }

  /** `by`: the paired device whose request this is, when it is one's. `key`: the new key the change names, when it names one. */
  async apply(id: string, door: LoginChangeDoor = 'route', by?: string, key?: string): Promise<LoginChangeOutcome> {
    const held = this.#holdOf(() => this.#held.consume(id));
    try {
      // A change that waits on runtimes moving off the login is valid only through the port, right after that move.
      if (door === 'route' && held.payload.movedFirst.length > 0) {
        throw new LoginChangeError(
          'login_change_refused',
          'this removal waits for runtimes to be moved off the login first; finish it from the change that staged it',
        );
      }
      if (held.revision !== fingerprint(this.deps.files())) {
        throw new LoginChangeError(
          'login_change_stale',
          'the logins on this machine changed after this change was previewed; review it again',
        );
      }
      const { run } = held.payload;
      const name = newKeyOf(held.payload.change);
      if (name !== undefined) return await this.#withNewKey(name, key, run, by);
      await this.#needsSavedKey(held.payload.change);
      return await this.#run(run, by);
    } catch (error) {
      // An apply that never reached the host leaves the change reviewable.
      if (error instanceof LoginChangeError && error.code !== 'login_change_failed') this.#held.restore(held);
      throw asError(error);
    }
  }

  async #derive(
    files: ReadonlyMap<string, LoginFile>,
    change: LoginChange,
    movedFirst: readonly string[],
  ): Promise<Omit<Held['payload'], 'addsSecretReferences' | 'run'> & { readonly run: Payload }> {
    if (change.kind === 'login.signout') {
      const login = await this.deps.view(change.id);
      if (login === undefined) throw new LoginChangeRefusal(`no login ${change.id} exists on this machine`);
      if (!login.signOut.available) throw new LoginChangeRefusal(login.signOut.sentence);
      return {
        change,
        summary: `Sign out of login ${change.id}`,
        consequences: [login.signOut.sentence],
        orphanedSecrets: [],
        saves: [],
        runtimes: [],
        run: { kind: 'sign-out', id: change.id },
        movedFirst: [],
      };
    }
    // A removal needs the users to be KNOWN (it fails closed); a variables change only names them when they are.
    const users =
      change.kind === 'login.remove'
        ? await this.#usersOf(change.id, movedFirst)
        : change.kind === 'login.env' || change.kind === 'login.half'
          ? await this.#usersOf(change.id, []).catch(() => [])
          : [];
    // What the list shows beyond the files' runtimes is derived from the login and goes with it (best effort: a preview only).
    const derived =
      change.kind === 'login.remove'
        ? ((await this.deps.view(change.id).catch(() => undefined))?.usedBy ?? []).filter(
            name => !users.includes(name) && !movedFirst.includes(name),
          )
        : [];
    const edit = deriveLoginChange(files, change, {
      machineName: this.deps.machineName(),
      presets:
        change.kind === 'login.add' || change.kind === 'login.env' || change.kind === 'login.half'
          ? await this.deps.presets()
          : [],
      usedBy: () => users,
      derived: () => derived,
    });
    await this.#needsSavedKey(change);
    // A removal is refused while a runtime uses the login, so it has none to name; an add has none yet.
    const named =
      change.kind === 'login.label' ||
      change.kind === 'login.address' ||
      change.kind === 'login.disable' ||
      change.kind === 'login.enable' ||
      change.kind === 'login.env' ||
      change.kind === 'login.half'
        ? await this.#runtimesAfter(change, users)
        : [];
    return {
      change,
      summary: edit.summary,
      // What the change would do to where the key goes comes FIRST (new host, then the old one): the confirm card and the passkey window say it.
      consequences: [
        ...edit.writes.flatMap(write =>
          'remove' in write ? [] : keyRouteOf(`login "${write.id}"`, files.get(write.id), write.patch),
        ),
        ...edit.consequences,
      ],
      orphanedSecrets: edit.orphanedSecrets,
      saves: edit.writes.flatMap(write => ('remove' in write ? [] : [`logins/${write.id}.yaml`])),
      runtimes: named,
      run: { kind: 'edit', change, edit },
      movedFirst: change.kind === 'login.remove' ? movedFirst : [],
    };
  }

  /**
   * The runtimes on a login, less the ones the caller moves first. A provider that cannot answer, or answers with
   * anything but names, refuses the change in the one fixed sentence (what it threw or said is never repeated).
   */
  async #usersOf(id: string, movedFirst: readonly string[]): Promise<readonly string[]> {
    let users: readonly string[];
    try {
      const answer = UsersAnswerSchema.safeParse(await this.deps.usedBy(id));
      if (!answer.success) throw new Error('not a list of names');
      users = answer.data;
    } catch {
      throw new LoginChangeRefusal(USERS_UNKNOWN_SENTENCE);
    }
    return users.filter(name => !movedFirst.includes(name));
  }

  /** The runtimes on the login once `change` lands: with their launch status when Runtimes can say, else by name. */
  async #runtimesAfter(change: LoginChange, users: readonly string[]): Promise<readonly LoginRuntimePreview[]> {
    const after = await this.deps.runtimesAfter?.(change).catch(() => undefined);
    if (after !== undefined) return after;
    const names =
      change.kind === 'login.env' || change.kind === 'login.half'
        ? users
        : await this.#usersOf(change.id, []).catch(() => []);
    return names.map(name => ({ name }));
  }

  /** A tool is set up with a key that is there: a name nobody saved would only leave it without one, later and somewhere else. */
  async #needsSavedKey(change: LoginChange): Promise<void> {
    if (change.kind !== 'login.half' || !('secret' in change.choice) || change.choice.fresh === true) return;
    const { secret } = change.choice;
    const saved = await this.deps.savedKey(secret).catch(() => undefined);
    if (saved === undefined)
      throw new LoginChangeError(
        'login_change_refused',
        'The secret store on this machine cannot be read right now, so nothing was changed.',
      );
    if (!saved)
      throw new LoginChangeError(
        'login_change_refused',
        `No key is saved as ${secret} on this machine, so nothing was changed. Save it first, or choose another key.`,
      );
  }

  /**
   * ONE ACT for a change that names a new key: the key first, under a name nobody holds, then the login. A login that was surely not
   * written takes this very key away again, and nothing else ever does. Where that is not sure the key stays, and so it does for a
   * change that waits for the owner: a key too many does no harm, a login without its key does.
   */
  async #withNewKey(
    name: string,
    key: string | undefined,
    run: Held['payload']['run'],
    by: string | undefined,
  ): Promise<LoginChangeOutcome> {
    if (key === undefined)
      throw new LoginChangeError('login_change_refused', `send the new key ${name} with this change`);
    const stored = await this.deps.newKeys.add(name, key).catch(error => {
      const why = error instanceof Error && error.message !== '' ? error.message : 'it gave no reason';
      throw new LoginChangeError(
        'login_change_refused',
        `The key could not be stored, so nothing was changed: ${why.replaceAll(key, '…')}`,
      );
    });
    if (stored === 'exists')
      throw new LoginChangeError(
        'login_change_refused',
        `${name} is in the secret store already and was left as it is. Nothing was changed; save again under another name.`,
      );
    try {
      const outcome = await this.#run(run, by);
      return outcome.outcome === 'held'
        ? {
            ...outcome,
            sentences: [
              ...outcome.sentences,
              `The new key is stored as ${name} and waits with this change. If you say No to it, the key stays saved and is not used.`,
            ],
          }
        : outcome;
    } catch (error) {
      const notWritten = error instanceof LoginChangeError || (await this.#standsUntouched(run));
      if (notWritten && (await this.deps.newKeys.takeBack(name).catch(() => false))) throw error;
      const why = error instanceof Error ? error.message : String(error);
      throw new LoginChangeError(
        'login_change_failed',
        notWritten
          ? `${why}. The new key is still in the secret store as ${name}, and nothing uses it.`
          : `${why}. It is not sure that the login was saved, so the new key stays in the secret store as ${name}. Look at the login again.`,
      );
    }
  }

  /** Whether every file the change writes is still the one it was judged on. Not known counts as no. */
  async #standsUntouched(run: Held['payload']['run']): Promise<boolean> {
    const writes = run.kind === 'edit' ? run.edit.writes : [];
    const now = await Promise.all(writes.map(write => this.deps.etag(write.id))).catch(() => undefined);
    return now !== undefined && writes.length > 0 && writes.every((write, at) => now[at] === write.ifMatch);
  }

  async #run(run: Held['payload']['run'], by: string | undefined): Promise<LoginChangeOutcome> {
    if (run.kind === 'sign-out') {
      const result = await this.deps.signOut(run.id);
      this.deps.changed(run.id, 'signed-out');
      return result.outcome === 'signed-out'
        ? { outcome: 'signed-out', login: result.credential }
        : { outcome: 'sign-out-failed', reason: result.reason, login: result.credential };
    }
    // The runtimes may have moved onto the login since the review: a removal asks again at the last moment, plainly.
    // What a caller said it would move first is NOT excluded: that move has landed, so the hook tells the truth now.
    if (run.change.kind === 'login.remove') {
      const users = await this.#usersOf(run.change.id, []).catch(() => undefined);
      if (users === undefined) throw new LoginChangeError('login_change_refused', USERS_UNKNOWN_SENTENCE);
      if (users.length > 0) throw new LoginChangeError('login_change_refused', inUseSentence(users));
    }
    const held: string[] = [];
    for (const write of run.edit.writes) {
      const isNew = run.change.kind === 'login.add' && this.deps.absent(write.id) && !this.#fresh.goneJustNow(write.id);
      const outcome =
        'remove' in write
          ? (await this.#ownAdd(write, by))
            ? await this.#fresh.takingBack(write.id, () => this.deps.remove(write.id, write.ifMatch, by))
            : await this.deps.remove(write.id, write.ifMatch)
          : await this.deps.write(write.id, write.patch, write.ifMatch);
      if (outcome.kind === 'conflict') {
        throw new LoginChangeError(
          'login_change_stale',
          `login ${write.id} changed while this was being applied; review it again`,
        );
      }
      if (outcome.kind === 'refused' && outcome.reason === 'would_hold') {
        // The kernel would have held this removal for this caller: nothing was touched, nothing is held.
        throw new LoginChangeError('login_change_refused', OWNER_REMOVES_SENTENCE);
      }
      if (outcome.kind === 'refused') {
        throw new LoginChangeError(
          'login_change_failed',
          outcome.issues.map(issue => issue.message).join('; ') || 'the file was refused',
        );
      }
      if (outcome.kind === 'held') held.push(...outcome.sentences);
      if (isNew && by !== undefined && outcome.kind === 'written') this.#fresh.added(write.id, by, outcome.etag);
      this.deps.changed(write.id, changeKind(run.change));
    }
    return held.length > 0 ? { outcome: 'held', sentences: held } : { outcome: 'applied' };
  }

  #holdOf<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      if (error instanceof LoginChangeHoldRefusal) throw new LoginChangeError(HOLD_CODES[error.problem], error.message);
      throw error;
    }
  }

  #view(held: Held): LoginChangeView {
    const { change, summary, consequences, orphanedSecrets, saves, runtimes } = held.payload;
    return {
      id: held.id,
      change,
      summary,
      ...(held.payload.addsSecretReferences ? { addsSecretReferences: true as const } : {}),
      consequences,
      ...(orphanedSecrets.length === 0 ? {} : { orphanedSecrets }),
      ...(saves.length === 0 ? {} : { saves }),
      ...(runtimes.length === 0 ? {} : { runtimes }),
      expiresAt: instantFromEpochMs(held.expiresAt) as Instant,
      state: held.state,
    };
  }
}

/** The name of the new key a change brings; `undefined` for every other change. */
export const newKeyOf = (change: LoginChange): string | undefined =>
  change.kind === 'login.half' && 'secret' in change.choice && change.choice.fresh === true
    ? change.choice.secret
    : undefined;

function changeKind(change: Exclude<LoginChange, { kind: 'login.signout' }>) {
  switch (change.kind) {
    case 'login.add':
      return 'added' as const;
    case 'login.remove':
      return 'removed' as const;
    case 'login.enable':
      return 'enabled' as const;
    case 'login.disable':
      return 'disabled' as const;
    case 'login.label':
    case 'login.address':
    case 'login.env':
    case 'login.half':
    case 'login.auto-move':
      return 'edited' as const;
  }
}

function asError(error: unknown): unknown {
  return error instanceof LoginChangeRefusal ? new LoginChangeError('login_change_refused', error.message) : error;
}
