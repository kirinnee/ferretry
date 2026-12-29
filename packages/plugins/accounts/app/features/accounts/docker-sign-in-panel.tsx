/**
 * "DOCKER SIGN-IN" (W3-3a2, owner ruling 22 Dec): the one switch that lets a ferret push and pull with a saved registry
 * login. It is OFF unless the owner turns it on here, it says the same-user limit in one plain line and that it is Linux
 * only for now, and on a machine that is not Linux the switch is disabled with that sentence (the daemon refuses a turn-on
 * there too).
 *
 * It shows what the daemon reads (never a guess): while it loads, nothing can be chosen. Turning it OFF is written at
 * once. Turning it ON is the loosening, so the daemon asks for the passkey first; where it has to wait for the owner all the same,
 * the switch stays off and the line below says so. A refused or failed change leaves the switch where it was and says so in fixed words, never an echo.
 */
import { daemonOfClient } from '@ferretry/app';
import { WaitsForYourOk } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { DOCKER_SIGN_IN_WORDS, type DockerSignInView } from '../../../contract/docker-sign-in.ts';
import { ACCOUNTS_FILE } from '../../lib/accounts-screen.ts';
import { switchFailureWords } from '../../lib/account-switch.ts';
import { type AccountsClient, putDockerSignIn, readDockerSignIn } from './accounts-api.ts';

const codeOf = (error: unknown): string | undefined =>
  error !== null && typeof error === 'object' ? (error as { readonly code?: string }).code : undefined;

/** What a failed change says: a held turn-on waits, a Mac is told so, anything else is the fixed words. */
export function dockerSignInFailure(error: unknown): { readonly held: boolean; readonly words: string } {
  const code = codeOf(error);
  if (code === 'held_for_owner') return { held: true, words: DOCKER_SIGN_IN_WORDS.waiting };
  if (code === 'linux_only') return { held: false, words: DOCKER_SIGN_IN_WORDS.refusedLinuxOnly };
  return { held: false, words: switchFailureWords(error) };
}

export function DockerSignInPanel({ client }: { readonly client: AccountsClient }): ReactNode {
  const [view, setView] = useState<DockerSignInView | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ readonly held: boolean; readonly words: string } | null>(null);
  /** Bumped once what waited in accounts.yaml is answered: the switch is read again. */
  const [answers, setAnswers] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `answers` is the moment to read again, not a value the read uses
  useEffect(() => {
    let live = true;
    readDockerSignIn(client).then(
      read => {
        if (live) setView(read);
      },
      () => {
        if (live) setNote({ held: false, words: 'Could not read docker sign-in.' });
      },
    );
    return () => {
      live = false;
    };
  }, [client, answers]);

  const choose = async (enabled: boolean): Promise<void> => {
    if (saving || view === null || !view.supported) return;
    setSaving(true);
    setNote(null);
    try {
      setView(await putDockerSignIn(client, enabled));
    } catch (cause) {
      setNote(dockerSignInFailure(cause));
    } finally {
      setSaving(false);
    }
  };

  const on = view?.enabled === true;
  const locked = view === null || saving || !view.supported;
  return (
    <section className="flex min-w-0 flex-col gap-2" data-accounts-docker-sign-in="">
      <h4 className="m-0 text-cell font-medium text-fg">{DOCKER_SIGN_IN_WORDS.title}</h4>
      <button
        aria-checked={on}
        aria-describedby="docker-sign-in-limit docker-sign-in-linux docker-sign-in-settings docker-sign-in-program docker-sign-in-time"
        className={`flex min-h-[44px] w-full items-center gap-3 border-0 bg-transparent p-0 text-left text-cell text-fg ${locked ? 'cursor-not-allowed opacity-60' : ''}`}
        data-accounts-docker-sign-in-switch=""
        disabled={locked}
        onClick={() => void choose(!on)}
        role="switch"
        type="button"
      >
        <span
          aria-hidden="true"
          className={`relative h-5 w-9 shrink-0 rounded-full border transition-colors ${on ? 'border-accent bg-accent' : 'border-border-strong bg-surface'}`}
        >
          <span
            className={`absolute top-1/2 h-3.5 w-3.5 -translate-y-1/2 rounded-full bg-fg transition-transform ${on ? 'translate-x-[18px]' : 'translate-x-[2px]'}`}
          />
        </span>
        <span>{on ? 'On' : 'Off'}</span>
      </button>
      <p className="m-0 text-meta text-muted" data-accounts-docker-sign-in-limit="" id="docker-sign-in-limit">
        {DOCKER_SIGN_IN_WORDS.limit}
      </p>
      <p className="m-0 text-meta text-muted" data-accounts-docker-sign-in-linux="" id="docker-sign-in-linux">
        {DOCKER_SIGN_IN_WORDS.linuxOnly}
      </p>
      <p
        className="m-0 min-w-0 break-words text-meta text-muted"
        data-accounts-docker-sign-in-program=""
        id="docker-sign-in-program"
      >
        {view === null
          ? null
          : view.program.found
            ? `${DOCKER_SIGN_IN_WORDS.usedLabel}: ${view.program.path}`
            : `${DOCKER_SIGN_IN_WORDS.usedLabel}: none. ${view.program.why}`}
      </p>
      <p className="m-0 text-meta text-muted" data-accounts-docker-sign-in-time="" id="docker-sign-in-time">
        {DOCKER_SIGN_IN_WORDS.stopsAfter}
      </p>
      <p className="m-0 text-meta text-muted" data-accounts-docker-sign-in-settings="" id="docker-sign-in-settings">
        {DOCKER_SIGN_IN_WORDS.addsSettings}
      </p>
      {note === null ? null : (
        <p
          className={note.held ? 'm-0 text-meta text-muted' : 'm-0 text-meta text-err'}
          data-accounts-docker-sign-in-note=""
          role={note.held ? 'status' : 'alert'}
        >
          {note.words}
        </p>
      )}
      <WaitsForYourOk
        daemon={daemonOfClient(client)}
        file={ACCOUNTS_FILE}
        onAnswered={() => {
          setNote(now => (now?.held === true ? null : now));
          setAnswers(count => count + 1);
        }}
      />
    </section>
  );
}
