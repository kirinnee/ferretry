/**
 * THE ONE QUIET OFFER, on the first page's "Needs you" line: a machine set up before (or whose Warden settings the setup's own
 * default wrote) has no ANSWER of a person on record, so it is asked once whether the Warden should work harder. Save, No thanks
 * and the window's own close all leave the line for good: the record (`state/warden/setup-answer.json`) outlives restarts and
 * updates, and "No" is remembered. A record that cannot be read shows nothing (never a loop of offers).
 */

import { NeedLine, type NeedsAnswer } from '@ferretry/app';
import { Button, Dialog } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { WardenStepPage, type WardenStepDeps } from '../features/onboarding/warden-step-page.tsx';
import { readSetupAnswer } from '../lib/setup-answer.ts';
import { wardenClientOf } from '../lib/warden-client.ts';
import { depsOf, useJevKeyUrl } from './warden-onboarding.tsx';

export type WardenOfferState = 'reading' | 'shown' | 'none';

/** The line's words: what it is, then why it is asked, in plain words. */
export const WARDEN_OFFER_TITLE = 'Want the Warden to work harder?';
export const WARDEN_OFFER_WHY =
  'It watches with rules only now, which is free. A Jev key and an LLM account let it tell a stuck ferret from a slow one and get it going.';

/**
 * Whether the offer line stands: only while no answer of a person is on record AND what it says is true: "rules only now, free"
 * is shown only where the Warden is ON and both paid layers are OFF. A machine set up by hand with Jev or the LLM on (it costs
 * money already), or with the Warden off, is offered nothing; a settings read that fails shows nothing.
 */
export function useWardenOffer(client: PluginClient): { readonly state: WardenOfferState; readonly close: () => void } {
  const [state, setState] = useState<WardenOfferState>('reading');
  useEffect(() => {
    let live = true;
    void (async () => {
      const answer = await readSetupAnswer(client);
      if (answer !== 'none') return 'none' as const;
      const { config } = await wardenClientOf(client).config();
      return config.enabled && !config.layers.jev && !config.layers.llm ? ('shown' as const) : ('none' as const);
    })()
      .catch(() => 'none' as const)
      .then(next => {
        if (live) setState(next);
      });
    return () => {
      live = false;
    };
  }, [client]);
  return { state, close: () => setState('none') };
}

/** What "Needs you" is told: the offer's own line is one more thing it drew, and a record still being read is not an all-clear. */
export function withOffer(answer: NeedsAnswer, offer: WardenOfferState): NeedsAnswer {
  const extra = offer === 'shown' ? 1 : 0;
  if (offer !== 'reading') {
    if (extra === 0) return answer;
    if (answer === undefined) return answer;
    return typeof answer === 'number' ? answer + 1 : { ...answer, drawn: (answer.drawn ?? 0) + 1 };
  }
  if (answer === undefined) return answer;
  return typeof answer === 'number' ? { reading: true, drawn: answer } : { ...answer, reading: true };
}

/** The closing page's card: it says where the Warden's settings are, so "take the defaults" never leaves a person wondering how to add a key. */
export const WARDEN_CARD_WHY =
  'It watches with rules only now, which is free. Add a Jev key and an LLM account any time, here or in Settings › Warden, so it can tell a stuck ferret from a slow one and get it going.';

export function WardenOfferLine({ client, onClose }: { readonly client: PluginClient; readonly onClose: () => void }) {
  const [open, setOpen] = useState(false);
  const base = useMemo(() => depsOf(client), [client]);
  const keyUrl = useJevKeyUrl(client);
  const deps = useMemo<WardenStepDeps>(() => ({ ...base, keyUrl }), [base, keyUrl]);
  return (
    <>
      <NeedLine icon={<Sparkles size={17} />} title={WARDEN_OFFER_TITLE} tone="quiet" why={WARDEN_OFFER_WHY}>
        <Button onClick={() => setOpen(true)}>Look</Button>
      </NeedLine>
      <Dialog open={open} onClose={() => setOpen(false)} title={WARDEN_OFFER_TITLE} closeLabel="Close" width="560px">
        <WardenStepPage
          deps={deps}
          offer={{
            onClose: () => {
              setOpen(false);
              onClose();
            },
          }}
        />
      </Dialog>
    </>
  );
}

/**
 * The same offer as ONE CARD on the setup's closing page (the slot `onboarding.step`, subject `warden.offer`), for a machine whose
 * Warden page was not asked: Express keeps its one press, and the closing list says in one plain line that the Warden can get a Jev
 * key and an LLM account later, and where. Drawn only while no answer is on record; any answer takes it away.
 */
export function createWardenOfferCard(client: PluginClient) {
  return function WardenOfferCard() {
    const offer = useWardenOffer(client);
    const [open, setOpen] = useState(false);
    const base = useMemo(() => depsOf(client), []);
    const keyUrl = useJevKeyUrl(client);
    const deps = useMemo<WardenStepDeps>(() => ({ ...base, keyUrl }), [base, keyUrl]);
    if (offer.state !== 'shown') return null;
    return (
      <section className="fy-end__start wd-offer-card" data-flow-end-offer="warden" aria-label="Offer">
        <h2 className="fy-end__heading">{WARDEN_OFFER_TITLE}</h2>
        <p className="fy-end__note">{WARDEN_CARD_WHY}</p>
        <Button onClick={() => setOpen(true)} data-flow-end-offer-link="warden">
          Set up the Warden
        </Button>
        <Dialog open={open} onClose={() => setOpen(false)} title={WARDEN_OFFER_TITLE} closeLabel="Close" width="560px">
          <WardenStepPage
            deps={deps}
            offer={{
              onClose: () => {
                setOpen(false);
                offer.close();
              },
            }}
          />
        </Dialog>
      </section>
    );
  };
}
