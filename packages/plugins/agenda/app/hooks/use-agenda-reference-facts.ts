/**
 * THE FACTS AGENDA'S `:agent` AND `@file` PROOFS READ (`lib/agenda-references.ts`), for one machine: its ferret names (the
 * half's own list, read after the first screen), its client, and Ferrets' `ferrets.file-open` narrowed — a missing hook, a
 * second provider or a value of another shape is no opener. A ferret's own ask adds that ferret (`ferret`); the machine-wide
 * Agenda adds none, so it proves only `:agent`.
 */

import { FERRETS_FILE_OPEN_HOOK, FERRETS_PLUGIN, isFerretsFileOpen } from '@ferretry/core-ferrets/contract';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { type AgendaFerretReferences, type AgendaReferenceFacts, referenceNamesKey } from '../lib/agenda-references.ts';
import type { FerretName } from '../lib/ferret-names.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { useAppHook } from '../shell.ts';

/**
 * The names, with the identity they had until a fact the proof reads changes (`referenceNamesKey`). The names change
 * identity on every list read, so facts built on them would rebuild every reader's surface on a working <-> idle tick, and
 * each reader would re-run its proof.
 */
const useStableNames = (
  names: ReadonlyMap<string, FerretName>,
  ferretId: string | undefined,
): ReadonlyMap<string, FerretName> => {
  const key = referenceNamesKey(names, ferretId);
  const [held, setHeld] = useState({ key, names });
  if (held.key === key) return held.names;
  setHeld({ key, names });
  return names;
};

export const useAgendaReferenceFacts = (
  runtime: AgendaRuntime,
  onNavigate: (to: string) => void,
  ferret?: AgendaFerretReferences,
): AgendaReferenceFacts => {
  const daemonId = runtime.connection.daemonId;
  const names = useStableNames(
    useSyncExternalStore(runtime.names.subscribe, runtime.names.getSnapshot, runtime.names.getSnapshot),
    ferret?.id,
  );
  const provided = useAppHook(daemonId, FERRETS_FILE_OPEN_HOOK, FERRETS_PLUGIN);
  const fileOpen = isFerretsFileOpen(provided) ? provided : undefined;
  return useMemo(
    () => ({
      daemonId,
      names,
      client: runtime.client,
      fileOpen,
      onNavigate,
      ...(ferret === undefined ? {} : { ferret }),
    }),
    [daemonId, names, runtime.client, fileOpen, onNavigate, ferret],
  );
};
