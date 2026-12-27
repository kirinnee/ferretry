/**
 * THE MERGING BODY (settings only): may a ferret merge a pull request of this project (owner, Q4)? Three answers, and under
 * them what is in force right now WITH WHERE IT WAS WRITTEN: the project setting, or the CLAUDE.md line and its commit.
 *
 * Controlled (`value` / `onChange`); the screen saves it. The consent line is read from the daemon and says "could not
 * read" in words when Git accounts is off or GitHub is out of reach: unknown is never shown as "ferrets may not merge".
 */
import { Button, RadioChoices } from '@ferretry/app/ui';
import { TriangleAlert } from 'lucide-react';
import { waitingChoiceWords } from '@ferretry/kernel/contract';
import type { MergeConsentSetting } from '../../../../contract/index.ts';
import type { MergeRound } from '../use-merge-consent.ts';
import { consentWords, MERGE_CHOICES } from '../merging-model.ts';

export interface MergingSectionProps {
  /** The choice shown: what is in force, or what was just clicked; null chooses no radio (what is in force is not known). */
  readonly value: MergeConsentSetting | null;
  readonly onChange: (value: MergeConsentSetting) => void;
  /** What is in force and what the file says, read by the SCREEN as one round. */
  readonly round: MergeRound;
  /** The choice the file holds that is NOT in force (it waits for the owner), stood beside the radios; null when nothing waits. */
  readonly waiting: MergeConsentSetting | null;
  /** "Keep" the choice in force: saves it at once (one write), which drops the waiting one. */
  readonly onKeep: () => void;
  /** The choice in force (named in the Keep button); undefined when it could not be read. */
  readonly inForce: MergeConsentSetting | undefined;
  readonly disabled?: boolean;
}

export function MergingSection({
  value,
  onChange,
  round,
  waiting,
  onKeep,
  inForce,
  disabled = false,
}: MergingSectionProps) {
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
      {waiting === null ? null : (
        <div className="grid min-w-0 justify-items-start gap-xs">
          <p className="m-0 text-meta text-warn" role="status" data-merging-waiting={waiting}>
            {waitingChoiceWords(MERGE_CHOICES.find(choice => choice.value === waiting)?.label ?? waiting)}
          </p>
          {inForce === undefined ? null : (
            <Button type="button" disabled={disabled} onClick={onKeep} data-merging-keep={inForce}>
              {`Keep ${MERGE_CHOICES.find(choice => choice.value === inForce)?.label ?? inForce}`}
            </Button>
          )}
        </div>
      )}
      <div className="grid gap-xs" data-merging-now="">
        <p className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">In force now</p>
        {round.phase === 'reading' ? (
          <p className="m-0 text-meta text-muted" data-merging-checking="">
            Checking…
          </p>
        ) : round.answer === null ? (
          <p className="m-0 flex items-start gap-xs text-meta text-warn" role="status" data-merging-error="">
            <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
            {`Could not read what is in force: ${round.message ?? 'no answer'}`}
          </p>
        ) : round.answer.repos.length === 0 ? (
          <p className="m-0 text-ui text-fg" data-merging-line="">
            {consentWords({
              repo: '',
              standing: round.answer.setting === 'ask' ? null : { kind: 'settings', value: round.answer.setting },
              note: 'This project has no GitHub repository yet, so there is nothing to merge.',
            })}
          </p>
        ) : (
          <ul className="m-0 grid list-none gap-xs p-0">
            {round.answer.repos.map(row => (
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
        {round.phase === 'ready' && round.answer !== null && round.answer.notListed !== undefined && (
          <p className="m-0 text-meta text-muted" data-merging-not-listed="">
            {`${String(round.answer.notListed)} more ${round.answer.notListed === 1 ? 'repository is' : 'repositories are'} not listed here.`}
          </p>
        )}
      </div>
    </div>
  );
}
