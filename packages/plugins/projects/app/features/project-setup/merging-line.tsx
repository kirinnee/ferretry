/**
 * WHAT THE PROJECT PAGE SAYS ABOUT MERGING (owner, Q4): the consent in force for each GitHub repository and where it was
 * written, so a line a ferret slipped into a file is seen rather than trusted. Read only; the choice is made in Settings.
 */
import { TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { readMergeConsent } from '../../lib/merge-consent-api.ts';
import { consentWords, type MergeConsentAnswer } from './merging-model.ts';

type Reading =
  | { readonly phase: 'reading' }
  | { readonly phase: 'failed'; readonly message: string }
  | { readonly phase: 'ready'; readonly answer: MergeConsentAnswer };

export function ProjectMergingLine({
  client,
  projectId,
}: {
  readonly client: ProjectsClient;
  readonly projectId: string;
}) {
  const [reading, setReading] = useState<Reading>({ phase: 'reading' });
  useEffect(() => {
    let stale = false;
    setReading({ phase: 'reading' });
    readMergeConsent(client, projectId).then(
      answer => !stale && setReading({ phase: 'ready', answer }),
      (cause: unknown) => !stale && setReading({ phase: 'failed', message: reasonOf(cause) }),
    );
    return () => {
      stale = true;
    };
  }, [client, projectId]);
  if (reading.phase === 'reading') return <p className="m-0 text-meta text-muted">Reading…</p>;
  if (reading.phase === 'failed')
    return (
      <p className="m-0 flex items-start gap-xs text-meta text-warn" role="status" data-project-merging="failed">
        <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
        {`Could not read who may merge: ${reading.message}`}
      </p>
    );
  const { answer } = reading;
  if (answer.repos.length === 0)
    return (
      <p className="m-0 text-meta text-muted" data-project-merging="none">
        No GitHub repository here yet, so nothing to merge.
      </p>
    );
  return (
    <ul className="m-0 grid list-none gap-xs p-0" data-project-merging={answer.setting}>
      {answer.repos.map(row => (
        <li key={row.repo} className="grid min-w-0 gap-0.5">
          <span className="mono break-all text-ui text-fg">{row.repo}</span>
          <span className="text-meta text-muted [overflow-wrap:anywhere]" data-project-merging-line="">
            {consentWords(row)}
          </span>
        </li>
      ))}
    </ul>
  );
}
