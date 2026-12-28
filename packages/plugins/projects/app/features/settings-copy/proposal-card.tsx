/**
 * "SETTINGS FROM <MACHINE>, WAITING FOR YOU" (Projects design, "Same project elsewhere").
 *
 * What another machine proposed for this project, drawn as the changes each file would make here. Nothing is applied until
 * the owner presses Apply, and Apply is the ordinary config-file write: a rule that widens what ferrets may do is held for
 * the owner's confirm as ever, and the card says so. Discard drops the proposal and touches nothing.
 */
import { daemonOfClient } from '@ferretry/app';
import { Button, WaitsForYourOk } from '@ferretry/app/ui';
import { Check, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { SettingsProposal } from '../../../contract/index.ts';
import { reasonOf, type ProjectsClient } from '../../lib/client.ts';
import { changes, COLLECTION_LABELS, type DiffLine, diffSummary, lineDiff } from '../../lib/settings-copy.ts';
import {
  type AppliedFile,
  applyProposal,
  clearProposal,
  readCurrent,
  readProposal,
} from '../../lib/settings-copy-api.ts';

export interface ProposalCardProps {
  readonly client: ProjectsClient;
  readonly projectId: string;
  /** Called after settings were applied, so the screen reads the file again. */
  readonly onApplied?: () => void;
}

interface Waiting {
  readonly proposal: SettingsProposal;
  readonly diffs: Readonly<Record<string, readonly DiffLine[]>>;
  /** The files as they were when the diff was drawn: Apply writes against these, never against a fresher read. */
  readonly current: Awaited<ReturnType<typeof readCurrent>>;
}

type Act =
  | { readonly phase: 'idle' }
  | { readonly phase: 'working' }
  | { readonly phase: 'done'; readonly results: readonly AppliedFile[] }
  | { readonly phase: 'discarded' }
  | { readonly phase: 'failed'; readonly message: string };

export const HELD_HERE = 'Applied, but a rule that widens what ferrets may do waits for your OK.';

/** One result as a sentence. */
export const resultLine = (result: AppliedFile): string => {
  const label = COLLECTION_LABELS[result.collection];
  if (result.outcome === 'applied') return `${label}: applied.`;
  if (result.outcome === 'held') return `${label}: ${HELD_HERE}`;
  return `${label}: not applied. ${result.message}`;
};

export function ProposalCard({ client, projectId, onApplied }: ProposalCardProps) {
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [act, setAct] = useState<Act>({ phase: 'idle' });

  const load = useCallback(async (): Promise<void> => {
    const proposal = await readProposal(client, projectId);
    if (proposal === null) return setWaiting(null);
    const current = await readCurrent(client, projectId, proposal);
    setWaiting({
      proposal,
      current,
      diffs: Object.fromEntries(
        proposal.files.map(file => {
          const target = current[file.collection];
          return [file.collection, target.replacement === undefined ? [] : lineDiff(target.text, target.replacement)];
        }),
      ),
    });
  }, [client, projectId]);

  useEffect(() => {
    let alive = true;
    // A machine that cannot say what is waiting shows nothing: the card is an offer, never a gate.
    void load().catch(() => alive && setWaiting(null));
    return () => {
      alive = false;
    };
  }, [load]);

  if (waiting === null && act.phase !== 'done' && act.phase !== 'discarded') return null;

  const apply = async (): Promise<void> => {
    if (waiting === null) return;
    setAct({ phase: 'working' });
    try {
      const results = await applyProposal(client, projectId, waiting.proposal, waiting.current);
      // The writes have settled: the screen reads its panels again now, whether or not the clean-up below succeeds.
      onApplied?.();
      const applied = results.every(result => result.outcome !== 'refused');
      // Only the proposal that was reviewed is dropped: a newer one that arrived while the owner read it stays, and is drawn next.
      const newer = applied ? await clearProposal(client, projectId, waiting.proposal.revision) : null;
      setAct({ phase: 'done', results });
      if (applied) {
        if (newer === null) setWaiting(null);
        else await load();
      }
    } catch (cause) {
      setAct({ phase: 'failed', message: reasonOf(cause) });
    }
  };
  const discard = async (): Promise<void> => {
    if (waiting === null) return;
    setAct({ phase: 'working' });
    try {
      const newer = await clearProposal(client, projectId, waiting.proposal.revision);
      if (newer === null) {
        setWaiting(null);
        setAct({ phase: 'discarded' });
      } else {
        // The one the owner read is gone; a newer one arrived meanwhile and is still waiting for its own answer.
        await load();
        setAct({ phase: 'idle' });
      }
    } catch (cause) {
      setAct({ phase: 'failed', message: reasonOf(cause) });
    }
  };
  const working = act.phase === 'working';
  const readAgain = async (): Promise<void> => {
    setAct({ phase: 'working' });
    try {
      await load();
      setAct({ phase: 'idle' });
    } catch (cause) {
      setAct({ phase: 'failed', message: reasonOf(cause) });
    }
  };

  if (waiting === null)
    return (
      <section className="kt-panel grid gap-sm p-panel" role="status" data-settings-proposal="finished">
        {act.phase === 'discarded' ? (
          <p className="m-0 text-ui text-muted">Discarded. Nothing changed.</p>
        ) : act.phase === 'done' ? (
          <ul className="m-0 grid list-none gap-xs p-0">
            {act.results.map(result => (
              <li key={result.collection} className="flex items-start gap-xs text-ui">
                <Check className="mt-0.5 shrink-0 text-ok" size={14} aria-hidden="true" />
                {resultLine(result)}
              </li>
            ))}
          </ul>
        ) : null}
        {act.phase === 'done' && act.results.some(result => result.outcome === 'held') ? (
          <>
            <WaitsForYourOk daemon={daemonOfClient(client)} file={`projects/${projectId}.yaml`} />
            <WaitsForYourOk daemon={daemonOfClient(client)} file={`loop-projects/${projectId}.yaml`} />
          </>
        ) : null}
      </section>
    );

  return (
    <section className="kt-panel grid min-w-0 gap-sm p-panel" data-settings-proposal={waiting.proposal.from}>
      <h2 className="m-0 text-title font-semibold text-fg">Settings from {waiting.proposal.from}, waiting for you</h2>
      <p className="m-0 text-meta leading-base text-muted">
        Nothing has changed here. Read the changes, then apply or discard. The GitHub account is not part of it.
      </p>
      <p className="m-0 text-meta text-muted">Comments in copied files are not kept.</p>
      {waiting.proposal.files.map(file => {
        const diff = waiting.diffs[file.collection] ?? [];
        const error = waiting.current[file.collection].error;
        return (
          <details key={file.collection} className="min-w-0" open data-settings-proposal-file={file.collection}>
            <summary className="cursor-pointer text-ui font-semibold">
              {COLLECTION_LABELS[file.collection]}{' '}
              <span className="font-normal text-muted">
                · {error === undefined ? diffSummary(diff) : 'Cannot apply'}
              </span>
            </summary>
            {error !== undefined ? (
              <p className="m-0 mt-xs text-meta text-err" role="alert" data-settings-proposal-file-error="">
                {error}
              </p>
            ) : null}
            {changes(diff) ? (
              <pre className="mono m-0 mt-xs max-h-72 overflow-auto rounded-control border border-border p-sm text-meta">
                {diff.map((line, index) => (
                  <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: a diff line has no identity beyond its place
                    key={index}
                    className={
                      line.kind === 'add'
                        ? 'bg-ok-bg text-ok'
                        : line.kind === 'del'
                          ? 'bg-err-bg text-err'
                          : 'text-muted'
                    }
                    data-diff={line.kind}
                  >
                    {line.kind === 'add' ? '+ ' : line.kind === 'del' ? '- ' : '  '}
                    {line.text}
                  </div>
                ))}
              </pre>
            ) : null}
          </details>
        );
      })}
      {act.phase === 'done' ? (
        <ul className="m-0 grid list-none gap-xs p-0" role="status">
          {act.results.map(result => (
            <li
              key={result.collection}
              className={result.outcome === 'refused' ? 'text-meta text-err' : 'text-meta text-warn'}
            >
              {resultLine(result)}
            </li>
          ))}
        </ul>
      ) : null}
      {act.phase === 'failed' ? (
        <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert" data-settings-proposal-error="">
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          This daemon refused it: {act.message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-sm">
        <Button
          variant="outline"
          className="min-h-control"
          disabled={working}
          onClick={() => void readAgain()}
          data-settings-proposal-read-again=""
        >
          Read again
        </Button>
        <Button
          variant="primary"
          className="min-h-control"
          busy={working}
          disabled={!waiting.proposal.files.some(file => waiting.current[file.collection].replacement !== undefined)}
          onClick={() => void apply()}
          data-settings-proposal-apply=""
        >
          {waiting.proposal.files.some(file => waiting.current[file.collection].error !== undefined)
            ? 'Apply available files'
            : 'Apply'}
        </Button>
        <Button
          variant="outline"
          className="min-h-control"
          disabled={working}
          onClick={() => void discard()}
          data-settings-proposal-discard=""
        >
          Discard
        </Button>
      </div>
    </section>
  );
}
