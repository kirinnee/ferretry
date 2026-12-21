/**
 * Fetches the save a request points at (`copy-save`) from the daemon by its id and draws it. A daemon that no longer holds the
 * save (answered, expired, a restart) draws the plain "no longer waiting" line.
 */
import { useEffect, useState } from 'react';
import type { CopySaveView } from '../../../contract/routes/index.ts';
import { type AccountsClient, declineCopySave, readCopySave, saveCopy } from '../accounts/accounts-api.ts';
import { CopySaveCard } from './copy-save-card.tsx';

export interface CopySaveHostProps {
  readonly client: AccountsClient;
  readonly saveId: string;
  readonly onDone?: () => void;
}

export function CopySaveHost({ client, saveId, onDone }: CopySaveHostProps) {
  const [found, setFound] = useState<CopySaveView | undefined | 'loading'>('loading');
  useEffect(() => {
    let current = true;
    setFound('loading');
    readCopySave(client, saveId, { quiet: true }).then(
      view => current && setFound(view),
      () => current && setFound(undefined),
    );
    return () => {
      current = false;
    };
  }, [client, saveId]);
  if (found === 'loading') return null;
  return (
    <CopySaveCard
      onDecide={async (decision, choice) => {
        let outcome: CopySaveView;
        try {
          outcome =
            decision === 'save' ? await saveCopy(client, saveId, choice) : await declineCopySave(client, saveId);
        } catch (cause) {
          // A refusal (the account moved since the card was drawn) draws the card again from what the daemon holds now.
          await readCopySave(client, saveId, { quiet: true }).then(setFound, () => undefined);
          throw cause;
        }
        onDone?.();
        return outcome;
      }}
      save={found}
    />
  );
}
