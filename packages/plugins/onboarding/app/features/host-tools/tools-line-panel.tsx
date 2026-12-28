/**
 * "Needs you" on a computer's first page (`home.needs`): while tmux is missing, ONE line that says no ferret can start yet, with one
 * button to Settings, Computer tools. Whoever left the setup early, or never opened it, is offered the same thing there later.
 *
 * It reads `GET /v1/onboarding/tools` ONCE when the page opens and again when the computer or the tab comes back (`useAnswersSince`),
 * and nothing else: no timer, no listening for changes, so a tmux installed in the meantime is seen when the person next comes to the
 * page. A daemon that does not know the route, and a device that may not read it, are told nothing here (no line, and a sure "none").
 */
import {
  DaemonCallError,
  daemonOfClient,
  daemonSettingsHref,
  isOfNow,
  NavIcon,
  NeedLine,
  useAnswersSince,
  useNeeds,
  useOptionalRouter,
} from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useRef, useState } from 'react';
import { toolsLine } from '@ferretry/std';

/** An answer that means "nothing to say here": an older daemon without the route, or a device that may not read it. */
const nothingToSay = (reason: unknown): boolean =>
  reason instanceof DaemonCallError &&
  (reason.status === 404 ||
    reason.status === 401 ||
    reason.status === 403 ||
    reason.code.startsWith('grant_') ||
    reason.code === 'unlock_required');

interface Read {
  /** What the computer said; `null` when it had nothing to say (see {@link nothingToSay}). */
  readonly answer: unknown;
  readonly answered: boolean;
  /** When the read that answered was sent. */
  readonly leftAt: number | undefined;
  /** The newest read failed. */
  readonly failed: boolean;
}

export function ToolsLinePanel({ client }: { readonly client: PluginClient }) {
  const daemon = daemonOfClient(client);
  const since = useAnswersSince();
  const router = useOptionalRouter();
  const [read, setRead] = useState<Read>({ answer: null, answered: false, leftAt: undefined, failed: false });
  /** When the newest read was sent; `undefined` once it failed. */
  const sentAt = useRef<number | undefined>(undefined);
  const again = useRef<() => void>(() => undefined);
  useEffect(() => {
    let live = true;
    /** Only the newest read counts: an older one that lands late says what was so before. */
    let newest = 0;
    const load = async (): Promise<void> => {
      newest += 1;
      const turn = newest;
      const leftAt = Date.now();
      sentAt.current = leftAt;
      try {
        const answer = await client.call('GET /v1/onboarding/tools', { quiet: true }).catch((reason: unknown) => {
          if (nothingToSay(reason)) return null;
          throw reason;
        });
        if (live && turn === newest) setRead({ answer, answered: true, leftAt, failed: false });
      } catch {
        if (!live || turn !== newest) return;
        sentAt.current = undefined;
        setRead(before => ({ ...before, failed: true }));
      }
    };
    again.current = () => void load();
    void load();
    return () => {
      live = false;
      again.current = () => undefined;
    };
  }, [client]);
  // The computer or the tab came back: what was asked before that (or failed) is asked again.
  const opened = useRef(since);
  useEffect(() => {
    if (since !== opened.current && !isOfNow(sentAt.current, since)) again.current();
  }, [since]);
  const line = read.answered ? toolsLine(read.answer) : undefined;
  const drawn = line === undefined ? 0 : 1;
  useNeeds(
    'onboarding.tools-line',
    read.failed
      ? { failed: 'Computer tools', drawn }
      : !read.answered
        ? undefined
        : isOfNow(read.leftAt, since)
          ? drawn
          : { reading: true, drawn },
  );
  if (line === undefined) return null;
  return (
    <NeedLine icon={<NavIcon name="download" />} title={line.title} tone="err" why={line.why}>
      <Button onClick={() => router?.navigate(daemonSettingsHref(daemon ?? 'this', 'onboarding', 'tools'))}>
        Install
      </Button>
    </NeedLine>
  );
}

export const createToolsLinePanel = (client: PluginClient) =>
  function ToolsLineHomePanel(_props: PanelProps) {
    return <ToolsLinePanel client={client} />;
  };
