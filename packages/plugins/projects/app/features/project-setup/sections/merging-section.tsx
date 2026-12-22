/**
 * THE MERGING BODY (settings only): may a ferret merge a pull request of this project (owner, Q4)? Three answers, and under
 * them what is in force right now WITH WHERE IT WAS WRITTEN: the project setting, or the CLAUDE.md line and its commit.
 *
 * Controlled (`value` / `onChange`); the screen saves it. The consent line is read from the daemon and says "could not
 * read" in words when Git accounts is off or GitHub is out of reach: unknown is never shown as "ferrets may not merge".
 */
import { RadioChoices } from '@ferretry/app/ui';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { MergeConsentSetting } from '../../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../../lib/client.ts';
import { readMergeConsent } from '../../../lib/merge-consent-api.ts';
import { consentWords, MERGE_CHOICES, type MergeConsentAnswer } from '../merging-model.ts';

export interface MergingSectionProps {
  readonly client: ProjectsClient;
  readonly projectId: string;
  readonly value: MergeConsentSetting;
  readonly onChange: (value: MergeConsentSetting) => void;
  /** Called with what the daemon says is in effect each time it is read, so the screen can name it where it folds. */
  readonly onRead?: (setting: MergeConsentSetting) => void;
  /** Changes when a save lands, so the line under the choices is read again. */
  readonly savedTick: number;
  readonly disabled?: boolean;
}

type Reading =
  | { readonly phase: 'reading' }
  | { readonly phase: 'failed'; readonly message: string }
  | { readonly phase: 'ready'; readonly answer: MergeConsentAnswer };

export function MergingSection({
  client,
  projectId,
  value,
  onChange,
  onRead,
  savedTick,
  disabled = false,
}: MergingSectionProps) {
  const [reading, setReading] = useState<Reading>({ phase: 'reading' });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `savedTick` is read nowhere inside, on purpose: a save asks for another read.
  useEffect(() => {
    let stale = false;
    readMergeConsent(client, projectId).then(
      answer => {
        if (stale) return;
        setReading({ phase: 'ready', answer });
        onRead?.(answer.setting);
      },
      (cause: unknown) => !stale && setReading({ phase: 'failed', message: reasonOf(cause) }),
    );
    return () => {
      stale = true;
    };
  }, [client, projectId, savedTick]);
  return (
    <div className="grid min-w-0 gap-sm" data-merging="">
      <RadioChoices
        legend="Who may merge pull requests here"
        legendHidden
        name="merge-consent"
        value={value}
        onChoose={choice => (disabled ? undefined : onChange(choice))}
        options={MERGE_CHOICES.map(choice => ({ id: choice.value, title: choice.label, detail: choice.detail }))}
      />
      <div className="grid gap-xs" data-merging-now="">
        <p className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">In force now</p>
        {reading.phase === 'reading' ? (
          <p className="m-0 text-meta text-muted">Reading…</p>
        ) : reading.phase === 'failed' ? (
          <p className="m-0 flex items-start gap-xs text-meta text-warn" role="status" data-merging-error="">
            <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
            {`Could not read it: ${reading.message}`}
          </p>
        ) : reading.answer.repos.length === 0 ? (
          <p className="m-0 text-ui text-fg" data-merging-line="">
            {consentWords({
              repo: '',
              standing: reading.answer.setting === 'ask' ? null : { kind: 'settings', value: reading.answer.setting },
              note: 'This project has no GitHub repository yet, so there is nothing to merge.',
            })}
          </p>
        ) : (
          <ul className="m-0 grid list-none gap-xs p-0">
            {reading.answer.repos.map(row => (
              <li
                key={row.repo}
                className="grid min-w-0 gap-0.5 rounded-control bg-surface-2 px-sm py-xs"
                data-merging-repo={row.repo}
              >
                <span className="mono break-all text-ui text-fg">{row.repo}</span>
                <span className="text-meta text-muted [overflow-wrap:anywhere]" data-merging-line="">
                  {consentWords(row)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
