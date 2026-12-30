import type { ConfigPort, ConfigWriteOutcome } from '@ferretry/kernel/contract';
import {
  WARDEN_CONFIG,
  WARDEN_JEV_KEY_REFERENCE,
  jobsUnderMoves,
  wardenNamesJevKey,
  effectiveWardenConfig,
  type WardenFile,
} from '../../contract/index.ts';
import {
  UNREADABLE_WARDEN_SENTENCE,
  unreadableWardenConfig,
  type WardenConfig,
  type WardenConfigPatch,
  type WardenConfigStore,
  type WardenSaveOptions,
} from '../lib/index.ts';
import { WARDEN_CONFIG_SECTIONS } from '../lib/protocol.ts';

/** The kernel refused the edit of `warden.yaml` (its sentences never quote a value). */
export class WardenConfigRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WardenConfigRefused';
  }
}

/**
 * `warden.yaml` already holds an edit waiting for the owner, and this save names no setting, so there is nothing to make
 * to either version: it is refused before anything is written, the held edit stays held and the settings in effect
 * stay as they are.
 *
 * Today the owner's own save is made to BOTH versions (the one in effect and the held one), key by key inside a
 * section, so a tightening applies at once and a held edit is neither lost nor put into effect (docs/config-files.md
 * rule 3). On 5.0 that is the kernel's `ConfigPort.writeAsOwner`:
 * - a save while an edit is held sends only what the owner changed: a top-level setting (`enabled`, the minutes,
 *   `accounts`, …) whole, and of a section (`caps`, `guard`, `mayActAlone`, …) only the sub-keys it changed, with
 *   the section named in `within` so the kernel merges them one level deep into each version. The held version keeps
 *   its own sub-keys (the 2026-10-29 price incident) and stays held;
 * - a hand edit the kernel has not reloaded yet is not lost: the kernel refuses the write as moved since its last
 *   reload (`conflict`, `WardenConfigMoved`) and the owner saves again once it has been read.
 */
export class WardenConfigHeld extends Error {
  constructor() {
    super(
      'this save names no setting, so nothing was changed; warden.yaml still has a change waiting for your approval (confirm or discard it, or change a setting and save again).',
    );
    this.name = 'WardenConfigHeld';
  }
}

/** `warden.yaml` moved since the kernel last read it, so the save wrote nothing; saving again works from what it holds. */
export class WardenConfigMoved extends Error {
  constructor() {
    super('warden.yaml changed since it was last read; nothing was saved. Try again.');
    this.name = 'WardenConfigMoved';
  }
}

/** Whether a setting is a section (a mapping of sub-settings) rather than a top-level setting. */
const isSection = (key: string): boolean => (WARDEN_CONFIG_SECTIONS as readonly string[]).includes(key);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The settings, read from `config/warden.yaml` as the kernel has them in effect (the last good version) and written
 * through the kernel's config write port, which checks the schema, refuses a raw secret, keeps the comments and HOLDS a
 * loosening for the owner unless Gate's judge lets this call put it into effect. A save sends only the keys the person
 * named, so it can loosen only what the owner asked for and puts nothing back that another save changed. It goes through
 * `writeAsOwner` to BOTH versions when another edit is held, a section merged sub-key by sub-key (see
 * {@link WardenConfigHeld}).
 */
export class ConfigWardenConfigStore implements WardenConfigStore {
  constructor(private readonly config: ConfigPort) {}

  async read(): Promise<unknown> {
    const file = this.config.file(WARDEN_CONFIG);
    if (file !== undefined) return effectiveWardenConfig(file);
    // Nothing is in effect: no file at all keeps the defaults (nothing was set), and so does a first file that waits for the owner's yes
    // (an ordinary change on a new computer). A file that is THERE and cannot be read, with no good older copy, must never run as the
    // defaults (they are looser than what the owner may have set): every move is off.
    return this.unreadable() ? unreadableWardenConfig : effectiveWardenConfig({});
  }

  /** Whether `warden.yaml` is there but nothing of it is in effect because it does not check, and no kept copy does either. */
  private unreadable(): boolean {
    const state = this.config.fileState(WARDEN_CONFIG);
    return state.state === 'invalid' && !state.inEffect;
  }

  /** The sentence for a surface while the file cannot be read (see {@link unreadableWardenConfig}); `undefined` when it can, or is not there. */
  unread(): string | undefined {
    return this.unreadable() ? UNREADABLE_WARDEN_SENTENCE : undefined;
  }

  /**
   * What the owner has to hear of the background jobs in the way of a move ({@link jobsUnderMoves}). Nothing while the file is there and cannot be
   * read: it may hold a "no", and whoever asks will ask again.
   */
  jobsUnderMoves(): ReturnType<typeof jobsUnderMoves> {
    return this.unreadable() ? undefined : jobsUnderMoves((this.config.file(WARDEN_CONFIG) ?? {}) as WardenFile);
  }

  /** Whether the version in effect names the Jev key. A fact about a reference; the value is never read. */
  jevKeyNamed(): boolean {
    return wardenNamesJevKey((this.config.file(WARDEN_CONFIG) ?? {}) as WardenFile);
  }

  /**
   * The caller's own act of naming the Jev key (`jev.key: ${secret:JEV_API_KEY}`), through `writeAsCaller`: in effect
   * only when the kernel finds the caller is the owner, otherwise held and answered as sentences. It writes the one
   * reference and no value, so a caller learns nothing it did not know.
   */
  async nameJevKey(): Promise<readonly string[]> {
    // The caller write takes no `within`: it lays a section whole, which over a file that does not check would drop what the owner wrote there.
    if (this.config.fileState(WARDEN_CONFIG).state === 'invalid') throw new WardenConfigRefused(DOES_NOT_CHECK_WORDS);
    return outcomeOf(
      await this.config.writeAsCaller(WARDEN_CONFIG, undefined, { patch: { jev: { key: WARDEN_JEV_KEY_REFERENCE } } }),
    );
  }

  /**
   * The owner's save: only the keys the person named are sent, never the whole settings. A top-level setting goes whole, and of a section only
   * the sub-keys the patch names, the section named in `within` so the kernel merges them one level deep into the
   * version in effect AND any held version (docs/config-files.md rule 3); a held edit is neither lost nor put into
   * effect. Through the kernel's `writeAsOwner`, whose judge holds a loosening the caller may not make.
   *
   * With `nameJevKey` a save beside a held edit names the key as its OWN write (`writeAsOwner` puts no secret reference
   * into effect, so riding it would hold the naming behind the unrelated edit). With nothing held the SAME write also
   * names the key, so a first save that must name it is ONE write of the file (`writeAsCaller`, held for anyone but the
   * owner) and never leaves a file that names the key but not the answer, or the answer but not the key. That caller
   * write takes no `within`, so each section it names is sent whole: the section as in effect with the named sub-keys
   * laid over it.
   */
  async write(config: WardenConfig, patch: WardenConfigPatch, options?: WardenSaveOptions): Promise<readonly string[]> {
    const naming = options?.nameJevKey === true;
    const state = this.config.fileState(WARDEN_CONFIG).state;
    // Nothing of the file is in effect (it does not check and no good copy is kept): a save would send the section whole over text it
    // cannot read, and the owner's own lines in it would be gone. It is refused and not a byte is written.
    if (this.unreadable()) throw new WardenConfigRefused(UNREADABLE_SAVE_WORDS);
    // Naming rides a write that takes no `within`, so over a file that does not check it is refused as a whole, before anything is written.
    if (naming && state === 'invalid') throw new WardenConfigRefused(DOES_NOT_CHECK_WORDS);
    // Read BEFORE anything of the file is: the one write below is pinned to it, so a file that moved since is refused.
    const etag = naming ? await this.config.etag(WARDEN_CONFIG) : undefined;
    const held = state === 'held';
    // Beside a held edit, or over a file that does not check (a good older copy is in effect): the kernel makes the patch to BOTH versions,
    // key by key, so the owner's other lines in the text stay.
    const beside = held || state === 'invalid';
    const named = patch as Record<string, unknown>;
    const keys = Object.keys(named).filter(key => named[key] !== undefined);
    // A save naming no key has nothing to make to either version. Beside a held edit it is refused as before, writing
    // nothing; with nothing held it writes nothing either, and only names the key when asked.
    if (keys.length === 0) {
      if (held) throw new WardenConfigHeld();
      return naming ? await this.nameJevKey() : [];
    }
    const values = config as unknown as Record<string, unknown>;
    const within = keys.filter(key => isSection(key) && isPlainObject(named[key]) && isPlainObject(values[key]));
    const ownerPatch = Object.fromEntries(
      keys.map(key => {
        if (!within.includes(key)) return [key, values[key]];
        const section = values[key] as Record<string, unknown>;
        return [key, Object.fromEntries(Object.keys(named[key] as object).map(sub => [sub, section[sub]]))];
      }),
    );
    if (naming && !beside) {
      const inEffect = (this.config.file(WARDEN_CONFIG) ?? {}) as Record<string, unknown>;
      const whole = Object.fromEntries(
        Object.entries(ownerPatch).map(([key, value]) =>
          within.includes(key)
            ? [key, { ...(isPlainObject(inEffect[key]) ? inEffect[key] : {}), ...(value as object) }]
            : [key, value],
        ),
      );
      return outcomeOf(
        await this.config.writeAsCaller(
          WARDEN_CONFIG,
          undefined,
          {
            patch: {
              ...whole,
              jev: {
                ...(isPlainObject(inEffect.jev) ? inEffect.jev : {}),
                ...(isPlainObject(whole.jev) ? whole.jev : {}),
                key: WARDEN_JEV_KEY_REFERENCE,
              },
            },
          },
          etag === undefined ? {} : { ifMatch: etag },
        ),
      );
    }
    const saved = outcomeOf(
      await this.config.writeAsOwner(WARDEN_CONFIG, undefined, {
        patch: ownerPatch,
        ...(within.length === 0 ? {} : { within }),
      }),
    );
    return naming ? [...saved, ...(await this.nameJevKey())] : saved;
  }
}

const UNREADABLE_SAVE_WORDS =
  'Ferretry cannot read warden.yaml, so nothing was saved and your file is untouched. Fix the file in Settings, then try again.';
const DOES_NOT_CHECK_WORDS =
  'warden.yaml does not check yet, so the Jev key cannot be named in it. Nothing was saved. Fix the file in Settings, then try again.';

/** What a write came to, for the settings route: the sentences of what waits for the owner, or a refusal thrown. */
function outcomeOf(result: ConfigWriteOutcome): readonly string[] {
  if (result.kind === 'refused')
    throw new WardenConfigRefused(result.issues.map(issue => issue.message).join('; ') || result.reason);
  if (result.kind === 'conflict') throw new WardenConfigMoved();
  return result.kind === 'held' ? result.sentences : [];
}
