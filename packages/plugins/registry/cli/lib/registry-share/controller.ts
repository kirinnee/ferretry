import { QrEncodeError } from '@ferretry/std/qr';
import {
  REGISTRY_SHARE_EXPIRIES,
  REGISTRY_SHARE_MULTI_CAP_DEFAULT,
  REGISTRY_SHARE_MULTI_CAP_MAX,
  type RegistryShareExpiry,
  type RegistryShareMintRequest,
  type OwnedRegistry,
} from '../../../contract/wire/index.ts';
import type { IRegistryGateway, IRegistryOutput, IRegistryPrompt } from '../registry/ports.ts';
import { resolveRegistry } from '../registry/resolve.ts';
import type { IQrEncoder, ISharingGateway, IShareScreen, ITerminalSize } from './ports.ts';
import {
  existingMemberWarning,
  renderRegistryTaken,
  renderKeyRemoved,
  renderMemberList,
  renderMemberRenamed,
  renderMemberRevoked,
  renderMint,
  renderShareEnded,
  renderShareList,
} from './render.ts';
import { resolveKey, resolveMember } from './resolve.ts';

export interface ShareCommandOptions {
  readonly json?: boolean;
}

export interface ConfirmedShareOptions extends ShareCommandOptions {
  readonly yes?: boolean;
}

export interface ShareMintOptions extends ConfirmedShareOptions {
  /** A new person's name. */
  readonly member?: string;
  /** A person who is already a member: their id or name. */
  readonly to?: string;
  readonly expires?: string;
  readonly multi?: boolean;
  readonly cap?: string;
  readonly large?: boolean;
}

export interface ShareDeps {
  readonly sharing: ISharingGateway;
  readonly registries: Pick<IRegistryGateway, 'list'>;
  readonly out: IRegistryOutput;
  readonly screen: IShareScreen;
  readonly qr: IQrEncoder;
  readonly terminal: ITerminalSize;
  readonly prompt: IRegistryPrompt;
  readonly interactive: boolean;
  readonly binaryName: string;
}

const AFFIRMATIVE = /^y(?:es)?$/iu;

function expiry(text: string | undefined): RegistryShareExpiry | undefined {
  if (text === undefined) return undefined;
  const found = REGISTRY_SHARE_EXPIRIES.find(candidate => candidate === text);
  if (found === undefined)
    throw new Error(`say how long the link lives: --expires ${REGISTRY_SHARE_EXPIRIES.join('|')}`);
  return found;
}

function cap(options: ShareMintOptions): number | undefined {
  if (options.cap === undefined) return undefined;
  const parsed = Number(options.cap);
  if (!Number.isInteger(parsed) || parsed < 2 || parsed > REGISTRY_SHARE_MULTI_CAP_MAX)
    throw new Error(`--cap is a whole number from 2 to ${REGISTRY_SHARE_MULTI_CAP_MAX}`);
  return parsed;
}

/**
 * Drives `fy registry share|shares|unshare` and `fy member …`: who a registry is shared with, and the codes that let
 * them in.
 *
 * THE LINK IS PRINTED ONCE. The daemon keeps only the code's SHA-256, so the mint's answer is the only place a code or
 * link exists; every other command here prints from views that have no field for one.
 */
export class ShareController {
  constructor(private readonly deps: ShareDeps) {}

  async share(registries: readonly string[], options: ShareMintOptions): Promise<void> {
    if (registries.length === 0) throw new Error('say which registry to share');
    if ((options.member === undefined) === (options.to === undefined))
      throw new Error(
        'say who it is for: --member <new name> for a new person, or --to <id or name> for one who has joined',
      );
    if (options.multi !== true && options.cap !== undefined) throw new Error('--cap needs --multi');
    if (options.multi === true && options.member === undefined)
      throw new Error('a sharing link makes a new member for each person who opens it: name the link with --member');
    const expiresIn = expiry(options.expires);
    const limit = cap(options);
    // One thing must end the link: a time, or a number of people (a single-use link is itself one person).
    if (expiresIn === undefined && !(options.multi === true && limit !== undefined))
      throw new Error(
        `say how long the link lives: --expires ${REGISTRY_SHARE_EXPIRIES.join('|')}` +
          (options.multi === true ? ', or how many people may use it: --cap <count>' : ''),
      );
    const owned = (await this.deps.registries.list()).registries;
    const ids = [...new Set(registries.map(wanted => resolveRegistry(owned, wanted).id))];
    const member = await this.#recipient(options);
    const request: RegistryShareMintRequest = {
      registryIds: ids,
      member: member.target,
      ...(expiresIn === undefined ? {} : { expiresIn }),
      // A sharing link is never silently unlimited: with no --cap it takes the usual 50.
      uses:
        options.multi === true ? { kind: 'multi', cap: limit ?? REGISTRY_SHARE_MULTI_CAP_DEFAULT } : { kind: 'single' },
    };
    // The warning comes BEFORE the link exists: once minted, the link is live and cannot be taken back unseen.
    if (member.warning !== undefined)
      await this.#confirm(`${member.warning} Make the link for ${member.label}?`, options);
    const mint = await this.deps.sharing.mint(request);
    if (options.json === true) {
      this.deps.out.success(JSON.stringify(mint, null, 2));
      return;
    }
    const qr = await this.#qrOrNothing(mint.link, options.large === true ? 'large' : 'compact');
    this.deps.screen.write(
      renderMint({
        mint,
        registries: owned,
        qr,
        columns: this.deps.terminal.columns(),
        warning: member.warning,
        binaryName: this.deps.binaryName,
      }),
    );
  }

  /**
   * The QR for a link, or nothing when the link is too long to encode.
   *
   * The mint has already happened and the link is live and shown only once, so a link that will not encode prints
   * without a code rather than aborting after the fact. Anything but `QrEncodeError` is a bug and propagates.
   */
  async #qrOrNothing(link: string, size: 'compact' | 'large'): Promise<string | undefined> {
    try {
      return await this.deps.qr.encode(link, size);
    } catch (cause) {
      if (cause instanceof QrEncodeError) return undefined;
      throw cause;
    }
  }

  async shares(options: ShareCommandOptions): Promise<void> {
    const list = await this.deps.sharing.shares();
    const owned = options.json === true ? [] : (await this.deps.registries.list()).registries;
    this.#report(list, options, () => renderShareList(list, owned));
  }

  async unshare(shareId: string, options: ShareCommandOptions): Promise<void> {
    const ended = await this.deps.sharing.endShare(shareId.trim());
    this.#report(ended, options, () => renderShareEnded(ended));
  }

  async members(options: ShareCommandOptions): Promise<void> {
    const list = await this.deps.sharing.members();
    const owned = options.json === true ? [] : (await this.deps.registries.list()).registries;
    this.#report(list, options, () => renderMemberList(list, owned));
  }

  async rename(member: string, label: string, options: ShareCommandOptions): Promise<void> {
    const found = await this.#member(member);
    const renamed = await this.deps.sharing.renameMember(found.memberId, label.trim());
    this.#report(renamed, options, () => renderMemberRenamed(renamed));
  }

  async revoke(member: string, options: ConfirmedShareOptions): Promise<void> {
    const found = await this.#member(member);
    await this.#confirm(
      `Remove ${found.label} (${found.memberId}), sign out their ${found.keys.length} browser(s) and end their shares?`,
      options,
    );
    const revoked = await this.deps.sharing.revokeMember(found.memberId);
    this.#report(revoked, options, () => renderMemberRevoked(found.label, revoked));
  }

  async forgetKey(member: string, key: string, options: ConfirmedShareOptions): Promise<void> {
    const found = await this.#member(member);
    const browser = resolveKey(found, key);
    await this.#confirm(`Remove ${browser.clientName} (${browser.keyId}) from ${found.label}?`, options);
    const removed = await this.deps.sharing.removeKey(found.memberId, browser.keyId);
    this.#report(removed, options, () => renderKeyRemoved(found.label, removed));
  }

  async take(member: string, registry: string, options: ConfirmedShareOptions): Promise<void> {
    const found = await this.#member(member);
    const owned = (await this.deps.registries.list()).registries;
    const target = this.#heldRegistry(found.registryIds, owned, registry);
    await this.#confirm(`Stop ${found.label} reading ${target.name} (${target.id})?`, options);
    const removed = await this.deps.sharing.removeRegistry(found.memberId, target.id);
    this.#report(removed, options, () => renderRegistryTaken(found.label, target.name, removed));
  }

  /** A registry the member holds: by id, or by name among the registries this machine still has. */
  #heldRegistry(
    held: readonly string[],
    owned: readonly OwnedRegistry[],
    wanted: string,
  ): { id: string; name: string } {
    const trimmed = wanted.trim();
    if (held.includes(trimmed))
      return { id: trimmed, name: owned.find(entry => entry.id === trimmed)?.name ?? trimmed };
    const found = resolveRegistry(
      owned.filter(entry => held.includes(entry.id)),
      trimmed,
    );
    return { id: found.id, name: found.name };
  }

  async #member(wanted: string) {
    return resolveMember((await this.deps.sharing.members()).members, wanted);
  }

  async #recipient(
    options: ShareMintOptions,
  ): Promise<{ target: RegistryShareMintRequest['member']; warning: string | undefined; label: string }> {
    if (options.member !== undefined)
      return {
        target: { kind: 'new', label: options.member.trim() },
        warning: undefined,
        label: options.member.trim(),
      };
    const found = await this.#member(options.to ?? '');
    return {
      target: { kind: 'existing', memberId: found.memberId },
      warning: existingMemberWarning(found.label),
      label: found.label,
    };
  }

  async #confirm(question: string, options: ConfirmedShareOptions): Promise<void> {
    if (options.yes === true) return;
    if (!this.deps.interactive) throw new Error('nobody to ask on this terminal — pass --yes to go ahead');
    const answer = await this.deps.prompt.ask(`${question} [y/N]`);
    if (!AFFIRMATIVE.test(answer.trim())) throw new Error('cancelled — nothing was changed');
  }

  #report(payload: unknown, options: ShareCommandOptions, human: () => string): void {
    this.deps.out.success(options.json === true ? JSON.stringify(payload, null, 2) : human());
  }
}
