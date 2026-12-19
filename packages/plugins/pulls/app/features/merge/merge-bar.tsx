/**
 * THE MERGE BAR (owner, Q4): merge this pull request from Ferretry, as the project's connected GitHub account. A method
 * (the last one used for this repository is remembered), one button that says who it merges as, and what GitHub answered.
 * Sending is shown as sending; "merged" appears only when GitHub says so. A rule the account cannot meet ("needs another
 * reviewer", a failing required check) is shown in words, never hidden behind a button that does nothing.
 * Where the branch has GitHub's merge queue the same button joins the queue, and the queue spot shows.
 * When the project's repo order holds the pull request back (an earlier repo's PR of the same card is still open) the bar
 * says which one and asks before it merges anyway: the person may, a ferret may not.
 */
import { Button, SelectBox, Spinner, useHeldLoading } from '@ferretry/app/ui';
import { Check, GitMerge, ListOrdered, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { MergeMethod, MergeState, PosterAnswer, PullDetail } from '../../../contract/index.ts';
import { MERGE_METHODS } from '../../../contract/index.ts';
import { type PullAddress, type PullsClient, readPoster } from '../compose/api.ts';
import {
  canOfferMerge,
  MERGED_WORDS,
  METHOD_WORDS,
  modeOf,
  ORDER_ANYWAY_QUEUE_WORDS,
  ORDER_ANYWAY_WORDS,
  ORDER_ASK_WORDS,
  ORDER_CANCEL_WORDS,
  orderOf,
  NEEDS_REVIEWER_DETAIL,
  NEEDS_REVIEWER_WORDS,
  QUEUE_BUTTON_WORDS,
  QUEUED_WORDS,
  queueSpotWords,
  rememberedMethod,
  rememberMethod,
  SENDING_WORDS,
  UNKNOWN_WORDS,
} from './merge-model.ts';
import { readMergeState } from './api.ts';
import { useMerge } from './use-merge.ts';

export function MergeBar({
  client,
  address,
  pull,
  onChanged,
}: {
  readonly client: PullsClient;
  readonly address: PullAddress;
  readonly pull: Pick<PullDetail, 'state' | 'draft' | 'headSha' | 'review' | 'ci'>;
  readonly onChanged: () => void;
}) {
  const repo = `${address.owner}/${address.name}`;
  const [method, setMethod] = useState<MergeMethod>(() => rememberedMethod(repo));
  const [poster, setPoster] = useState<PosterAnswer | null | undefined>(undefined);
  const [again, setAgain] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is read nowhere inside, on purpose: it asks for another read.
  useEffect(() => {
    let live = true;
    readPoster(client, address).then(
      answer => live && setPoster(answer),
      () => live && setPoster(null),
    );
    return () => {
      live = false;
    };
  }, [client, address, again]);
  // What GitHub says about the branch: a queue, a spot in it, a review this account cannot give. `null`: it could not be read,
  // and the bar is the plain merge it always was.
  const [mergeState, setMergeState] = useState<MergeState | null | undefined>(undefined);
  const [stateAgain, setStateAgain] = useState(0);
  // Merging anyway is two taps: the first only asks.
  const [confirming, setConfirming] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stateAgain` and the head and review words are read nowhere inside, on purpose: each asks for another read.
  useEffect(() => {
    let live = true;
    readMergeState(client, address).then(
      answer => live && setMergeState(answer),
      () => live && setMergeState(null),
    );
    return () => {
      live = false;
    };
  }, [client, address, stateAgain, pull.headSha, pull.review]);
  const { phase, merge, enqueue, clear } = useMerge(client, address, poster, {
    onChanged: () => {
      setStateAgain(count => count + 1);
      onChanged();
    },
    onAccountChanged: () => setAgain(count => count + 1),
  });
  const mode = modeOf(mergeState);
  const order = orderOf(mergeState);
  const sending = phase.status === 'sending';
  const sendingShown = useHeldLoading(sending);
  if (!canOfferMerge(pull) && phase.status !== 'merged' && phase.status !== 'unknown' && phase.status !== 'queued')
    return null;
  const queueing = mode.kind === 'queue';
  // The action's own words; with the repo order holding it back they say "anyway".
  const verb =
    order === undefined
      ? queueing
        ? QUEUE_BUTTON_WORDS
        : 'Merge'
      : queueing
        ? ORDER_ANYWAY_QUEUE_WORDS
        : ORDER_ANYWAY_WORDS;
  const spot =
    mode.kind === 'in-queue'
      ? queueSpotWords(mode.entry)
      : phase.status === 'queued'
        ? phase.position === undefined
          ? QUEUED_WORDS
          : `${QUEUED_WORDS} Spot ${phase.position}.`
        : undefined;
  return (
    <section
      className="kt-panel grid gap-sm p-panel"
      aria-label="Merge"
      data-merge-bar=""
      data-merge-phase={phase.status}
      data-merge-mode={mode.kind}
    >
      {phase.status === 'merged' ? (
        <p className="m-0 flex items-center gap-xs text-ui text-ok" role="status" data-merge-result="merged">
          <Check size={14} aria-hidden="true" />
          {MERGED_WORDS}
        </p>
      ) : spot !== undefined ? (
        <p className="m-0 flex items-center gap-xs text-ui" role="status" data-merge-queue-spot="">
          <ListOrdered size={14} aria-hidden="true" />
          {spot}
        </p>
      ) : mode.kind === 'needs-reviewer' ? (
        <div className="grid gap-xs" role="status" data-merge-needs-reviewer="">
          <p className="m-0 flex items-center gap-xs text-ui text-warn">
            <TriangleAlert size={14} aria-hidden="true" />
            {NEEDS_REVIEWER_WORDS}
          </p>
          <p className="m-0 text-meta text-muted">{NEEDS_REVIEWER_DETAIL}</p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-sm">
            {queueing ? null : (
              <SelectBox
                label="How to merge"
                value={method}
                onChange={value => {
                  const next = value as MergeMethod;
                  setMethod(next);
                  rememberMethod(repo, next);
                  clear();
                }}
                options={MERGE_METHODS.map(each => ({ value: each, label: METHOD_WORDS[each].label }))}
                disabled={sending}
              />
            )}
            <Button
              variant={order === undefined || confirming ? 'primary' : 'outline'}
              className="min-h-control"
              busy={sending}
              disabled={
                sending ||
                poster === undefined ||
                poster === null ||
                mergeState === undefined ||
                phase.status === 'unknown'
              }
              onClick={() => {
                if (order !== undefined && !confirming) return setConfirming(true);
                setConfirming(false);
                void (queueing
                  ? enqueue(pull.headSha, order !== undefined)
                  : merge(method, pull.headSha, order !== undefined));
              }}
              data-merge-button=""
            >
              {sendingShown ? <Spinner size={14} wait /> : <GitMerge size={14} aria-hidden="true" />}
              {sendingShown
                ? SENDING_WORDS
                : poster === undefined || poster === null
                  ? verb
                  : `${verb} as @${poster.login}${order !== undefined && !confirming ? '…' : ''}`}
            </Button>
            {order !== undefined && confirming ? (
              <Button
                variant="quiet"
                className="min-h-control"
                onClick={() => setConfirming(false)}
                data-merge-cancel=""
              >
                {ORDER_CANCEL_WORDS}
              </Button>
            ) : null}
          </div>
          {order === undefined ? null : (
            <div
              className="grid gap-xs"
              role="status"
              data-merge-order=""
              data-merge-order-asking={confirming ? '' : undefined}
            >
              <p className="m-0 flex items-start gap-xs text-ui text-warn">
                <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
                {order.words}
              </p>
              {confirming ? <p className="m-0 text-meta text-muted">{ORDER_ASK_WORDS}</p> : null}
            </div>
          )}
          <p className="m-0 text-meta text-muted">
            {queueing
              ? 'GitHub merges it for you when its turn comes and its checks pass.'
              : METHOD_WORDS[method].detail}
          </p>
          {poster === null ? (
            <p className="m-0 text-meta text-warn" role="status" data-merge-no-account="">
              Link a GitHub account to this project to merge from here.
            </p>
          ) : null}
          {pull.review === 'changes_requested' ? (
            <p className="m-0 text-meta text-warn" role="status" data-merge-note="review">
              A reviewer asked for changes. GitHub may not let this merge.
            </p>
          ) : null}
          {pull.ci === 'failing' ? (
            <p className="m-0 text-meta text-warn" role="status" data-merge-note="ci">
              Some checks are failing. GitHub may not let this merge.
            </p>
          ) : null}
          {phase.status === 'unknown' ? (
            <div className="grid gap-xs" role="status" data-merge-result="unknown">
              <p className="m-0 flex items-start gap-xs text-meta text-warn">
                <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
                {UNKNOWN_WORDS}
              </p>
              <Button variant="outline" className="min-h-control justify-self-start" onClick={onChanged}>
                Check again
              </Button>
            </div>
          ) : null}
          {phase.status === 'failed' ? (
            <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert" data-merge-result="failed">
              <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
              {phase.message}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
