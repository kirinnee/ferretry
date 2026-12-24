/**
 * What the ferrets the Warden's first-page lines name are called in the ferret list. Read only while such a line stands, and once
 * more when the lines name other ferrets; a read that fails leaves the line with the callsign the Warden wrote.
 */
import { FerretSummarySchema } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { FerretHomeName } from '../features/warden/warden-home-model.ts';
import { displayCallsign, ferretTitles } from './callsign.ts';

const FerretsSchema = z.array(FerretSummarySchema);
const NONE: ReadonlyMap<string, FerretHomeName> = new Map();

/** The word a started ferret carries until it has a task; a title the owner typed is kept. */
const taskOf = (row: { readonly title?: string | undefined; readonly titleSource?: string | undefined }): string =>
  row.title?.trim().toLowerCase() === 'interactive' && row.titleSource !== 'owner' ? '' : (row.title ?? '');

export function useFerretHomeTitles(
  client: PluginClient,
  ferrets: readonly string[],
): ReadonlyMap<string, FerretHomeName> {
  const [titles, setTitles] = useState(NONE);
  const wanted = [...new Set(ferrets)].sort().join('\n');
  useEffect(() => {
    if (wanted === '') return undefined;
    let live = true;
    void client.call<unknown>('GET /v1/ferrets').then(
      rows => {
        const parsed = FerretsSchema.safeParse(rows);
        if (!live || !parsed.success) return;
        setTitles(
          new Map(
            parsed.data.map(row => [
              row.id,
              {
                title: ferretTitles({
                  id: row.id,
                  name: row.name,
                  task: taskOf(row),
                  cwd: row.folder ?? row.machineFolder,
                }).title,
                callsign: displayCallsign(row.name),
              },
            ]),
          ),
        );
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, wanted]);
  return titles;
}
