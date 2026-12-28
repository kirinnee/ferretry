/**
 * A FERRET'S `gh pr merge` WAITS: its question is a merge, so what is pressed is Merge, on the card Pull requests draws (`reference:%merge`), and
 * a Yes beside it would be a second question about one thing. "No" stays: the ferret must hear it.
 *
 * THERE IS ALWAYS ONE OF THE TWO. Yes comes back whenever the card offers no Merge, whatever holds it (`onStands`), after {@link CARD_WAIT_MS} when
 * the card has said nothing, and where nothing can draw it. Once it stands it STAYS for that question, also when the card turns ready: "No" must
 * not slide into its place under a finger. And it does nothing for its first half second, for it comes up where "No" was.
 */
import { MERGE_QUESTION_KEY } from '@ferretry/core-asks/contract/v2';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import type { AskFull } from '../../../contract/index.ts';
import { RendererView, useRendererDraws } from '../../shell.ts';

const CARD_RENDERER = 'reference:%merge';
/** How long the card may take to say what it offers before Yes stands beside it. */
export const CARD_WAIT_MS = 4_000;
/** How long a Yes that has just come up does nothing. */
export const YES_SETTLE_MS = 500;
/** The line Git accounts writes of the pull request (`merge-consent/resolver.ts`, `askOf`). A title stands in quotes on lines of its own. */
const PULL_LINE = /^- Pull request: ([^\s/]+\/[^\s#]+)#([1-9][0-9]{0,8})$/mu;

/**
 * What a Yes does while the card says this of the checks. It is sent at once: never kept until they are green (`--auto`), never past what GitHub
 * requires (`--admin`); `gh-runner.ts` refuses both.
 */
const YES_AND_CHECKS: ReadonlyMap<string, string> = new Map([
  ['checks-running', 'Yes does not wait for the checks: it merges now, unless GitHub requires them.'],
  ['checks-failed', 'Yes merges now all the same, unless GitHub requires the failed check.'],
]);

/** The title Git accounts writes (`askOf`): who asks stands before these words. */
const WHO_ASKS = /^(\S.{0,79}?) wants to merge /u;

/** What the page says beside a card that shows the pull request: one line, and under Details Git accounts' own list, whole (its first line says no more than the list). */
export function mergeWordsBeside(
  title: string | undefined,
  why: string | undefined,
  stand?: string | undefined,
): { readonly line: string; readonly details: string } | undefined {
  const who = WHO_ASKS.exec(title ?? '')?.[1];
  const list = why?.indexOf('\n- ') ?? -1;
  return who === undefined || why === undefined || list < 0
    ? undefined
    : {
        line: [`${who} wants to merge this. Only this one merge goes through.`, YES_AND_CHECKS.get(stand ?? '')]
          .filter(Boolean)
          .join(' '),
        details: why.slice(list + 1),
      };
}

export interface MergeQuestion {
  readonly repo: string;
  readonly number: number;
}

type Asked = Pick<AskFull, 'why' | 'raiseKey'> & { readonly raiser?: string | undefined };

/** The pull request a merge question is about; none for any other item, however its words look. */
export function mergeQuestionOf(ask: Asked | undefined): MergeQuestion | undefined {
  if (ask?.raiser !== 'git-accounts' || ask.raiseKey?.startsWith(MERGE_QUESTION_KEY) !== true) return undefined;
  const [, repo, number] = PULL_LINE.exec(ask.why ?? '') ?? [];
  return repo === undefined ? undefined : { repo, number: Number(number) };
}

export function useMergeQuestion(
  daemon: string,
  ask: (Asked & { readonly id: string }) | undefined,
  open: boolean,
): {
  readonly card?: ReactNode;
  /** The card offers the merge, so no Yes stands. */
  readonly holdsYes: boolean;
  /** Yes has only just come up. */
  readonly yesWaits: boolean;
  /** The card shows the pull request, read from GitHub: the page does not say it all again. */
  readonly tells: boolean;
  /** What the card says of the merge (`checks-running`, …). */
  readonly stand?: string | undefined;
} {
  const asked = open ? mergeQuestionOf(ask) : undefined;
  const repo = asked?.repo;
  const number = asked?.number;
  const draws = useRendererDraws(daemon, CARD_RENDERER);
  const of = ask?.id;
  // Each of one question: another one starts anew.
  const [offered, setOffered] = useState<string>();
  const [told, setTold] = useState<{ readonly of: string | undefined; readonly stand: string | undefined }>();
  const [yes, setYes] = useState<{ readonly of: string | undefined; readonly settled: boolean }>();
  const bringYes = useCallback(() => setYes(now => (now?.of === of ? now : { of, settled: false })), [of]);
  const value = useMemo(
    () => ({
      repo,
      number,
      onStands: (stands: boolean, tells?: boolean, stand?: string) => {
        setTold(tells === true ? { of, stand } : undefined);
        if (stands) setOffered(of);
        else bringYes();
      },
    }),
    [repo, number, of, bringYes],
  );
  const drawn = repo !== undefined && draws;
  const stands = yes !== undefined && yes.of === of;
  const waiting = drawn && !stands && offered !== of;
  useEffect(() => {
    if (!waiting) return undefined;
    const late = setTimeout(bringYes, CARD_WAIT_MS);
    return () => clearTimeout(late);
  }, [waiting, bringYes]);
  const yesWaits = drawn && stands && !yes.settled;
  useEffect(() => {
    if (!yesWaits) return undefined;
    const settled = setTimeout(() => setYes({ of, settled: true }), YES_SETTLE_MS);
    return () => clearTimeout(settled);
  }, [yesWaits, of]);
  if (!drawn) return { holdsYes: false, yesWaits: false, tells: false };
  return {
    card: <RendererView daemon={daemon} key={of} rendererKey={CARD_RENDERER} value={value} />,
    holdsYes: !stands,
    yesWaits,
    tells: told !== undefined && told.of === of,
    stand: told?.of === of ? told?.stand : undefined,
  };
}
