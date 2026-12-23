/**
 * "Needs you" on a computer's first page (`home.needs`): a GitHub account GitHub no longer accepts, one line each, with the way to sign in
 * again. The daemon raises a notice for it too, which Agenda draws; with Agenda OFF nobody drew it, so this place speaks only then and
 * reads nothing while Agenda is on.
 *
 * It reads the list the settings tab reads: on opening, when the computer or the tab comes back, and after the machine's asks changed (the
 * notice is one of them), at most once a minute. A device that may not read the accounts is told nothing here.
 */
import {
  DaemonCallError,
  daemonOfClient,
  daemonSettingsHref,
  isOfNow,
  NavIcon,
  NeedLine,
  useAnswersSince,
  useAppHook,
  useNeeds,
  useOptionalRouter,
} from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useRef, useState } from 'react';
import { type GitAccount, GitAccountListSchema } from '../../../contract/wire.ts';

/** Agenda is on when it provides this hook (the names are the whole agreement, as Asks' own view has it). */
const AGENDA = { hook: 'ferrets.needs-you', plugin: 'agenda' } as const;

/** The shortest time between two reads the machine's changes ask for. */
const SIGNED_OUT_MIN_MS = 60_000;

const refused = (reason: unknown): boolean =>
  reason instanceof DaemonCallError &&
  (reason.status === 401 ||
    reason.status === 403 ||
    reason.code.startsWith('grant_') ||
    reason.code === 'unlock_required');

interface Read {
  readonly accounts: readonly GitAccount[] | undefined;
  /** When the read that answered was sent (a refusal is an answer). */
  readonly leftAt: number | undefined;
  /** The newest read failed. */
  readonly failed: boolean;
}

const signedOut = (account: GitAccount): boolean => account.signedOut !== undefined || account.needsReconnect === true;

export function SignedOutPanel({ client }: { readonly client: PluginClient }) {
  const daemon = daemonOfClient(client);
  const wanted = useAppHook(daemon, AGENDA.hook, AGENDA.plugin) === undefined;
  const since = useAnswersSince();
  const router = useOptionalRouter();
  const [read, setRead] = useState<Read>({ accounts: undefined, leftAt: undefined, failed: false });
  /** When the newest read was sent; `undefined` once it failed. */
  const sentAt = useRef<number | undefined>(undefined);
  const again = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!wanted) return undefined;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let startedAt = 0;
    /** Only the newest read counts: an older one that lands late says what was so before. */
    let newest = 0;
    const load = async (): Promise<void> => {
      // A change that was heard is in this read too.
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      newest += 1;
      const turn = newest;
      const leftAt = Date.now();
      startedAt = leftAt;
      sentAt.current = leftAt;
      try {
        const accounts = await client
          .call('GET /v1/git-accounts', { quiet: true })
          .then(answer => GitAccountListSchema.parse(answer))
          .catch((reason: unknown) => {
            if (refused(reason)) return [];
            throw reason;
          });
        // Only an answer that is kept counts as read: this place may have been switched off while the read was out.
        if (live && turn === newest) setRead({ accounts, leftAt, failed: false });
      } catch {
        if (!live || turn !== newest) return;
        sentAt.current = undefined;
        setRead(before => ({ ...before, failed: true }));
      }
    };
    again.current = () => void load();
    void load();
    const stop = client.subscribe?.(AsksChangedV2, () => {
      timer ??= setTimeout(() => void load(), Math.max(1_000, startedAt + SIGNED_OUT_MIN_MS - Date.now()));
    });
    return () => {
      live = false;
      again.current = () => undefined;
      if (timer !== undefined) clearTimeout(timer);
      stop?.();
    };
  }, [client, wanted]);
  // The computer or the tab came back: what was asked for before that (or failed) is asked again, and a change already heard is kept.
  const opened = useRef(since);
  useEffect(() => {
    if (since !== opened.current && !isOfNow(sentAt.current, since)) again.current();
  }, [since]);
  const out = wanted ? (read.accounts ?? []).filter(signedOut) : [];
  useNeeds(
    'git-accounts.signed-out',
    !wanted
      ? 0
      : read.failed
        ? { failed: 'GitHub accounts', drawn: out.length }
        : read.accounts === undefined
          ? undefined
          : isOfNow(read.leftAt, since)
            ? out.length
            : { reading: true, drawn: out.length },
  );
  return (
    <>
      {out.map(account => (
        <NeedLine
          icon={<NavIcon name="key-round" />}
          key={account.id}
          title={`GitHub · ${account.login} is signed out`}
          tone="err"
          why="Ferrets cannot push or open pull requests with it."
        >
          <Button onClick={() => router?.navigate(daemonSettingsHref(daemon ?? 'this', 'git-accounts', 'accounts'))}>
            Sign in
          </Button>
        </NeedLine>
      ))}
    </>
  );
}

export const createSignedOutPanel = (client: PluginClient) =>
  function GitSignedOutPanel(_props: PanelProps) {
    return <SignedOutPanel client={client} />;
  };
