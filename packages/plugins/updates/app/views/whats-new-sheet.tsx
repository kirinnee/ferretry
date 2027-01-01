/**
 * "WHAT'S NEW" — the recent releases of the build the reader is running, newest first.
 *
 * One frame, two shapes: a bottom sheet on a phone and a centred dialog everywhere else, each modal with Escape,
 * focus-in, focus-back and a Tab trap from the app's one dialog hook. The body is the same in both.
 *
 * WRITTEN FOR SKIMMING: each release is a version, a date and (when this device has not seen it) a "New" chip, then
 * short groups — New, Fixed, Faster — of one-line changes. The commit scope is a small tag, the pull request a quiet
 * link. A dozen releases show at first; older ones are one tap away so the page never opens as a wall.
 *
 * Nothing here reads the network or storage: the releases and the set of new versions are handed in.
 */

import { BottomSheet, Badge, useDialogFocus, useScrimDismiss } from '@ferretry/app/ui';
import { Fragment, useId, useRef, useState } from 'react';
import { viewerMoment } from '@ferretry/app';
import { type ChangelogChange, type ChangelogRelease, releaseDateLabel } from '../lib/changelog.ts';
import type { PublicVersion } from '../lib/public-versions.ts';

const WHATS_NEW_TITLE = 'What’s new';
const WHATS_NEW_DESCRIPTION = 'The latest changes to Ferretry, newest first.';
const CLOSE_LABEL = 'Close what’s new';
/** How many releases show before "Show older versions". */
export const WHATS_NEW_FIRST_PAGE = 12;

export type WhatsNewPresentation = 'sheet' | 'dialog';

export interface WhatsNewSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly releases: readonly ChangelogRelease[];
  /** The public versions of a test build: they stand first, and the releases from before them behind "Show older versions". */
  readonly versions?: readonly PublicVersion[] | undefined;
  /** Versions this device has not viewed yet. */
  readonly fresh: ReadonlySet<string>;
  readonly presentation: WhatsNewPresentation;
}

const EXTERNAL = { target: '_blank', rel: 'noreferrer noopener' } as const;

/** `code` spans in a subject, rendered as code; everything else stays text. */
function Words({ text }: { readonly text: string }) {
  return (
    <>
      {text.split('`').map((part, index) =>
        index % 2 === 1 ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a split of one string, never reordered
          <code key={index} className="rounded-sm bg-surface-2 px-1 font-mono text-[0.92em]">
            {part}
          </code>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a split of one string, never reordered
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </>
  );
}

function Change({ change }: { readonly change: ChangelogChange }) {
  return (
    <li className="flex min-w-0 items-baseline gap-2 text-cell leading-base text-fg" data-whats-new-change="">
      {change.scope === undefined ? null : (
        <span
          className="shrink-0 rounded-sm border border-border-soft px-1.5 text-meta text-muted"
          data-whats-new-scope=""
        >
          {change.scope}
        </span>
      )}
      <span className="min-w-0 break-words">
        <Words text={change.text} />
        {change.pr === undefined ? null : (
          <>
            {' '}
            <a
              className="whitespace-nowrap text-meta text-faint underline"
              href={change.pr.url}
              aria-label={`Pull request ${String(change.pr.number)}`}
              {...EXTERNAL}
            >
              #{change.pr.number}
            </a>
          </>
        )}
      </span>
    </li>
  );
}

function ReleaseBlock({ release, fresh }: { readonly release: ChangelogRelease; readonly fresh: boolean }) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-2"
      data-whats-new-release={release.version}
    >
      <header className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 id={headingId} className="m-0 font-display text-row font-semibold text-fg">
          {release.version}
        </h3>
        <time className="text-meta text-faint" dateTime={release.date}>
          {releaseDateLabel(release.date)}
        </time>
        {fresh ? (
          <Badge tone="accent" data-whats-new-new="">
            New
          </Badge>
        ) : null}
      </header>
      {release.ownPage === true && release.releaseUrl !== undefined ? (
        <p className="m-0 text-cell text-fg">
          Too much for a list.{' '}
          <a className="underline" href={release.releaseUrl} {...EXTERNAL}>
            Read what is new in {release.version}
          </a>
        </p>
      ) : release.groups.length === 0 ? (
        <p className="m-0 text-cell text-muted">Behind-the-scenes fixes only.</p>
      ) : (
        release.groups.map(group => (
          <div key={group.kind} className="flex min-w-0 flex-col gap-1" data-whats-new-group={group.kind}>
            <h4 className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">{group.title}</h4>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {group.changes.map(change => (
                <Change key={`${change.scope ?? ''}|${change.text}`} change={change} />
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}

/** One public version: its number, when it came out, and the one line that says what it brought. */
function VersionBlock({ version, fresh }: { readonly version: PublicVersion; readonly fresh: boolean }) {
  return (
    <li className="flex min-w-0 flex-col gap-1" data-whats-new-version={version.number}>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <strong className="font-display text-row font-semibold text-fg">{version.number}</strong>
        {version.at === undefined ? null : (
          <time className="text-meta text-faint" dateTime={version.at}>
            {viewerMoment(version.at)}
          </time>
        )}
        {fresh ? (
          <Badge tone="accent" data-whats-new-new="">
            New
          </Badge>
        ) : null}
      </span>
      <span className="min-w-0 break-words text-cell leading-base text-fg">{version.title}</span>
    </li>
  );
}

function Body({ releases, versions = [], fresh }: Pick<WhatsNewSheetProps, 'releases' | 'versions' | 'fresh'>) {
  const [shown, setShown] = useState(versions.length === 0 ? WHATS_NEW_FIRST_PAGE : 0);
  const visible = releases.slice(0, shown);
  const newest = visible[0];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scroll-thin px-panel pb-4 pt-3" data-whats-new-body="">
      {versions.length === 0 ? null : (
        <ul className="m-0 mb-5 flex min-w-0 list-none flex-col gap-4 p-0" aria-label="Versions">
          {versions.map(version => (
            <VersionBlock key={version.number} version={version} fresh={fresh.has(version.number)} />
          ))}
        </ul>
      )}
      {releases.length === 0 ? (
        versions.length > 0 ? null : (
          <p className="m-0 text-cell text-muted" data-whats-new-empty="">
            This build has no release notes.
          </p>
        )
      ) : (
        <div className="flex min-w-0 flex-col gap-5">
          {visible.map(release => (
            <ReleaseBlock key={release.version} release={release} fresh={fresh.has(release.version)} />
          ))}
          {releases.length > visible.length ? (
            <button
              type="button"
              className="kt-btn min-h-[44px] w-full"
              data-whats-new-older=""
              onClick={() => setShown(count => count + WHATS_NEW_FIRST_PAGE)}
            >
              Show older versions
            </button>
          ) : null}
        </div>
      )}
      {newest?.releaseUrl === undefined ? null : (
        <a
          className="mt-4 inline-flex min-h-[44px] items-center gap-1 text-cell text-accent underline"
          href={newest.releaseUrl}
          data-whats-new-github=""
          {...EXTERNAL}
        >
          Full release on GitHub
        </a>
      )}
    </div>
  );
}

function Heading({ id }: { readonly id: string }) {
  return (
    <h2 id={id} className="m-0 min-w-0 truncate font-display text-title font-semibold tracking-display text-fg">
      {WHATS_NEW_TITLE}
    </h2>
  );
}

function CloseButton({ onClose }: { readonly onClose: () => void }) {
  return (
    <button
      type="button"
      aria-label={CLOSE_LABEL}
      className="kt-btn h-11 w-11 shrink-0 p-0"
      data-whats-new-close=""
      onClick={onClose}
    >
      ×
    </button>
  );
}

function WhatsNewDialog({ open, onClose, releases, versions, fresh }: WhatsNewSheetProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const { onKeyDown } = useDialogFocus(open, dialogRef, onClose);
  const scrim = useScrimDismiss(onClose);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-2"
      data-whats-new="dialog"
      role="presentation"
    >
      <button
        type="button"
        aria-label={CLOSE_LABEL}
        className="absolute inset-0 cursor-default"
        {...scrim}
        tabIndex={-1}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="kt-panel relative flex max-h-[min(86dvh,820px)] w-full max-w-xl flex-col overflow-hidden p-0 shadow-popover focus:outline-none"
      >
        <header className="flex min-w-0 items-start gap-sm border-b border-border-soft px-panel py-3">
          <div className="min-w-0 flex-1">
            <Heading id={titleId} />
            <p className="mb-0 mt-1 text-ui leading-base text-muted">{WHATS_NEW_DESCRIPTION}</p>
          </div>
          <CloseButton onClose={onClose} />
        </header>
        <Body releases={releases} versions={versions} fresh={fresh} />
      </div>
    </div>
  );
}

function WhatsNewBottomSheet({ open, onClose, releases, versions, fresh }: WhatsNewSheetProps) {
  const titleId = useId();
  return (
    <BottomSheet
      id="whats-new"
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      closeLabel={CLOSE_LABEL}
      panelClassName="kt-details bg-surface"
      maxHeight="min(90dvh, calc(var(--app-h, 100dvh) - var(--gap-xs)))"
      zIndexClass="z-50"
    >
      <header
        className="flex min-w-0 shrink-0 items-start gap-sm border-b border-border-soft px-panel pb-row-y"
        data-whats-new="sheet"
      >
        <div className="min-w-0 flex-1">
          <Heading id={titleId} />
          <p className="mb-0 mt-1 text-ui leading-base text-muted">{WHATS_NEW_DESCRIPTION}</p>
        </div>
        <CloseButton onClose={onClose} />
      </header>
      {open ? <Body releases={releases} versions={versions} fresh={fresh} /> : null}
    </BottomSheet>
  );
}

/** What's new, in a sheet on a phone and a dialog elsewhere. */
export function WhatsNewSheet(props: WhatsNewSheetProps) {
  return props.presentation === 'sheet' ? <WhatsNewBottomSheet {...props} /> : <WhatsNewDialog {...props} />;
}
