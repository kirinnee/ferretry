/**
 * THE FIELDS OF AN OLDER FORM, read for exactly the version on screen (`lib/older-form.ts`): a rewritten ask never stands beside the
 * fields of the version before it. `none` is an ask that is no form of this kind.
 */

import { useCallback, useEffect, useState } from 'react';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { readOlderFormFields } from '../lib/older-form.ts';
import type { FormField } from '../lib/form-values.ts';

export interface OlderFormRead {
  readonly fields: readonly FormField[];
  readonly state: 'none' | 'reading' | 'ready' | 'failed';
  readonly again: () => void;
}

interface Settled {
  readonly key: string;
  readonly fields: readonly FormField[];
  readonly failed: boolean;
}

/** `which` is the ferret, ask and version on screen; `undefined` for anything that is not an older form. */
export function useOlderForm(
  runtime: AgendaRuntime,
  which: { readonly ferret: string; readonly id: string; readonly version: number } | undefined,
): OlderFormRead {
  const [settled, setSettled] = useState<Settled | undefined>(undefined);
  const [turn, setTurn] = useState(0);
  const again = useCallback(() => setTurn(last => last + 1), []);
  const { client } = runtime;
  const key = which === undefined ? undefined : `${which.ferret}/${which.id}@${which.version}#${turn}`;
  const ferret = which?.ferret;
  const id = which?.id;
  const version = which?.version;
  useEffect(() => {
    if (key === undefined || ferret === undefined || id === undefined) return undefined;
    let live = true;
    readOlderFormFields(client, ferret, id, version ?? 1).then(
      fields => live && setSettled({ key, fields, failed: false }),
      () => live && setSettled({ key, fields: [], failed: true }),
    );
    return () => {
      live = false;
    };
  }, [client, ferret, id, version, key]);
  if (key === undefined) return { fields: [], state: 'none', again };
  if (settled?.key !== key) return { fields: [], state: 'reading', again };
  return { fields: settled.fields, state: settled.failed ? 'failed' : 'ready', again };
}
