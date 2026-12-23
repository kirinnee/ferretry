/**
 * THE LOGINS STRIP in the shell's status area: ONE row, one compact chip per login — its short name, its status mark and ONE
 * plain thing ("62% left in 5 h", "needs sign-in", "no usage data"). What does not fit the row goes behind a "+N" button that opens a
 * list of the rest. One font (the shell's own, never monospace), no email, no codes. The words come from `login-glance.ts`.
 *
 * The chips that need the person (needs sign-in, at limit, running out) lead the row, so they are the last to fall into "+N".
 * Every chip stays in the DOM, so its width can be measured; the ones that do not fit are visually hidden, and the "+N" list draws them.
 */

import { daemonOfClient, daemonSettingsHref, useOptionalRouter } from '@ferretry/app';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LoginList, LoginView } from '../../contract/index.ts';
import { AccountStatus } from '../components/account-status.tsx';
import type { LoginsClient } from '../lib/client.ts';
import { attentionRank, chipNames, fitCount, type GlanceTone, loginGlance } from '../lib/login-glance.ts';
import { readLogins } from '../lib/logins-api.ts';
import { shownStatus } from '../lib/logins-view.ts';
import { cn } from '../ui.ts';

/** The gap between chips, in px: the same number logins.css draws. */
const GAP = 6;
/** Room kept for the "+N" button while measuring, in px. */
const MORE_WIDTH = 44;

interface Entry {
  readonly login: LoginView;
  readonly name: string;
  readonly text: string;
  readonly tone: GlanceTone;
  readonly detail: string;
}

const entriesOf = (logins: readonly LoginView[], now: number): readonly Entry[] => {
  const names = chipNames(logins);
  return logins
    .map((login, index): Entry => {
      const glance = loginGlance(login, now);
      return { login, name: names[index] ?? login.id, text: glance.text, tone: glance.tone, detail: glance.detail };
    })
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => attentionRank(a.entry.tone) - attentionRank(b.entry.tone) || a.index - b.index)
    .map(({ entry }) => entry);
};

/** A login that needs the person to sign it in: its chip leads to that machine's Settings › Logins (a title tooltip never shows on a phone). */
const needsSignIn = (entry: Entry): boolean => shownStatus(entry.login).word === 'needs_sign_in';

function Chip({
  entry,
  hidden,
  daemon,
}: {
  readonly entry: Entry;
  readonly hidden: boolean;
  readonly daemon: string | undefined;
}) {
  const router = useOptionalRouter();
  const to = needsSignIn(entry) && daemon !== undefined ? daemonSettingsHref(daemon, 'logins', 'logins') : undefined;
  const body = (
    <>
      <AccountStatus {...shownStatus(entry.login)} />
      <span className="fy-login-chip__name">{entry.name}</span>
      <span className="fy-login-chip__text">{entry.text}</span>
    </>
  );
  return (
    <li
      className="fy-login-chip"
      data-hidden={hidden ? '' : undefined}
      data-quota-login={entry.login.id}
      data-tone={entry.tone}
      title={`${entry.name}: ${entry.text}${entry.detail === '' ? '' : `\n${entry.detail}`}`}
    >
      {to === undefined ? (
        body
      ) : (
        <a
          aria-label={
            entry.login.store === 'environment'
              ? `${entry.name} needs a key — open Logins to see which`
              : `${entry.name} needs sign-in — open Logins to sign in`
          }
          className="fy-login-chip__link"
          data-quota-sign-in=""
          href={to}
          onClick={event => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            if (router === null) return;
            event.preventDefault();
            router.navigate(to);
          }}
        >
          {body}
        </a>
      )}
    </li>
  );
}

/** "+N": the chips that did not fit, one per line, opening upward (the strip sits at the bottom of the screen). */
function More({ entries, daemon }: { readonly entries: readonly Entry[]; readonly daemon: string | undefined }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event): void => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node))
        setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  return (
    <span className="fy-login-more" ref={root}>
      <button
        aria-expanded={open}
        className="fy-login-chip fy-login-more__button"
        data-quota-more=""
        onClick={() => setOpen(current => !current)}
        type="button"
      >
        {`+${String(entries.length)}`}
        <span className="sr-only"> more logins</span>
      </button>
      {open ? (
        <ul className="fy-login-more__list" data-quota-more-list="">
          {entries.map(entry => (
            <Chip daemon={daemon} entry={entry} hidden={false} key={entry.login.id} />
          ))}
        </ul>
      ) : null}
    </span>
  );
}

/** The strip for a list of logins already read. `now` is injected, so the reset times are output a test can pin. */
function LoginStrip({
  logins,
  daemon,
  now = Date.now(),
}: {
  readonly logins: readonly LoginView[];
  readonly daemon?: string | undefined;
  readonly now?: number;
}) {
  const entries = useMemo(() => entriesOf(logins, now), [logins, now]);
  const row = useRef<HTMLUListElement | null>(null);
  const [shown, setShown] = useState(entries.length);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `entries` is the re-measure trigger (the chips' words set their widths)
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null) return;
    const measure = (): void => {
      const widths = [...element.querySelectorAll<HTMLElement>(':scope > .fy-login-chip')].map(
        chip => chip.offsetWidth,
      );
      setShown(fitCount(widths, element.parentElement?.clientWidth ?? 0, GAP, MORE_WIDTH));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    if (element.parentElement !== null) observer.observe(element.parentElement);
    return () => observer.disconnect();
  }, [entries]);

  const count = Math.min(shown, entries.length);
  return (
    <div className={cn('fy-login-strip')} data-quota-readout="">
      <ul aria-label="Logins" className="fy-login-strip__row" ref={row}>
        {entries.map((entry, index) => (
          <Chip daemon={daemon} entry={entry} hidden={index >= count} key={entry.login.id} />
        ))}
      </ul>
      {count < entries.length ? <More daemon={daemon} entries={entries.slice(count)} /> : null}
    </div>
  );
}

export function QuotaReadout({ client, now }: { readonly client: LoginsClient; readonly now?: number }) {
  const [list, setList] = useState<LoginList | null>(null);
  useEffect(() => {
    let alive = true;
    readLogins(client).then(
      read => {
        if (alive) setList(read);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [client]);
  if (list === null) return null;
  if (list.logins.length === 0)
    return (
      <span className="text-meta text-muted" data-quota-readout="">
        No logins
      </span>
    );
  return <LoginStrip daemon={daemonOfClient(client)} logins={list.logins} {...(now === undefined ? {} : { now })} />;
}
