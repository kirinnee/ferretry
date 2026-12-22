import { SetupNote } from '@ferretry/app/ui';

/** What a save answered: it took, the owner must confirm it first (the earlier setting stays in effect), or why it did not. */
export type Outcome =
  | { readonly kind: 'saved'; readonly revision?: string }
  | { readonly kind: 'pending'; readonly revision?: string }
  | { readonly kind: 'refused'; readonly sentence: string };

/** A refused save, with its reason in a sentence. */
export function OutcomeNotes({ outcome, name }: { readonly outcome: Outcome | null; readonly name: string }) {
  if (outcome?.kind !== 'refused') return null;
  return (
    <SetupNote live tone="warn" name={`${name}-refusal`}>
      {outcome.sentence}
    </SetupNote>
  );
}

/**
 * What the daemon holds for the owner's confirmation, in its own sentences. Drawn from the file's state at tab level,
 * so it survives a reload and a revisit: a held change is not something this page remembers, the machine does.
 */
export function HeldNote({ waiting }: { readonly waiting: readonly string[] }) {
  if (waiting.length === 0) return null;
  return (
    <SetupNote live tone="warn" name="proxy-held" title="Saved, but not in effect until you confirm it">
      <span data-proxy-held-why="">
        Waiting for you because {waiting.join('; ')}. The setting in effect stays until you confirm.
      </span>
    </SetupNote>
  );
}
