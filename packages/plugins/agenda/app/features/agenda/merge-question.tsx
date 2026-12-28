/**
 * A FERRET'S `gh pr merge` WAITS: its question is a merge, so what is pressed is Merge, on the card Pull requests draws (`reference:%merge`), and
 * a Yes beside it would be a second question about one thing. "No" stays: the ferret must hear it.
 *
 * YES COMES BACK WHERE THE CARD CANNOT SPEAK: a machine without Pull requests, a repository its pages cannot read, a merge queue. The card
 * says so itself (`onStands`), and until it has, neither can be pressed.
 */
import { MERGE_QUESTION_KEY } from '@ferretry/core-asks/contract/v2';
import { type ReactNode, useMemo, useState } from 'react';
import type { AskFull } from '../../../contract/index.ts';
import { RendererView, useRendererDraws } from '../../shell.ts';

const CARD_RENDERER = 'reference:%merge';
/** The line Git accounts writes of the pull request (`merge-consent/resolver.ts`, `askOf`). A title stands in quotes on lines of its own. */
const PULL_LINE = /^- Pull request: ([^\s/]+\/[^\s#]+)#([1-9][0-9]{0,8})$/mu;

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
): { readonly card?: ReactNode; readonly holdsYes: boolean } {
  const asked = open ? mergeQuestionOf(ask) : undefined;
  const repo = asked?.repo;
  const number = asked?.number;
  const draws = useRendererDraws(daemon, CARD_RENDERER);
  // Of one question: another one starts unknown again.
  const [said, setSaid] = useState<{ readonly of: string | undefined; readonly stands: boolean }>();
  const of = ask?.id;
  const value = useMemo(
    () => ({ repo, number, onStands: (stands: boolean) => setSaid({ of, stands }) }),
    [repo, number, of],
  );
  if (repo === undefined || !draws) return { holdsYes: false };
  return {
    card: <RendererView daemon={daemon} key={of} rendererKey={CARD_RENDERER} value={value} />,
    holdsYes: !(said !== undefined && said.of === of && !said.stands),
  };
}
