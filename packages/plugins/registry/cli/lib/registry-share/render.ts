import {
  REGISTRY_SHARE_HISTORY_MAX,
  type RegistryMemberRegistryRemoved,
  type RegistryMemberKeyRemoved,
  type RegistryMemberList,
  type RegistryMemberRevoked,
  type RegistryMemberView,
  type RegistryShareList,
  type RegistryShareMintResponse,
  type RegistryShareView,
  type OwnedRegistry,
  shareLinkNotice,
} from '../../../contract/wire/index.ts';
import { QR_INDENT, qrColumns, qrFitsTerminal } from './qr.ts';

const INDENT = '  ';
const QR_PAD = ' '.repeat(QR_INDENT);

const plural = (count: number, singular: string): string => `${count} ${count === 1 ? singular : `${singular}s`}`;

/** The name a registry goes by in this list, or its id when this machine no longer has it. */
function registryNames(ids: readonly string[], registries: readonly OwnedRegistry[]): string {
  if (ids.length === 0) return 'no registries';
  return ids.map(id => registries.find(registry => registry.id === id)?.name ?? id).join(', ');
}

function usesText(share: RegistryShareView): string {
  if (share.uses.kind === 'single') return 'single use';
  // Sharing mode: every use is one person who made their own identity with it.
  return share.uses.cap === undefined
    ? `${share.used === 1 ? '1 person' : `${String(share.used)} people`} so far, no limit on people`
    : `${share.used} of ${share.uses.cap} people so far`;
}

/** The sentence for a share that may still be used, or how it ended. */
function stateText(share: RegistryShareView): string {
  if (share.state !== 'live') return share.state;
  return share.expiresAt === undefined ? 'live, no time limit' : `live until ${share.expiresAt}`;
}

/** `fy registry shares`: every share and how it stands. It has no field for a code and never shows one. */
export function renderShareList(list: RegistryShareList, registries: readonly OwnedRegistry[]): string {
  if (list.shares.length === 0)
    return 'No shares yet. Make one with: fy registry share <registry> --member <name> --expires 1h';
  return list.shares
    .map(share =>
      [
        `${share.shareId} · ${share.memberLabel} (${share.memberId}) · ${stateText(share)}`,
        `${INDENT}${registryNames(share.registryIds, registries)} · ${usesText(share)}`,
        ...(share.usedBy.length >= REGISTRY_SHARE_HISTORY_MAX
          ? [`${INDENT}… and ${String(share.used - share.usedBy.length)} earlier uses are not listed`]
          : []),
        ...share.usedBy.map(use => `${INDENT}used by ${use.clientName} (${use.keyId}) at ${use.at}`),
      ].join('\n'),
    )
    .join('\n\n');
}

function renderMember(member: RegistryMemberView, registries: readonly OwnedRegistry[]): string {
  const keys =
    member.keys.length === 0
      ? [`${INDENT}no browsers`]
      : member.keys.map(key => {
          const seen = key.lastSeenAt === undefined ? 'never seen' : `last seen ${key.lastSeenAt}`;
          const window =
            key.passkeyWindowEndsAt === undefined ? '' : ` · may register a passkey until ${key.passkeyWindowEndsAt}`;
          return `${INDENT}${key.clientName} (${key.keyId}) · joined ${key.joinedAt} · ${seen} · ${plural(key.passkeys, 'passkey')}${window}`;
        });
  return [
    `${member.label} (${member.memberId}) · since ${member.createdAt}`,
    ...(member.viaShareId === undefined ? [] : [`${INDENT}made by sharing link ${member.viaShareId}`]),
    `${INDENT}reads: ${registryNames(member.registryIds, registries)}`,
    ...keys,
  ].join('\n');
}

/** `fy member ls`. */
export function renderMemberList(list: RegistryMemberList, registries: readonly OwnedRegistry[]): string {
  if (list.members.length === 0)
    return 'Nobody has joined yet. Share a registry with: fy registry share <registry> --member <name> --expires 1h';
  return list.members.map(member => renderMember(member, registries)).join('\n\n');
}

export function renderShareEnded(share: RegistryShareView): string {
  return `Ended share ${share.shareId} for ${share.memberLabel}. Its code no longer works.`;
}

export function renderMemberRenamed(member: RegistryMemberView): string {
  return `${member.memberId} is now called ${member.label}.`;
}

export function renderMemberRevoked(label: string, revoked: RegistryMemberRevoked): string {
  return (
    `Removed ${label} (${revoked.memberId}): ${plural(revoked.keysRemoved, 'browser')} signed out, ` +
    `${plural(revoked.sharesEnded, 'share')} ended.`
  );
}

export function renderKeyRemoved(label: string, removed: RegistryMemberKeyRemoved): string {
  return `Removed browser ${removed.keyId} of ${label}. Their other browsers still work.`;
}

export function renderRegistryTaken(
  label: string,
  registryName: string,
  removed: RegistryMemberRegistryRemoved,
): string {
  return `${label} (${removed.memberId}) can no longer read ${registryName} (${removed.registryId}).`;
}

/** What opening a link lets the opener do, said when the owner shares to someone who already has access. */
export function existingMemberWarning(label: string): string {
  return `Whoever opens this link can read everything ${label} can read, on top of what you are sharing now.`;
}

export interface MintScreen {
  readonly mint: RegistryShareMintResponse;
  readonly registries: readonly OwnedRegistry[];
  /** The QR for the link, or nothing when it was not drawn. */
  readonly qr: string | undefined;
  readonly columns: number | undefined;
  readonly warning: string | undefined;
  readonly binaryName: string;
}

function qrBlock(qr: string, columns: number | undefined): string {
  if (columns !== undefined && !qrFitsTerminal(qr, columns)) {
    return `${QR_PAD}The QR needs ${qrColumns(qr) + QR_INDENT} columns and this window has ${columns}, so it is not drawn — a QR that wraps cannot be scanned. Widen the window, or send the link below.`;
  }
  return qr
    .split('\n')
    .map(line => `${QR_PAD}${line}`)
    .join('\n');
}

/**
 * The one screen that shows a share's link. The daemon keeps only the code's hash, so this is the only time it is
 * shown: nothing else here, and no later command, can print it again.
 */
export function renderMint(screen: MintScreen): string {
  const { mint } = screen;
  const share = mint.share;
  const relayed = shareLinkNotice(mint.link);
  return [
    `Share link for ${share.memberLabel}: ${registryNames(share.registryIds, screen.registries)}`,
    `${stateText(share)} · ${usesText(share)}`,
    ...(screen.warning === undefined ? [] : ['', `WARNING: ${screen.warning}`]),
    ...(screen.qr === undefined ? [] : ['', qrBlock(screen.qr, screen.columns)]),
    '',
    mint.link,
    ...(relayed === undefined ? [] : [relayed]),
    '',
    `This is the only time the link is shown. Lost it? End the share with \`${screen.binaryName} registry unshare ${share.shareId}\` and make a new one.`,
  ].join('\n');
}
