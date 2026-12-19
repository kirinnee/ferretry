import { SetupNote } from '@ferretry/app/ui';

/** What a save answered: it took, the owner must confirm it first (the earlier setting stays in effect), or why it did not. */
export type Outcome =
  | { readonly kind: 'saved' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'refused'; readonly sentence: string };

/** A refused or held save, each with its reason in a sentence. `waiting` is the daemon's own list of what it holds. */
export function OutcomeNotes({
  outcome,
  waiting,
  name,
}: {
  readonly outcome: Outcome | null;
  readonly waiting: readonly string[];
  readonly name: string;
}) {
  if (outcome?.kind === 'refused')
    return (
      <SetupNote live tone="warn" name={`${name}-refusal`}>
        {outcome.sentence}
      </SetupNote>
    );
  if (outcome?.kind !== 'pending') return null;
  return (
    <SetupNote live tone="warn" name={`${name}-held`} title="Saved, but not in effect until you confirm it">
      <span data-proxy-held-why="">
        Waiting for you because {waiting.length === 0 ? 'it loosens what this machine allows' : waiting.join('; ')}. The
        setting in effect stays until you confirm.
      </span>
    </SetupNote>
  );
}
