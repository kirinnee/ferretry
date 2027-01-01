/**
 * Settings › This machine › Model list: whether the signed model feed is followed, when it was last read, how old it
 * is, why a read was refused, and the Refresh button. The words are the daemon's (`status.sentence`), so a terminal's
 * `fy feed status` and this page cannot disagree.
 */
import { Badge, Button, keptFirst, SettingGroup, SettingRow, viewerTime } from '@ferretry/app';
import { Loading, useChangeAuthority } from '@ferretry/app/ui';
import type { AppComponent, PluginClient, SettingsProps } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useState } from 'react';
import { type FeedView, FeedViewSchema } from '../../contract/index.ts';
import { ageWords, feedBadge, problemSentence, refreshAll } from '../lib/refresh.ts';

export const createSettings = (client: PluginClient): AppComponent<SettingsProps> =>
  function FeedSettings() {
    const authority = useChangeAuthority(client);
    const mayConfigure = authority?.kind === 'open' || authority?.kind === 'step-up';
    const [view, setView] = useState<FeedView | null>(null);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    useEffect(() => {
      let live = true;
      const show = (next: FeedView): void => {
        if (live) setView(next);
      };
      keptFirst(client, async from => FeedViewSchema.parse(await from.call('GET /v1/feed')), show).then(
        show,
        cause => {
          if (live) setNote(cause instanceof Error ? cause.message : 'The model feed could not be read.');
        },
      );
      return () => {
        live = false;
      };
    }, []);
    const refresh = useCallback(async () => {
      setBusy(true);
      setNote(null);
      try {
        setView((await refreshAll(client, mayConfigure)).view);
      } catch (cause) {
        setNote(cause instanceof Error ? cause.message : 'Refresh did not work.');
      } finally {
        setBusy(false);
      }
    }, [mayConfigure]);
    if (view === null)
      return note === null ? <Loading kind="page" label="Reading the model feed…" /> : <p role="status">{note}</p>;
    return <FeedPanel view={view} busy={busy} note={note} nowMs={Date.now()} onRefresh={() => void refresh()} />;
  };

export interface FeedPanelProps {
  readonly view: FeedView;
  readonly busy: boolean;
  readonly note: string | null;
  readonly nowMs: number;
  readonly onRefresh: () => void;
}

/** The panel, drawn from the daemon's own view. */
export function FeedPanel({ view, busy, note, nowMs, onRefresh }: FeedPanelProps) {
  const badge = feedBadge(view);
  const { status } = view;
  const problem = problemSentence(view);
  const read = status.readAt;
  return (
    <section
      aria-label="Model list"
      className="flex min-w-0 flex-col [&_[data-setting-hint]]:overflow-visible [&_[data-setting-hint]]:whitespace-normal [&_[data-setting-hint]]:[text-overflow:clip]"
    >
      <SettingGroup label="Model list">
        <SettingRow
          name="Status"
          hint={status.sentence}
          control={() => <Badge tone={badge.tone}>{badge.text}</Badge>}
        />
        <SettingRow
          name="Last read"
          hint={read === undefined ? 'Not read yet' : viewerTime(read)}
          control={() => (
            <span className="text-ui text-fg">{read === undefined ? '—' : ageWords(Date.parse(read), nowMs)}</span>
          )}
        />
        <SettingRow
          name="Model ids"
          hint="Seen on each provider's own list. They show as New, not reviewed in a picker and are never a default."
          control={() => <span className="text-ui font-semibold text-fg">{status.modelCount}</span>}
        />
        {problem === undefined ? null : <SettingRow name="Last read refused" hint={problem} />}
        <SettingRow
          name="Refresh now"
          hint="Reads the feed again, then the model list of each login you may refresh."
          wide
          control={() => (
            <span className="flex min-w-0 max-w-full max-md:w-full max-md:[&>button]:w-full">
              <Button variant="primary" disabled={busy} onClick={onRefresh}>
                {busy ? 'Refreshing…' : 'Refresh'}
              </Button>
            </span>
          )}
        />
      </SettingGroup>
      {note === null ? null : (
        <p className="m-0 px-1 text-ui text-fg" role="status">
          {note}
        </p>
      )}
    </section>
  );
}
