/**
 * THE SETTINGS FILE OF ONE FERRET. Git reads it at every command, so an account that is connected, changed or taken away counts for a ferret
 * that runs already. A start hands over one line, `include.path`, and what must be true while the file is gone.
 *
 * - Everything about WHO the ferret is (name, address, nicknames, signing) stands in the file ALONE: what a start puts into the environment stays
 *   for the ferret's life and would mix with the next account.
 * - Git says nothing about an included file that is gone. So a start with a file says "no transport" BEFORE the line (and "no name", where the file
 *   names an account), and the file, read last, opens them again. Only a ferret that started without any account carries the bare line: for it nothing changes.
 * - A file that ever held an account says so in its first line: no account later means NO IDENTITY, after Restart CLI, a revive and a restart of
 *   the daemon too. One that never did (a start above linked repositories, or in a folder nobody could place) opens to the person's own Git.
 */
import type { Log } from '@ferretry/kernel/contract';
import { GUARDED_TRANSPORTS, openTransports, type PersonGit } from '../../lib/closed-pushes.ts';
import { type GitSetting, gitSettingsText, identityIn, settingsBothWays } from '../../lib/git-settings-text.ts';
import type { GpgKit } from '../gpg-keys/signer.ts';
import { noIdentityEnvironment, noIdentitySettings, word } from './environment.ts';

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
  /** The file names an account or held one: this ferret's Git is never the person's. */
  readonly held: boolean;
}

export const ferretSettingsName = (ferret: string): string => `ferret-${ferret}.gitconfig`;
/** The names the folder takes: nothing else is ever written or read there. */
export const FERRET_SETTINGS_NAME = /^ferret-[A-Za-z0-9_-]{1,128}\.gitconfig$/u;

const CLOSED: readonly GitSetting[] = GUARDED_TRANSPORTS.map(name => [`protocol.${name}.allow`, 'never']);
/** No name: Git makes no commit then. Said before the line to a file that names an account, so that a file nobody can read is never the person. */
const NO_NAME: GitSetting = ['user.name', ''];
/** The first line of a file that held an account once; Git reads it as a comment. */
const HELD_ACCOUNT =
  '# This ferret has worked with a Git account of Ferretry. Without one it gets no identity, never the person’s.\n';
/** The line after it while there is none: this is how a later look knows that the ferret was told, and a start that an account is back. */
const HAS_NONE = '# It has none now.\n';
const hasNone = (text: string | undefined): boolean => text?.startsWith(HELD_ACCOUNT + HAS_NONE) === true;
const heldAccount = (text: string | undefined): boolean => text?.startsWith(HELD_ACCOUNT) === true;

/** What a change did to a ferret that runs. `account-gone`: it worked with an account and has no identity now. `back`: it had none and has one again. */
export type SettingsChange = 'account' | 'account-gone' | 'back' | 'changed';

export class FerretSettings {
  #turn: Promise<unknown> = Promise.resolve();
  /** The files a start found without an account and gave one: the look after that start says so, for what the ferret was told may still wait. */
  readonly #back = new Set<string>();

  constructor(private readonly deps: FerretSettingsDeps) {}

  /**
   * `undefined`: the file cannot be used; the start then hands everything over in the environment, as it did before there were files. For a
   * folder without an account that would be the person's own Git, so a ferret whose file held an account is given no identity there instead.
   * `unread`: Git could not be asked what the folder is, so a file that is there stays and is used; the look after the start asks again.
   */
  async start(ferret: string, git: FerretGit, unread = false): Promise<SettingsStart | undefined> {
    const before: { held: boolean; text?: string | undefined } = { held: false };
    const started = await this.#inTurn(async () => await this.#start(ferretSettingsName(ferret), git, unread, before));
    if (started !== undefined) return started;
    this.deps.log.warn('git-accounts: a ferret starts without its own Git settings file');
    if (git.kind !== 'none' || !before.held) return undefined;
    return {
      env: noIdentityEnvironment(undefined, undefined, identityIn(before.text ?? '')),
      accountGone: !unread,
      held: true,
    };
  }

  async #start(
    name: string,
    git: FerretGit,
    unread: boolean,
    before: { held: boolean; text?: string | undefined },
  ): Promise<SettingsStart | undefined> {
    if (!FERRET_SETTINGS_NAME.test(name)) return undefined;
    const isPrivate = await this.deps.folder.isPrivate();
    // In a private folder a name that cannot be read is a file, or something in its place: nobody can tell that it held no account.
    before.held = isPrivate;
    const old = await this.deps.folder.read(name);
    before.held = heldAccount(old);
    before.text = old;
    if (!isPrivate) return undefined;
    const line: GitSetting = ['include.path', `${this.deps.folder.path}/${name}`];
    const bare = { env: settingsBothWays([line]), accountGone: false, held: false };
    if (git.kind === 'none' && old === undefined) return bare;
    const made = unread && old !== undefined ? await this.#kept(old) : await this.#text(git, old);
    if (made === undefined) return undefined;
    if (made.text !== old) await this.deps.folder.publish(name, made.text, 0o600);
    if (hasNone(old) && !hasNone(made.text)) this.#back.add(name);
    // It never had an account: the same start as a new ferret there.
    if (git.kind === 'none' && !unread && !heldAccount(made.text)) return bare;
    return {
      env: {
        ...settingsBothWays([...CLOSED, ...(heldAccount(made.text) ? [NO_NAME] : []), line]),
        // Git takes this before the file, and a login may set it: it names the helper, which asks at each push. A shell reads it.
        ...(made.sshHelper === undefined ? {} : { GIT_SSH_COMMAND: word(made.sshHelper) }),
      },
      accountGone: git.kind === 'none' && !unread,
      held: heldAccount(made.text),
    };
  }

  /** The same for a ferret that runs: what changed for it, or `undefined`. A ferret without a file is given one only for an account. */
  renew(ferret: string, git: FerretGit): Promise<SettingsChange | undefined> {
    return this.#inTurn(async () => {
      const name = ferretSettingsName(ferret);
      if (git.kind === 'unknown' || !FERRET_SETTINGS_NAME.test(name) || !(await this.deps.folder.isPrivate()))
        return undefined;
      const old = await this.deps.folder.read(name);
      if (old === undefined && git.kind !== 'account') return undefined;
      const made = await this.#text(git, old);
      if (made === undefined) return undefined;
      if (made.text !== old) await this.deps.folder.publish(name, made.text, 0o600);
      // `delete` first: the mark of a start counts for one look, whatever that look finds.
      const back = (this.#back.delete(name) || hasNone(old)) && !hasNone(made.text);
      if (back) return 'back';
      if (made.text === old) return undefined;
      if (git.kind === 'account') return 'account';
      // Written anew for another reason (the person's own transport rules, a later version's words): it was told already.
      return hasNone(made.text) && !hasNone(old) ? 'account-gone' : 'changed';
    });
  }

  /** A start that goes on with the file that is there. */
  async #kept(old: string): Promise<{ readonly text: string; readonly sshHelper?: string } | undefined> {
    if (!old.includes('sshCommand = ')) return { text: old };
    const tools = await this.deps.tools();
    return tools === undefined ? undefined : { text: old, sshHelper: tools.sshHelper };
  }

  async #text(
    git: FerretGit,
    old: string | undefined,
  ): Promise<{ readonly text: string; readonly sshHelper?: string } | undefined> {
    if (git.kind === 'unknown') return undefined;
    // An account whose key is late names who the ferret is: it has an account.
    const held = heldAccount(old) || git.kind === 'account' || (git.kind === 'no-identity' && git.who !== undefined);
    const first = held ? HELD_ACCOUNT : '';
    // The last name stays through the closed list too: the words before the line leave none, and a later 'no identity' takes it from here.
    if (git.kind === 'closed')
      return { text: first + gitSettingsText([...(held ? identityIn(old ?? '') : []), ['include.path', git.file]]) };
    const none = held && git.kind !== 'account' && !(git.kind === 'no-identity' && git.who !== undefined);
    const open = first + (none ? HAS_NONE : '') + openTransports(await this.deps.person());
    if (git.kind === 'none' && !held) return { text: open };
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
