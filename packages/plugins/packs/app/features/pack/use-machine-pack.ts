/**
 * This machine's Pack mode (`GET /v1/pack`): the settings in effect, the routing prompt in effect, every model the fleet
 * knows and the models usable now — read once per machine and again after every write.
 *
 * Writes go through the configuration-file routes against the digest just read, exactly as Voice cleanup writes
 * `voice.yaml` (`lib/pack-config.ts`). An edit that LOOSENS what a ferret may do or spend — Pack on, Jev decides, a limit or
 * Jev's cap raised — is held by the daemon until the owner confirms it; the answer says so rather than pretending it
 * applied. Clean up, its accept and its undo go through their own routes.
 */

import { useRead } from '@ferretry/app';
import { waitingChangeWords } from '@ferretry/kernel/contract';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { useCallback, useMemo, useRef } from 'react';
import {
  type PackCleanUpJob,
  type PackCleanUpJobResult,
  type PackCleanUpRequest,
  type PackRoutingAcceptRequest,
  type PackRoutingWriteResult,
  type PackView,
  PacksEndpoints,
} from '../../../contract/index.ts';
import { type PacksClient, refusalSentence } from '../../lib/client.ts';
import { type ConfigFiles, readPacksText, writePacksText } from '../../lib/pack-config.ts';
import { type PackConfigPatch, packFiles } from '../../lib/pack/pack-files.ts';

export type PackSave =
  | { readonly kind: 'applied' }
  | { readonly kind: 'pending'; readonly message: string }
  | { readonly kind: 'refused'; readonly message: string };

export type PackRead =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly view: PackView }
  | { readonly kind: 'failed'; readonly message: string };

/** Starting Clean up: a run that began, or why none did. */
type CleanUpStart =
  | { readonly kind: 'started'; readonly job: PackCleanUpJob }
  | { readonly kind: 'refused'; readonly message: string };

/** Reading one clean-up run: its state (and rewrite), or why it could not be read. */
type CleanUpJobRead =
  | { readonly kind: 'read'; readonly result: PackCleanUpJobResult }
  | { readonly kind: 'failed'; readonly message: string };

/** An accept or an undo: what the daemon did, or why it did not. */
type RoutingWrite =
  | { readonly kind: PackRoutingWriteResult['outcome']; readonly message: string }
  | { readonly kind: 'refused'; readonly message: string };

export interface MachinePack {
  readonly read: PackRead;
  saveConfig(patch: PackConfigPatch): Promise<PackSave>;
  /** Write the owner's routing prompt; `null` (or blank words) removes it so the default applies. */
  savePrompt(prompt: string | null): Promise<PackSave>;
  /** Start a clean-up ferret. Spends one model run, so only a person's press calls it. */
  cleanUp(request: PackCleanUpRequest): Promise<CleanUpStart>;
  /** One clean-up run and its rewrite; read only while a person watches it. */
  readJob(jobId: string): Promise<CleanUpJobRead>;
  accept(request: PackRoutingAcceptRequest): Promise<RoutingWrite>;
  undo(): Promise<RoutingWrite>;
  /** Reads the machine's pack settings again: what a page does once the file that waited is answered, here or elsewhere. */
  refresh?(): Promise<void>;
}

export function useMachinePack(client: PacksClient, configFiles: ConfigFiles): MachinePack {
  const api = useMemo(() => endpointsClient(PacksEndpoints, client), [client]);
  const { value, refresh } = useRead(
    async (call): Promise<PackRead> => {
      try {
        return { kind: 'ready', view: await api.view(call) };
      } catch (cause) {
        return { kind: 'failed', message: refusalSentence(cause) };
      }
    },
    [api],
  );
  const read: PackRead = value ?? { kind: 'loading' };
  const files = useRef(packFiles(configFiles.text));
  files.current = packFiles(configFiles.text);
  const store = useRef(configFiles);
  store.current = configFiles;

  const write = useCallback(
    async (edit: (text: string) => string | null): Promise<PackSave> => {
      try {
        const file = await readPacksText(store.current);
        const text = edit(file.text);
        if (text === null)
          return { kind: 'refused', message: 'packs.yaml has a problem; fix it in the Files panel first.' };
        const written = await writePacksText(store.current, text, file.etag);
        // What is in effect is the daemon's to say, so the view is read again rather than guessed.
        void refresh();
        return written.outcome === 'pending'
          ? {
              kind: 'pending',
              message: waitingChangeWords(written.changes ?? []),
            }
          : { kind: 'applied' };
      } catch (cause) {
        return { kind: 'refused', message: refusalSentence(cause) };
      }
    },
    [refresh],
  );

  const saveConfig = useCallback(
    async (patch: PackConfigPatch) => await write(text => files.current.withPackConfig(text, patch)),
    [write],
  );
  const savePrompt = useCallback(
    async (prompt: string | null) => await write(text => files.current.withRoutingPrompt(text, prompt)),
    [write],
  );

  const cleanUp = useCallback(
    async (request: PackCleanUpRequest): Promise<CleanUpStart> => {
      try {
        const started = await api.cleanUp({ body: request });
        // A started run is shown on the view as `cleanUp.job`, so the view is read again.
        void refresh();
        return started.outcome === 'started'
          ? { kind: 'started', job: started.job }
          : { kind: 'refused', message: started.message };
      } catch (cause) {
        return { kind: 'refused', message: refusalSentence(cause) };
      }
    },
    [api, refresh],
  );
  const readJob = useCallback(
    async (jobId: string): Promise<CleanUpJobRead> => {
      try {
        return { kind: 'read', result: await api.job({ params: { jobId } }) };
      } catch (cause) {
        return { kind: 'failed', message: refusalSentence(cause) };
      }
    },
    [api],
  );
  const routingWrite = useCallback(
    async (run: () => Promise<PackRoutingWriteResult>): Promise<RoutingWrite> => {
      try {
        const done = await run();
        void refresh();
        return { kind: done.outcome, message: done.message };
      } catch (cause) {
        return { kind: 'refused', message: refusalSentence(cause) };
      }
    },
    [refresh],
  );
  const accept = useCallback(
    async (request: PackRoutingAcceptRequest) => await routingWrite(async () => await api.accept({ body: request })),
    [api, routingWrite],
  );
  const undo = useCallback(async () => await routingWrite(async () => await api.undo()), [api, routingWrite]);

  return { read, saveConfig, savePrompt, cleanUp, readJob, accept, undo, refresh };
}
