/**
 * THE SETTINGS FILE OF ONE FERRET. Git reads it at every command, so an account that is connected, changed or taken away counts for a ferret
 * that runs already. A start hands over one line, `include.path`, and what must be true while the file is gone.
 *
 * - Everything about WHO the ferret is (name, address, nicknames, signing) stands in the file ALONE: what a start puts into the environment stays
 *   for the ferret's life and would mix with the next account.
 * - Git says nothing about an included file that is gone. So a start with a file says "no transport" BEFORE the line, and the file, read last,
 *   opens them again. Only a ferret that started without any account carries the bare line: for it nothing changes.
 * - A file once written stays while the ferret lives: no account later means NO IDENTITY, after Restart CLI, a revive and a restart of the daemon too.
 */
import type { Log } from '@ferretry/kernel/contract';
import { GUARDED_TRANSPORTS, openTransports, type PersonGit } from '../../lib/closed-pushes.ts';
import { type GitSetting, gitSettingsText, identityIn } from '../../lib/git-settings-text.ts';
import type { GpgKit } from '../gpg-keys/signer.ts';
import { noIdentityEnvironment, noIdentitySettings } from './environment.ts';

/** What the ownership rule gives a ferret's Git, said once for a start and for a ferret that runs. */
export type FerretGit =
  /** An account: its settings. `ssh` says whether its pushes go through the managed helper. */
  | { readonly kind: 'account'; readonly settings: readonly GitSetting[]; readonly ssh: boolean }
  /** An account whose key cannot be served, a checkout two projects claim, or one no project lists. */
  | { readonly kind: 'no-identity'; readonly who?: readonly GitSetting[]; readonly gpg?: GpgKit }
  /** A folder above linked repositories: Git stays the person's, a push to one of them is closed by this file. */
  | { readonly kind: 'closed'; readonly file: string }
  /** No account. */
  | { readonly kind: 'none' }
  /** It could not be asked (Projects not there yet, the key's agent still starting): not the same as none. */
  | { readonly kind: 'unknown' };

export interface SettingsFolder {
  readonly path: string;
  isPrivate(): Promise<boolean>;
  /** `undefined`: no such file. Throws when it cannot be read, a link in its place included. */
  read(name: string): Promise<string | undefined>;
  publish(name: string, text: string, mode: number): Promise<void>;
  remove(name: string): Promise<void>;
}

export interface FerretSettingsDeps {
  readonly folder: SettingsFolder;
  /** The managed programs; `undefined` when they cannot be made ready. */
  readonly tools: () => Promise<{ readonly sshHelper: string; readonly refuseToSign: string } | undefined>;
  /** The person's own rules for transports: they stay in force. */
  readonly person: () => Promise<PersonGit>;
  readonly log: Pick<Log, 'warn'>;
}

/** What a start hands to Git, and whether the ferret is one whose account was taken away. */
export interface SettingsStart {
  readonly env: Readonly<Record<string, string>>;
  readonly accountGone: boolean;
}

export const ferretSettingsName = (ferret: string): string => `ferret-${ferret}.gitconfig`;
/** The names the folder takes: nothing else is ever written, read or removed there. */
export const FERRET_SETTINGS_NAME = /^ferret-[A-Za-z0-9_-]{1,128}\.gitconfig$/u;

const parameter = (key: string, value: string): string => `'${key}'='${value.replaceAll("'", "'\\''")}'`;
const CLOSED_WORDS = GUARDED_TRANSPORTS.map(name => parameter(`protocol.${name}.allow`, 'never'));

export class FerretSettings {
  #turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: FerretSettingsDeps) {}

  /**
   * `undefined`: the file cannot be used; the start then hands everything over in the environment, as it did before there were files. For a
   * folder without an account that would be the person's own Git, so a ferret that HAD a file is given no identity there instead.
   */
  async start(ferret: string, git: FerretGit): Promise<SettingsStart | undefined> {
    const before: { had: boolean; text?: string | undefined } = { had: false };
    const started = await this.#inTurn(async () => await this.#start(ferretSettingsName(ferret), git, before));
    if (started !== undefined) return started;
    this.deps.log.warn('git-accounts: a ferret starts without its own Git settings file');
    if (git.kind !== 'none' || !before.had) return undefined;
    return { env: noIdentityEnvironment(undefined, undefined, identityIn(before.text ?? '')), accountGone: true };
  }

  async #start(
    name: string,
    git: FerretGit,
    before: { had: boolean; text?: string | undefined },
  ): Promise<SettingsStart | undefined> {
    if (!FERRET_SETTINGS_NAME.test(name)) return undefined;
    const isPrivate = await this.deps.folder.isPrivate();
    // In a private folder a name that cannot be read is a file, or something in its place: the ferret had one.
    before.had = isPrivate;
    const old = await this.deps.folder.read(name);
    before.had = old !== undefined;
    before.text = old;
    if (!isPrivate) return undefined;
    const line = parameter('include.path', `${this.deps.folder.path}/${name}`);
    if (git.kind === 'none' && old === undefined) return { env: { GIT_CONFIG_PARAMETERS: line }, accountGone: false };
    const made = await this.#text(git, old);
    if (made === undefined) return undefined;
    if (made.text !== old) await this.deps.folder.publish(name, made.text, 0o600);
    return {
      env: {
        GIT_CONFIG_PARAMETERS: [...CLOSED_WORDS, line].join(' '),
        // Git takes this before the file, and a login may set it: it names the helper, which asks at each push.
        ...(made.sshHelper === undefined ? {} : { GIT_SSH_COMMAND: made.sshHelper }),
      },
      accountGone: git.kind === 'none',
    };
  }

  /** The same for a ferret that runs: what changed for it, or `undefined`. A ferret without a file is given one only for an account. */
  renew(ferret: string, git: FerretGit): Promise<'account' | 'no-identity' | 'closed' | undefined> {
    return this.#inTurn(async () => {
      const name = ferretSettingsName(ferret);
      if (git.kind === 'unknown' || !FERRET_SETTINGS_NAME.test(name) || !(await this.deps.folder.isPrivate()))
        return undefined;
      const old = await this.deps.folder.read(name);
      if (old === undefined && git.kind !== 'account') return undefined;
      const made = await this.#text(git, old);
      if (made === undefined || made.text === old) return undefined;
      await this.deps.folder.publish(name, made.text, 0o600);
      return git.kind === 'none' ? 'no-identity' : git.kind;
    });
  }

  /** The ferret is gone for good. */
  async removed(ferret: string): Promise<void> {
    const name = ferretSettingsName(ferret);
    if (FERRET_SETTINGS_NAME.test(name)) await this.#inTurn(async () => await this.deps.folder.remove(name));
  }

  async #text(
    git: Exclude<FerretGit, { kind: 'unknown' }> | FerretGit,
    old: string | undefined,
  ): Promise<{ readonly text: string; readonly sshHelper?: string } | undefined> {
    if (git.kind === 'unknown') return undefined;
    if (git.kind === 'closed') return { text: gitSettingsText([['include.path', git.file]]) };
    const open = openTransports(await this.deps.person());
    if (git.kind === 'account' && !git.ssh) return { text: open + gitSettingsText(git.settings) };
    const tools = await this.deps.tools();
    if (tools === undefined) return undefined;
    const settings =
      git.kind === 'account'
        ? git.settings
        : noIdentitySettings(
            tools,
            (git.kind === 'no-identity' ? git.who : undefined) ?? identityIn(old ?? ''),
            git.kind === 'no-identity' ? git.gpg : undefined,
          );
    return { text: open + gitSettingsText(settings), sshHelper: tools.sshHelper };
  }

  /** One after the other, so the newest decision lands last. A failure is said and answered `undefined`. */
  #inTurn<T>(work: () => Promise<T>): Promise<T | undefined> {
    const run = this.#turn.then(work).catch((error: unknown) => {
      this.deps.log.warn('git-accounts: the Git settings of a ferret could not be written', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
      return undefined;
    });
    this.#turn = run;
    return run;
  }
}
