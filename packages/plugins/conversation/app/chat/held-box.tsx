/**
 * A MESSAGE THAT WAITS BECAUSE THE FERRET'S OWN BOX HOLDS TEXT (`waitReason: draft`). Nothing moves until that text is sent or cleared, and the
 * person may not even know it is there: a harness can put words back into its box when a turn is stopped. So the text stands under the oldest
 * message that waits for it, with the same two buttons a refused send shows. One place however many wait; it goes when the box is free.
 */
import { ComposerResultSchema } from '@ferretry/core-mailbox/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { FerretBoxSchema } from '../../contract/index.ts';
import { OccupiedComposerNotice } from '../composer/occupied-composer-notice.tsx';
import { type ComposerDraftOutcome, draftResolved, draftStuckLine } from '../composer/occupied-draft.ts';
import type { LedgerSendRecord } from './send-ledger.ts';

export interface HeldBox {
  /** The one message the text stands under; `undefined` while none waits for the box. */
  readonly under: string | undefined;
  readonly read: () => Promise<string | undefined>;
  readonly resolve: (action: 'submit' | 'clear', text: string) => Promise<ComposerDraftOutcome>;
}

export const HeldBoxContext = createContext<HeldBox | null>(null);

/** How often the box is read again while a message waits for it and the page is in front: it can be emptied, or changed, in the terminal. */
const LOOK_EVERY_MS = 4_000;

const waitsForBox = (record: LedgerSendRecord): boolean =>
  record.queue?.state === 'queued' &&
  record.queue.waitReason === 'draft' &&
  record.withdrawn !== true &&
  (record.fate === 'accepted' || record.fate === 'queued');

/** The oldest message that waits for the box, the person's own before any other: theirs is always drawn whole. */
export function firstBehindBox(records: readonly LedgerSendRecord[]): string | undefined {
  const waiting = records.filter(waitsForBox);
  const own = waiting.filter(record => record.senderKind === 'human');
  // Then another ferret's; a message of Ferretry's own is drawn as one grey line, with no foot to stand under.
  return (own.length > 0 ? own : waiting.filter(record => record.senderKind === 'agent')).reduce<
    LedgerSendRecord | undefined
  >(
    (oldest, record) =>
      oldest === undefined || Date.parse(record.acceptedAt) < Date.parse(oldest.acceptedAt) ? record : oldest,
    undefined,
  )?.sendId;
}

export function heldBoxOf(
  client: Pick<PluginClient, 'call'> | null,
  ferretId: string,
  under: string | undefined,
  refresh: () => void,
): HeldBox | null {
  if (client === null) return null;
  const params = { ferretId };
  return {
    under,
    // Quiet: the page reads it by itself, so it never raises a passkey question nobody asked for.
    read: async () =>
      FerretBoxSchema.parse(await client.call('GET /v1/ferrets/:ferretId/box', { params, quiet: true })).text,
    resolve: async (action, draft) => {
      try {
        const answer = await client.call('POST /v1/ferrets/:ferretId/composer', { params, body: { action, draft } });
        return ComposerResultSchema.parse(answer).outcome;
      } finally {
        refresh();
      }
    },
  };
}

/** Under a message's foot: nothing, or the text in the way with its two buttons. */
export function HeldBoxPanel({ sendId }: { readonly sendId: string }) {
  const box = useContext(HeldBoxContext);
  return box?.under === sendId ? <TextInTheWay box={box} /> : null;
}

function TextInTheWay({ box }: { readonly box: HeldBox }) {
  const [text, setText] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  // The press in flight owns what is shown: a look that began before it says nothing any more.
  const looks = useRef(0);
  const held = useRef(false);
  const latest = useRef(box);
  latest.current = box;
  const look = async (): Promise<void> => {
    looks.current += 1;
    const mine = looks.current;
    // A box that cannot be read (no right to the terminal, a link that is down) shows no buttons; the message still says what it waits for.
    const seen = await latest.current.read().catch(() => undefined);
    if (mine === looks.current) setText(seen);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `look` reads the newest box through a ref; one timer for as long as this stands.
  useEffect(() => {
    void look();
    const timer = setInterval(() => {
      if (!held.current && !document.hidden) void look();
    }, LOOK_EVERY_MS);
    return () => {
      looks.current += 1;
      clearInterval(timer);
    };
  }, []);
  if (text === undefined) return null;
  const press = async (action: 'submit' | 'clear'): Promise<void> => {
    // A ref, not the state: a second tap in the same frame reads the state from before the first.
    if (held.current) return;
    held.current = true;
    looks.current += 1;
    setBusy(true);
    setFailure(undefined);
    try {
      const outcome = await box.resolve(action, text);
      if (draftResolved(outcome)) await look();
      else setFailure(draftStuckLine(outcome));
    } catch (cause) {
      setFailure(cause instanceof Error && cause.message !== '' ? cause.message : 'That did not work. Try again.');
    } finally {
      held.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="mx-panel mb-2" data-held-box="">
      <OccupiedComposerNotice
        busy={busy}
        draft={text}
        failure={failure}
        onResolve={action => {
          void press(action);
        }}
      />
    </div>
  );
}
