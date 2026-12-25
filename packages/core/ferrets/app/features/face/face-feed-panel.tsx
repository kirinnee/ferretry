/**
 * The `face.feed` panel `face-feed` (piece 7, lane B): the ferret list as FIVE FACTS a face may be built from. It draws nothing.
 *
 * The app owns the slot and hands one prop, `feed`; this panel reads the same list the side list reads (`useFerretList`: Device
 * Sync, no request of its own) and who waits on the owner (`ferrets.needs-you`), and tells the feed per ferret: the real key, the
 * name, the state, when it entered it, the harness family word and its lead. NO TITLE, no status line, no folder, no branch, no
 * runtime name, no login and no ask text leaves this file: they are not read here. (The name is a typed word too; the app
 * alone decides whether it may pass, `publicName`.)
 */
import { type FaceFeedFerret, isFaceFeed, useAppHook, useFerretJustAsked } from '@ferretry/app';
import { useEffect, useMemo } from 'react';
import { FERRETS_NEEDS_YOU_HOOK, isFerretsNeedsYou, type ListedFerret } from '../../../contract/index.ts';
import type { LiveFerretsClient } from '../../lib/client.ts';
import { useFerretList } from '../list/use-ferret-list.ts';
import { useListDaemon } from '../list/use-list-daemon.ts';
import { useNeedsYou } from '../list/use-needs-you.ts';

type FaceState = FaceFeedFerret['state'];

/** One listed ferret as a face's feed row. `needing`: whether it waits on the person. */
function feedRow(ferret: ListedFerret, needing: boolean): FaceFeedFerret {
  const state: FaceState = needing
    ? 'needs-you'
    : ferret.waiting !== undefined
      ? 'waits'
      : ferret.state === 'working' || ferret.state === 'starting' || ferret.state === 'stopped'
        ? ferret.state
        : 'idle';
  const since = Date.parse(ferret.stateAt);
  return {
    key: ferret.id,
    name: ferret.name,
    state,
    since: Number.isFinite(since) ? since : Number.MAX_SAFE_INTEGER, // a fixed value (a new one at every draw would start the circle of feed.ts again); "in the future" reads as 0 minutes
    harness: ferret.runtime ?? '',
    ...(ferret.parent === undefined ? {} : { lead: ferret.parent }),
  };
}

export function FaceFeedPanel({ client, props }: { readonly client: LiveFerretsClient; readonly props: unknown }) {
  const feed = (props as { readonly feed?: unknown } | null)?.feed;
  const daemon = useListDaemon();
  const provided = useAppHook(daemon, FERRETS_NEEDS_YOU_HOOK);
  const needing = useNeedsYou(isFerretsNeedsYou(provided) ? provided : undefined);
  const wanted = useMemo(() => [...needing.keys()], [needing]);
  const { read } = useFerretList(client, wanted);
  const ferrets = read.kind === 'ready' ? read.ferrets : undefined;
  // The same answer the first page uses for a question a ferret asked in the last minute (no line yet), from the list read above: no second
  // list read. This panel is mounted only while a look is on, so the hook asks (every 5 s while the page is visible) only then.
  const justAsked = useFerretJustAsked(client, ferrets);
  useEffect(() => {
    if (!isFaceFeed(feed) || ferrets === undefined) return;
    feed.ferrets(ferrets.map(ferret => feedRow(ferret, needing.has(ferret.id))));
    feed.asks(new Map([...needing].map(([key, value]) => [key, value.count])));
  }, [feed, ferrets, needing]);
  useEffect(() => {
    if (isFaceFeed(feed)) feed.justAsked(justAsked);
  }, [feed, justAsked]);
  return null;
}
