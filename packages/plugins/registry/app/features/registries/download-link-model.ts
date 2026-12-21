/** Words and choices for a frozen item shared as a link; invitations remain a separate act. */
import { DaemonCallError } from '@ferretry/app';
import { formatWhen } from './registry-sharing-model.ts';
import {
  ONE_TIME_LINK_EXPIRIES,
  PUBLIC_LINK_EXPIRIES,
  REGISTRY_LINK_INSTALL_CAP_MAX,
  type CreateRegistryLinkRequest,
  type OwnedRegistryLink,
  type RegistryLinkExpiry,
  type RegistryLinkKind,
  type RegistryLinkPreview,
  type RegistryLinkPreviewRequest,
} from '../../../contract/wire/index.ts';

export interface DownloadLinkDraft {
  readonly kind: RegistryLinkKind;
  readonly expires: RegistryLinkExpiry;
  readonly cap: string;
}

export const firstLinkDraft = (): DownloadLinkDraft => ({ kind: 'one-time', expires: '1d', cap: '' });
export const linkAudience = (kind: RegistryLinkKind): string =>
  kind === 'one-time' ? 'Opens once' : 'Anyone with the link';
export const COPY_STAYS = 'Ending a link stops new opens. Copies already opened stay with the people who have them.';
export const SHOWN_ONCE =
  'This address is shown only here. Copy or share it before closing; afterwards, make a new link.';
export const ONCE_READER = 'The first person who opens it uses it up. That can be anyone who gets the link.';
export const PUBLIC_READER = 'Anyone who gets the link can read this copy and pass the link on.';
export const NEVER_WARNING =
  'This link has no end. Anyone who gets it can keep opening it until you end it or it reaches its maximum opens.';

export const expiryWords: Readonly<Record<RegistryLinkExpiry, string>> = {
  '15m': '15 minutes',
  '1h': '1 hour',
  '3h': '3 hours',
  '8h': '8 hours',
  '1d': '1 day',
  '7d': '7 days',
  '30d': '30 days',
  never: 'Never ends',
};
export const linkExpiries = (kind: RegistryLinkKind): readonly RegistryLinkExpiry[] =>
  kind === 'one-time' ? ONE_TIME_LINK_EXPIRIES : PUBLIC_LINK_EXPIRIES;

export function changeAudience(draft: DownloadLinkDraft, kind: RegistryLinkKind): DownloadLinkDraft {
  return { kind, expires: kind === 'one-time' ? '1d' : '7d', cap: draft.cap };
}

export function capProblem(draft: DownloadLinkDraft): string | null {
  if (draft.kind === 'one-time' || draft.cap.trim() === '') return null;
  if (!/^\d+$/u.test(draft.cap.trim()) || Number(draft.cap) < 1 || Number(draft.cap) > REGISTRY_LINK_INSTALL_CAP_MAX)
    return 'Choose a whole number from 1 to 10,000, or leave it empty for no cap.';
  return null;
}

/** The digest is exactly the preview's, including for a kept version; a changed source must be previewed again. */
export function downloadLinkRequest(
  selection: RegistryLinkPreviewRequest,
  preview: RegistryLinkPreview,
  draft: DownloadLinkDraft,
): CreateRegistryLinkRequest {
  return {
    item: { ...selection, digest: preview.digest },
    kind: draft.kind,
    expires: draft.expires,
    ...(draft.kind === 'public' && draft.cap.trim() !== '' ? { installCap: Number(draft.cap) } : {}),
  };
}

export function linkState(link: OwnedRegistryLink, now: number): OwnedRegistryLink['state'] {
  return link.state === 'live' && link.expiresAt !== undefined && Date.parse(link.expiresAt) <= now
    ? 'expired'
    : link.state;
}

export function linkEnd(expiresAt: string | undefined): string {
  return expiresAt === undefined ? 'No end' : `Ends ${formatWhen(expiresAt, { time: true })}`;
}

export function linkWhenEnded(link: OwnedRegistryLink): string | null {
  if (link.endedAt === undefined) return null;
  return `${link.state === 'used' ? 'Used' : 'Ended'} ${formatWhen(link.endedAt, { time: true })}`;
}

const REFUSALS: Readonly<Record<string, string>> = {
  link_store_unavailable: 'The link store is unavailable. Try again later.',
  changed_since_preview: 'This copy changed. Preview it again before sharing.',
  item_source_changed: 'This item changed since it was published. Publish an update, then share that version.',
  link_too_big: 'This copy is too large for a link. Export it as a file instead.',
  links_full: 'There are too many live links. End a link, then try again.',
  link_unknown: 'This link is gone. Refresh the list.',
  link_not_live: 'This link has ended. Make a new one.',
  link_not_public: 'An Opens once address is shown only when it is made. Make a new link.',
  source_refused: 'This source cannot be shared as it is. Check its publishing review, then try again.',
  source_ambiguous: 'More than one item matches. Share an exact published version from its registry.',
  version_retired: 'This version was retired. Choose a version that is still offered.',
  signing_unavailable: 'This machine cannot sign or end this link right now. Check its identity and try again.',
};

/** Never display an exception's message: an address or credential can occur in a transport failure. */
export function downloadLinkFailure(error: unknown): string {
  return error instanceof DaemonCallError
    ? (REFUSALS[error.code] ?? 'The machine could not complete this request. Try again.')
    : 'The machine could not be reached. Reconnect, then try again.';
}
