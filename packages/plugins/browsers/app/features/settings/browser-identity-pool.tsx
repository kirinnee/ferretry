import { SegmentedChoice } from '@ferretry/app/ui';
import { useState } from 'react';
import type { BrowserIdentitySetting, BrowserProxyMode } from '../../../contract/index.ts';
import { heldSentences, type BrowsersChange } from '../../lib/browsers-config.ts';
import type { CallClient } from '../../lib/clients.ts';
import type { SaveOutcome } from './browser-mode-section.tsx';

const LABEL: Readonly<Record<BrowserProxyMode, string>> = { rotate: 'Rotate', sticky: 'Sticky' };
/** What the choice means for one identity, in a sentence; the design page's defaults (logins: sticky, fresh: rotate) are advice, never forced. */
const MODE_WORDS: Readonly<Record<BrowserProxyMode | 'none', string>> = {
  none: 'Not using the proxy pool: it goes through the machine’s proxy, or direct.',
  rotate: 'A new proxy of the pool each session. Good for a fresh profile with no sign-ins.',
  sticky: 'One proxy of the pool, kept. Good for a profile that holds sign-ins: a site sees one place.',
};

/**
 * "Proxy pool" for one identity (docs/proxies.md): Rotate or Sticky. Moving onto the stricter route (rotate to sticky)
 * applies at once; any other change of route is held for the owner, and the sentence says what is waiting and why.
 */
export function BrowserIdentityPool({
  client,
  identity,
  setting,
  mayChange,
  save,
}: {
  readonly client: CallClient;
  readonly identity: string;
  readonly setting: BrowserIdentitySetting | undefined;
  readonly mayChange: boolean;
  readonly save: (change: BrowsersChange) => Promise<SaveOutcome>;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const mode = setting?.proxyMode ?? (setting?.pool === undefined ? undefined : 'sticky');
  if (setting?.proxy !== undefined)
    return (
      <p className="m-0 text-meta leading-base text-muted" data-browser-identity-pool-own="">
        This identity names its own proxy, so it does not use the pool.
      </p>
    );
  const choose = (next: BrowserProxyMode): void => {
    if (next === mode || busy || !mayChange) return;
    setBusy(true);
    setNote(null);
    void save({ identityMode: { key: identity, mode: next } })
      .then(async result => {
        if (result.kind === 'refused') setNote(result.sentence);
        else if (result.kind === 'pending') {
          const held = await heldSentences(client);
          setNote(
            `Waiting for you because ${held.length === 0 ? 'it changes where this identity’s traffic goes' : held.join('; ')}. The earlier route stays until you confirm.`,
          );
        }
      })
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex min-w-0 flex-col gap-1" data-browser-identity-pool={identity}>
      <SegmentedChoice
        label={`Proxy pool for the ${identity} identity`}
        layout="fit"
        className="self-start"
        value={mode ?? ('' as BrowserProxyMode)}
        onChange={choose}
        options={(['rotate', 'sticky'] as const).map(value => ({ value, label: LABEL[value] }))}
      />
      <p className="m-0 text-meta leading-base text-muted" data-browser-identity-pool-words="">
        {MODE_WORDS[mode ?? 'none']}
      </p>
      {note === null ? null : (
        <p role="status" className="m-0 text-meta leading-base text-warn" data-browser-identity-pool-note="">
          {note}
        </p>
      )}
    </div>
  );
}
