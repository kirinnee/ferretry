/**
 * THE MERGE BAR (owner, Q4): merge this pull request from Ferretry, as the project's connected GitHub account. A method
 * (the last one used for this repository is remembered), one button that says who it merges as, and what GitHub answered.
 * Sending is shown as sending; "merged" appears only when GitHub says so. A rule the account cannot meet ("needs another
 * reviewer", a failing required check) is shown in words, never hidden behind a button that does nothing.
 */
import { Button, SelectBox, Spinner, useHeldLoading } from '@ferretry/app/ui';
import { Check, GitMerge, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { MergeMethod, PosterAnswer, PullDetail } from '../../../contract/index.ts';
import { MERGE_METHODS } from '../../../contract/index.ts';
import { type PullAddress, type PullsClient, readPoster } from '../compose/api.ts';
import {
  canOfferMerge,
  MERGED_WORDS,
  METHOD_WORDS,
  rememberedMethod,
  rememberMethod,
  SENDING_WORDS,
  UNKNOWN_WORDS,
} from './merge-model.ts';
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
  const { phase, merge, clear } = useMerge(client, address, poster, {
    onChanged,
    onAccountChanged: () => setAgain(count => count + 1),
  });
  const sending = phase.status === 'sending';
  const sendingShown = useHeldLoading(sending);
  if (!canOfferMerge(pull) && phase.status !== 'merged' && phase.status !== 'unknown') return null;
  return (
    <section
      className="kt-panel grid gap-sm p-panel"
      aria-label="Merge"
      data-merge-bar=""
      data-merge-phase={phase.status}
    >
      {phase.status === 'merged' ? (
        <p className="m-0 flex items-center gap-xs text-ui text-ok" role="status" data-merge-result="merged">
          <Check size={14} aria-hidden="true" />
          {MERGED_WORDS}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-sm">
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
            <Button
              variant="primary"
              className="min-h-control"
              busy={sending}
              disabled={sending || poster === undefined || poster === null || phase.status === 'unknown'}
              onClick={() => void merge(method, pull.headSha)}
              data-merge-button=""
            >
              {sendingShown ? <Spinner size={14} wait /> : <GitMerge size={14} aria-hidden="true" />}
              {sendingShown
                ? SENDING_WORDS
                : poster === undefined || poster === null
                  ? 'Merge'
                  : `Merge as @${poster.login}`}
            </Button>
          </div>
          <p className="m-0 text-meta text-muted">{METHOD_WORDS[method].detail}</p>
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
