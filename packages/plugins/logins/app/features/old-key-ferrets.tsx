/**
 * WHO STILL HOLDS THE OLD KEY. A key goes into a ferret's CLI once, at launch, so after "Change key" a running ferret keeps being
 * refused and shows only "Working". The daemon knows which ferrets a restart would cure (`GET /v1/restarts`); a login's page
 * names its own, with the one press that helps. The daemon restarts the idle ones now and a busy one at its next idle moment, and
 * every conversation is kept. A page that stays open looks again when one of the named ferrets changes, so the line goes with
 * its restart, and now and then by itself: a phone that slept misses the change, and a restart that is given up announces none.
 * A machine that cannot be asked draws nothing: this is advice beside the key, never in its way.
 */
import { FerretsChanged, RestartResultSchema, RestartStatusSchema } from '@ferretry/core-ferrets/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import type { LoginView } from '../../contract/index.ts';
import { type LoginsClient, refusalSentence } from '../lib/client.ts';
import { plural } from '../lib/logins-view.ts';
import { Button } from '../ui.ts';

/** How often a page that names somebody looks again without being told. */
const LOOK_AGAIN_MS = 30_000;

/** The three facts of a listed ferret this needs; the rest of the row is not this page's to judge. */
const FerretsSchema = z.array(z.object({ id: z.string(), name: z.string(), login: z.string().optional() }));

interface OldKeyFerret {
  readonly id: string;
  readonly name: string;
  /** A restart is already waiting for its next idle moment. */
  readonly queued: boolean;
}

/** The running ferrets on `login` that need a restart because of it. */
async function ferretsOnOldKey(client: LoginsClient, login: string): Promise<readonly OldKeyFerret[]> {
  const status = RestartStatusSchema.parse(await client.call('GET /v1/restarts'));
  const marked = new Set(
    status.outdated.filter(ferret => ferret.reasons.some(reason => reason.kind === 'login')).map(ferret => ferret.id),
  );
  // The whole list is asked for only when there is somebody to look up in it: a restart answer does not say the login.
  if (marked.size === 0) return [];
  const queued = new Set(status.queued.map(ferret => ferret.id));
  return FerretsSchema.parse(await client.call('GET /v1/ferrets'))
    .filter(ferret => ferret.login === login && marked.has(ferret.id))
    .map(({ id, name }) => ({ id, name, queued: queued.has(id) }));
}

/** What the press did, in the halves a person cares about. */
const restarted = (now: number, waiting: number, failed: number): string =>
  now + waiting + failed === 0
    ? 'Nothing needed restarting.'
    : [
        ...(now === 0 ? [] : [`${plural(now, 'ferret')} restarted.`]),
        ...(waiting === 0 ? [] : [`${plural(waiting, 'ferret')} will restart when idle.`]),
        ...(failed === 0 ? [] : [`${plural(failed, 'ferret')} could not restart.`]),
      ].join(' ');

export function OldKeyFerrets({
  login,
  client,
  lookAgainMs = LOOK_AGAIN_MS,
}: {
  readonly login: LoginView;
  readonly client: LoginsClient;
  readonly lookAgainMs?: number;
}) {
  const [ferrets, setFerrets] = useState<readonly OldKeyFerret[]>([]);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  // While what is said promises a restart that has not come yet: what is still true to say once it has.
  const afterPromise = useRef<{ readonly said: string | null } | null>(null);

  // Only the newest look is drawn: one that began before a key was saved knows nothing of it.
  const newest = useRef(0);
  const look = useCallback(async () => {
    newest.current += 1;
    const mine = newest.current;
    // A look that fails takes nothing away: what the last one found is still the best there is.
    const found = await ferretsOnOldKey(client, login.id).catch(() => undefined);
    if (mine !== newest.current || found === undefined) return;
    setFerrets(found);
    if (afterPromise.current !== null && !found.some(ferret => ferret.queued)) {
      setSaid(afterPromise.current.said);
      afterPromise.current = null;
    }
  }, [client, login.id]);
  // `login` is a new object after every read of the page, so a saved key is looked at again at once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `login` itself is the signal, not only its id
  useEffect(() => void look(), [look, login]);
  // Only while somebody is named, and only for them: every other ferret's change is none of this line's business.
  const named = ferrets.map(ferret => ferret.id).join(' ');
  useEffect(() => {
    if (named === '') return;
    const ids = new Set(named.split(' '));
    const leave = client.subscribe?.(FerretsChanged, change => {
      if (ids.has(change.ferret)) void look();
    });
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void look();
    }, lookAgainMs);
    return () => {
      leave?.();
      clearInterval(timer);
    };
  }, [client, look, named, lookAgainMs]);

  const waiting = ferrets.filter(ferret => !ferret.queued);
  const restart = async (): Promise<void> => {
    setBusy(true);
    afterPromise.current = null;
    setSaid(null);
    try {
      const answer = RestartResultSchema.parse(
        await client.call('POST /v1/restarts', { body: { scope: 'ids', ids: waiting.map(ferret => ferret.id) } }),
      );
      const failed = answer.failed.length;
      setSaid(restarted(answer.restarted.length, answer.queued.length, failed));
      if (answer.queued.length > 0) afterPromise.current = { said: failed === 0 ? null : restarted(0, 0, failed) };
      await look();
    } catch (error) {
      setSaid(refusalSentence(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {ferrets.length === 0 ? null : (
        <div className="flex flex-col items-start gap-2" data-login-old-key="">
          <p className="m-0 break-words text-cell leading-base text-fg">
            {plural(ferrets.length, 'running ferret')} still {ferrets.length === 1 ? 'uses' : 'use'} the old key:{' '}
            {ferrets.map(ferret => (ferret.queued ? `${ferret.name} (restarts when idle)` : ferret.name)).join(', ')}.
          </p>
          {waiting.length === 0 ? null : (
            <Button type="button" busy={busy} data-login-old-key-restart="" onClick={() => void restart()}>
              Restart CLI
            </Button>
          )}
        </div>
      )}
      {said === null ? null : (
        <p role="status" className="m-0 break-words text-cell leading-base text-fg" data-login-old-key-said="">
          {said}
        </p>
      )}
    </>
  );
}
