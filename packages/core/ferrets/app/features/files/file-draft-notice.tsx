/**
 * WHERE A PERSON MEETS A DRAFT THE DEVICE KEPT: "Unsaved changes from <time>" with Continue editing and Discard.
 *
 * It draws only what the registry has OFFERED (`file-drafts.ts`: the machine has answered for that file), so nothing of a draft
 * is on screen before then. The text of the draft is never drawn here, only that there is one and when it was typed.
 * Shown above the file it belongs to when that file is opened, and, in the ferret's Files view, for every file with one.
 */
import { useSyncExternalStore } from 'react';
import { Button, clockOfInstant } from '@ferretry/app';
import type { DraftOffer, DraftRegistry } from './file-drafts.ts';
import type { DiscardAsk } from './file-edit-panel.tsx';
import { Note } from './files-views.tsx';

export const useDraftSnapshot = (registry: DraftRegistry) =>
  useSyncExternalStore(registry.subscribe, registry.snapshot, registry.snapshot);

const PHASE_WORDS: Readonly<Record<string, string>> = {
  conflict: 'The file changed since. You will choose which text to keep.',
  gone: 'The file was deleted since. Your text is still here.',
};

/** When it was typed, in the reader's own clock: the time today, the day and time before. */
const whenWords = (at: number): string => clockOfInstant(at, { now: Date.now() })?.short ?? 'earlier';

export const DraftOfferRow = ({
  offer,
  showPath,
  onContinue,
  onDiscard,
}: {
  readonly offer: DraftOffer;
  readonly showPath: boolean;
  readonly onContinue: () => void;
  readonly onDiscard: () => void;
}) => {
  const more = PHASE_WORDS[offer.state.phase];
  return (
    <div className="kt-fs-draft" role="status" data-draft-offer={offer.path}>
      <div className="kt-fs-draft-words">
        <strong>Unsaved changes from {whenWords(offer.at)}</strong>
        {showPath ? <span className="kt-fs-draft-path">{offer.path}</span> : null}
        {more === undefined ? null : <span>{more}</span>}
      </div>
      <div className="kt-fs-draft-actions">
        <Button type="button" variant="primary" size="sm" data-draft-continue="" onClick={onContinue}>
          Continue editing
        </Button>
        <button type="button" className="kt-btn kt-btn--sm" data-draft-discard="" onClick={onDiscard}>
          Discard
        </button>
      </div>
    </div>
  );
};

/** What to do with an offered draft: Continue opens it (the caller opens the file first), Discard asks and then deletes it. */
export const useOfferActions = (registry: DraftRegistry, discardAsk: DiscardAsk) => ({
  discard: async (path: string): Promise<void> => {
    if (await discardAsk.ask([path])) registry.discardOffer(path);
  },
  resume: (path: string): void => registry.continueEditing(path),
});

/** The ferret's Files view: one row per kept draft, and one line for each a device may no longer have. */
export const DraftOffers = ({
  registry,
  discardAsk,
  onContinue,
}: {
  readonly registry: DraftRegistry;
  readonly discardAsk: DiscardAsk;
  /** Opens the file, then resumes its draft. */
  readonly onContinue: (path: string) => void;
}) => {
  const { offers, removed } = useDraftSnapshot(registry);
  const actions = useOfferActions(registry, discardAsk);
  if (offers.size === 0 && removed.length === 0) return null;
  return (
    <>
      {[...offers.values()].map(offer => (
        <DraftOfferRow
          key={offer.path}
          offer={offer}
          showPath
          onContinue={() => onContinue(offer.path)}
          onDiscard={() => void actions.discard(offer.path)}
        />
      ))}
      {removed.length === 0 ? null : (
        <Note tone="warn" role="status">
          {removed.map(line => (
            <span key={line}>{line}</span>
          ))}
          <button
            type="button"
            className="kt-btn kt-btn--sm"
            data-draft-removed-ok=""
            onClick={() => registry.clearRemoved()}
          >
            Got it
          </button>
        </Note>
      )}
    </>
  );
};

/** Above one opened file: its own draft, when the device kept one. */
export const FileDraftOffer = ({
  registry,
  path,
  discardAsk,
}: {
  readonly registry: DraftRegistry;
  readonly path: string;
  readonly discardAsk: DiscardAsk;
}) => {
  const offer = useDraftSnapshot(registry).offers.get(path);
  const actions = useOfferActions(registry, discardAsk);
  if (offer === undefined) return null;
  return (
    <DraftOfferRow
      offer={offer}
      showPath={false}
      onContinue={() => actions.resume(path)}
      onDiscard={() => void actions.discard(path)}
    />
  );
};

/** The one line for a draft that lives only while the page is open (the device could not keep it). */
export const UnkeptNote = ({ registry, path }: { readonly registry: DraftRegistry; readonly path: string }) =>
  useDraftSnapshot(registry).unkept.has(path) ? (
    <Note tone="warn" role="status">
      This draft is kept only while the page is open: this device could not store it.
    </Note>
  ) : null;
