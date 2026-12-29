/**
 * A FERRET'S `gh pr merge` WAITS: its question is a merge, so what is pressed is Merge, on the card Pull requests draws (`reference:%merge`), and
 * a Yes beside it would be a second question about one thing. "No" stays: the ferret must hear it.
 *
 * THERE IS ALWAYS ONE OF THE TWO. Yes comes back whenever the card offers no Merge, whatever holds it (`onStands`), after {@link CARD_WAIT_MS} when
 * the card has said nothing, and where nothing can draw it. Once it stands it STAYS for that question, also when the card turns ready: "No" must
 * not slide into its place under a finger. And it does nothing for its first half second, for it comes up where "No" was.
 */
import { MERGE_QUESTION_KEY, pullMark } from '@ferretry/core-asks/contract/v2';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AskFull } from '../../../contract/index.ts';
import { RendererView, useRendererDraws } from '../../shell.ts';

const CARD_RENDERER = 'reference:%merge';
/** The one plugin whose card this is: another that offered the same would draw a button people trust. */
const CARD_FROM = 'pulls';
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
  ['checks-running', 'It then merges at once, without waiting for the checks, unless GitHub requires them.'],
  ['checks-failed', 'It then merges all the same, unless GitHub requires the failed check.'],
]);

/** What such a Yes says on its button. */
const MERGE_ANYWAY = 'Merge anyway';

/** The title Git accounts writes (`askOf`): who asks stands before these words. */
const WHO_ASKS = /^(\S.{0,79}?) wants to merge /u;

/** What the page says beside a card that shows the pull request: one line, and under Details Git accounts' own list, whole (its first line says no more than the list). */
export function mergeWordsBeside(
  title: string | undefined,
  why: string | undefined,
  stand?: string | undefined,
): { readonly line: string; readonly details: string; readonly yes?: string } | undefined {
  const who = WHO_ASKS.exec(title ?? '')?.[1];
  const list = why?.indexOf('\n- ') ?? -1;
  const does = YES_AND_CHECKS.get(stand ?? '');
  return who === undefined || why === undefined || list < 0
    ? undefined
    : {
        line: [`${who} wants to merge this. Your yes lets only this one merge through.`, does]
          .filter(Boolean)
          .join(' '),
        details: why.slice(list + 1),
        ...(does === undefined ? {} : { yes: MERGE_ANYWAY }),
      };
}

export interface MergeQuestion {
  readonly repo: string;
  readonly number: number;
}

type Asked = Pick<AskFull, 'why' | 'raiseKey'> & { readonly raiser?: string | undefined };

/**
 * The pull request a merge question is about; none for any other item, however its words look. The line only names it: it counts when the question's own key
 * is the key of that pull request, so what is shown and what is asked are one and the same.
 */
export function mergeQuestionOf(ask: Asked | undefined): MergeQuestion | undefined {
  if (ask?.raiser !== 'git-accounts' || ask.raiseKey?.startsWith(MERGE_QUESTION_KEY) !== true) return undefined;
  const [, repo, number] = PULL_LINE.exec(ask.why ?? '') ?? [];
  return repo === undefined || !ask.raiseKey.startsWith(`${MERGE_QUESTION_KEY}${pullMark(repo, Number(number))}`)
    ? undefined
    : { repo, number: Number(number) };
}

/** What the box gives to a page that draws its button (`onAct`, Pull requests). */
interface GivenAct {
  readonly does: 'merge' | 'look';
  readonly label: string;
  readonly held: boolean;
  readonly press: () => void;
}

/** The button that stands with the answers in place of the box's own. */
interface MergeAct {
  readonly label: string;
  readonly held: boolean;
  readonly press: () => void;
}

export function useMergeQuestion(
  daemon: string,
  ask: (Asked & { readonly id: string }) | undefined,
  open: boolean,
  /** The page draws the box's button with its answers; it is told when a merge that was pressed THERE is through, or when the box goes while that merge is on its way; never of one made elsewhere. */
  placed?: { readonly onMerged: () => void } | undefined,
): {
  /** Placed: stands while the box holds Yes, held until the box offers something, so "No" never changes its place. */
  readonly act?: MergeAct | undefined;
  readonly card?: ReactNode;
  /** The card offers the merge, so no Yes stands. */
  readonly holdsYes: boolean;
  /** Yes has only just come up. */
  readonly yesWaits: boolean;
  /** The card has not said yet what it offers, and Yes does not stand yet. */
  readonly reads: boolean;
  /** The card shows the pull request, read from GitHub: the page does not say it all again. */
  readonly tells: boolean;
  /** What the card says of the merge (`checks-running`, …). */
  readonly stand?: string | undefined;
} {
  const asked = open ? mergeQuestionOf(ask) : undefined;
  const repo = asked?.repo;
  const number = asked?.number;
  const draws = useRendererDraws(daemon, CARD_RENDERER, CARD_FROM);
  const of = ask?.id;
  // Each of one question: another one starts anew.
  const [offered, setOffered] = useState<string>();
  const [told, setTold] = useState<{ readonly of: string | undefined; readonly stand: string | undefined }>();
  const [yes, setYes] = useState<{ readonly of: string | undefined; readonly settled: boolean }>();
  const [given, setGiven] = useState<{ readonly of: string | undefined; readonly act: GivenAct | undefined }>();
  const pressed = useRef<string>(undefined);
  const merged = useRef(placed?.onMerged);
  merged.current = placed?.onMerged;
  const isPlaced = placed !== undefined;
  // The machine can say that the question is over before the box hears that its own merge is through, and the page then takes the box away: that press was the
  // answer all the same. Whether it ended with a yes is the machine's record to say, for whoever hears this.
  useEffect(
    () => () => {
      if (of === undefined || pressed.current !== of) return;
      pressed.current = undefined;
      merged.current?.();
    },
    [of],
  );
  const bringYes = useCallback(() => setYes(now => (now?.of === of ? now : { of, settled: false })), [of]);
  const value = useMemo(
    () => ({
      repo,
      number,
      onStands: (stands: boolean, tells?: boolean, stand?: string) => {
        setTold(tells === true ? { of, stand } : undefined);
        if (stand === 'merged' && pressed.current === of) {
          pressed.current = undefined;
          merged.current?.();
        }
        if (stands) setOffered(of);
        else bringYes();
      },
      ...(isPlaced
        ? {
            onAct: (act: GivenAct | undefined) => {
              // It can be pressed again: what was pressed came to nothing, and a merge from now on is not that press.
              if (act?.held === false) pressed.current = undefined;
              setGiven({ of, act });
            },
          }
        : {}),
    }),
    [repo, number, of, bringYes, isPlaced],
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
  if (!drawn) return { holdsYes: false, yesWaits: false, reads: false, tells: false };
  const offer = given?.of === of ? given?.act : undefined;
  // "Show the new version" stands also beside a Yes: without it nobody could look.
  const act: MergeAct | undefined =
    !isPlaced || (stands && offer?.does !== 'look')
      ? undefined
      : {
          label: offer === undefined || offer.label === 'Merge' ? `Merge ${repo}#${String(number)}` : offer.label,
          held: offer?.held !== false,
          press: () => {
            if (offer?.does === 'merge') pressed.current = of;
            offer?.press();
          },
        };
  return {
    act,
    card: <RendererView daemon={daemon} key={of} rendererKey={CARD_RENDERER} value={value} />,
    holdsYes: !stands,
    yesWaits,
    reads: waiting,
    tells: told !== undefined && told.of === of,
    stand: told?.of === of ? told?.stand : undefined,
  };
}
