/**
 * The `face.feed` panel `face-feed` of Asks (piece 7, lane B): HOW MANY things wait on the person, and whether something real asks.
 * It draws nothing. The numbers come from the machine's own summary (`useQuestionCount`): no title, no word of any ask, nobody's
 * name. `others` are the asks that are not questions (a prompt a ferret stopped at, a permission, a code, a sign-in): while one
 * waits, the app hides the face until it is answered, and the question is answered in our own windows.
 */
import { isFaceFeed } from '@ferretry/app';
import { useEffect } from 'react';
import { useQuestionCount } from '../home/use-question-count.ts';

export function FaceFeedPanel({ daemon, props }: { readonly daemon: string | undefined; readonly props: unknown }) {
  const feed = (props as { readonly feed?: unknown } | null)?.feed;
  const count = useQuestionCount(daemon, daemon !== undefined && isFaceFeed(feed));
  const ready = count.status === 'ready';
  const failed = count.status === 'failed';
  const total = ready ? count.questions + count.others + count.oneOffs : 0;
  const real = ready ? count.others : 0;
  // Only an ANSWER changes what the app says. While the summary is being read again the last answer stands; when it failed the count is
  // "not known" (never "nothing"), and the last "something real asks" stays until there is an answer.
  useEffect(() => {
    if (!isFaceFeed(feed)) return;
    if (ready) {
      feed.needsYou(total);
      feed.realAsk(real > 0);
    } else if (failed) feed.needsYou(undefined);
  }, [feed, ready, failed, total, real]);
  useEffect(
    () => () => {
      if (!isFaceFeed(feed)) return;
      feed.needsYou(undefined);
      feed.realAsk(false);
    },
    [feed],
  );
  return null;
}
