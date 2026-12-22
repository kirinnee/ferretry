/**
 * THE ACCOUNTS APP HALF'S SHELL SEAM. Every name here is something today's PWA files took from a shared PWA module or
 * an old package that has NO HOME in 5.0 yet; each is a short copy or a typed stand-in, kept in this one file so the
 * app shell can replace them in one place (the pattern Access's app port keeps in its own seam).
 *
 *   - AccountsClient ......... protocol `IFyApiClient.request` ........ the plugin client's `call`, by route key
 *   - icons .................. lucide-react (not a 5.0 dependency) ... inline SVG of the same eight shapes
 *   - readDefaults ........... config-files-api `readConfigFile` ..... STAND-IN: Gate's config route is not a route a
 *                                                                        plugin client can call, so the defaults read
 *                                                                        as "cannot be shown here" (never as "none")
 *   - grantRefusalNotice ..... pwa/src/lib/grants.ts ................. STAND-IN: Gate's `grant_*` codes; one plain
 *                                                                        explanation, then the daemon's own sentence
 *                                                                        (Access's app port carries the full copy)
 *   - useAddKeyStepUp and the other bound asks  pwa/src/lib/store.tsx ... `passkeys.ts` (the shell's `usePasskeyAsk`)
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import type { DefaultsRead } from './lib/accounts-screen.ts';

/** The only client capability the app half's calls consume. */
export type AccountsClient = Pick<PluginClient, 'call'>;

/** The defaults, as this build can show them: never, so the screen says where to read them instead. */
export const readDefaults = async (_client: AccountsClient): Promise<DefaultsRead> => ({
  kind: 'unreadable',
  why: 'This app cannot show accounts.yaml yet: read it under Settings › Config files, or with `fy config`',
});

/** Gate's refusal codes are `grant_<refusal>` (`grantRefusalCode`); the app half does not consume Gate's contract. */
const GRANT_CODE = /^grant_[a-z_]+$/u;

/** A grant refusal (a 403, or a 503 when the daemon cannot read its grants) as words, or `null` for any other failure. */
export function grantRefusalNotice(
  error: unknown,
): { readonly detail: string; readonly guidance: { readonly explanation: string } } | null {
  if (error === null || typeof error !== 'object') return null;
  const failure = error as { readonly status?: unknown; readonly code?: unknown; readonly message?: unknown };
  if (typeof failure.code !== 'string' || !GRANT_CODE.test(failure.code)) return null;
  if (failure.status !== 403 && failure.status !== 503) return null;
  const detail = typeof failure.message === 'string' ? failure.message : '';
  return { detail, guidance: { explanation: 'This device’s access to this machine does not allow that.' } };
}

// ─── icons (lucide-react's shapes, inline) ────────────────────────────────────────────────────────────────────────

/** Every icon here is decorative: the control it sits in carries the words. */
type IconProps = { readonly size?: number; readonly className?: string; readonly 'aria-hidden'?: boolean | 'true' };

const icon =
  (paths: ReactNode) =>
  ({ size = 16, className }: IconProps) => (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      height={size}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      viewBox="0 0 24 24"
      width={size}
    >
      {paths}
    </svg>
  );

export const ArrowLeft = icon(
  <>
    <path d="m12 19-7-7 7-7" />
    <path d="M19 12H5" />
  </>,
);
export const ChevronRight = icon(<path d="m9 18 6-6-6-6" />);
export const Plus = icon(
  <>
    <path d="M5 12h14" />
    <path d="M12 5v14" />
  </>,
);
export const Trash2 = icon(
  <>
    <path d="M3 6h18" />
    <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
    <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    <line x1="10" x2="10" y1="11" y2="17" />
    <line x1="14" x2="14" y1="11" y2="17" />
  </>,
);
export const Check = icon(<path d="M20 6 9 17l-5-5" />);
export const Pencil = icon(
  <>
    <path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z" />
    <path d="m15 5 4 4" />
  </>,
);
export const X = icon(
  <>
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </>,
);

// ─── the passkey words ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What a bound passkey shows for a staged change, as STRUCTURE: the daemon's one plain line, its label/value rows, the
 * red warnings its structured flags give, and the amber cautions apart from them (today's `StepUpWords`). Nothing here
 * is split out of text, so a row can never land in the warnings (secrev-1320 L1). The passkey ceremony itself is
 * Access's, asked through the shell's one prompt (`passkeys.ts`); where nothing can ask, a change that widens
 * something is refused with today's no-passkey sentence and nothing is approved.
 */
export interface PasskeyWords {
  readonly does: string;
  readonly rows: readonly { readonly label: string; readonly value: string }[];
  readonly warnings: readonly string[];
  readonly cautions?: readonly string[];
}
export const Smartphone = icon(
  <>
    <rect height="20" rx="2" ry="2" width="14" x="5" y="2" />
    <path d="M12 18h.01" />
  </>,
);
export const TriangleAlert = icon(
  <>
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
    <path d="M12 9v4" />
    <path d="M12 17h.01" />
  </>,
);
export const ShieldCheck = icon(
  <>
    <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
    <path d="m9 12 2 2 4-4" />
  </>,
);

// ─── icons for kinds, favourites and archive (W3-1 part 2) ────────────────────────────────────────────────────────

export const Star = icon(
  <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z" />,
);
export const Archive = icon(
  <>
    <rect height="5" rx="1" width="20" x="2" y="3" />
    <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
    <path d="M10 12h4" />
  </>,
);
export const Globe = icon(
  <>
    <circle cx="12" cy="12" r="10" />
    <path d="M2 12h20" />
    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
  </>,
);
export const KeyRound = icon(
  <>
    <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />
    <circle cx="16.5" cy="7.5" fill="currentColor" r=".5" />
  </>,
);
export const Timer = icon(
  <>
    <path d="M10 2h4" />
    <path d="M12 14l3-3" />
    <circle cx="12" cy="14" r="8" />
  </>,
);
export const ListChecks = icon(
  <>
    <path d="m3 17 2 2 4-4" />
    <path d="m3 7 2 2 4-4" />
    <path d="M13 6h8" />
    <path d="M13 12h8" />
    <path d="M13 18h8" />
  </>,
);
export const StickyNote = icon(
  <>
    <path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9l7-7V5a2 2 0 0 0-2-2z" />
    <path d="M15 21v-5a1 1 0 0 1 1-1h5" />
  </>,
);
export const Search = icon(
  <>
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </>,
);
export const Github = icon(
  <>
    <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
    <path d="M9 18c-4.51 2-5-2-7-2" />
  </>,
);
