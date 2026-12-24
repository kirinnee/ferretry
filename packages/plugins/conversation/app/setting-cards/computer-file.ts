/**
 * THE COMPUTER'S CONFIGURATION FILE BEHIND A SETTING CARD: read again whenever the daemon says it moved, and written only by
 * the person's own press on Undo, through the person's door (`PUT /v1/config/file`, the kernel's; Gate decides who may, and
 * an Undo that allows more than now is held like any other edit). The YAML reader is fetched when a card first needs it.
 */
import { ConfigChanged } from '@ferretry/kernel/contract';
import { fileWithSetting, type PluginClient, settingInFile } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { type ChangedSetting, isWhatWasSet, type ReadFile } from './computer-lines.ts';

const FileSchema = z.looseObject({
  text: z.string(),
  etag: z.string().min(1),
  state: z.string().default('ok'),
  changed: z
    .looseObject({
      at: z.string(),
      ferret: z.string().optional(),
      found: z.literal(true).optional(),
      settings: z.array(z.looseObject({ name: z.string(), before: z.string().nullable().optional() })),
    })
    // What an Undo needs, and no more: a shape this app does not know gives no card, never a file it can not read.
    .optional()
    .catch(undefined),
});
const PutSchema = z.looseObject({ outcome: z.enum(['applied', 'pending']) });

const yaml = () => import('@ferretry/std/yaml');

type FileClient = Pick<PluginClient, 'call' | 'subscribe'>;

/** `quiet`: a read the page makes by itself, which never opens the passkey prompt. */
async function readFile(client: FileClient, path: string, quiet: boolean) {
  const [{ readConfigText }, answer] = await Promise.all([
    yaml(),
    client.call('GET /v1/config/file', { query: { path }, quiet }),
  ]);
  const file = FileSchema.parse(answer);
  const read = readConfigText(file.text);
  return { ...file, root: read.ok ? read.read.value : undefined, state: read.ok ? file.state : 'invalid' };
}

/** Puts back every old value in one save. Throws a sentence when the file is no longer what the card showed. */
async function putBack(client: FileClient, path: string, settings: readonly ChangedSetting[]): Promise<void> {
  const file = await readFile(client, path, false);
  if (file.state !== 'ok') throw new Error('Nothing was put back: another change of this file comes first.');
  if (settings.some(setting => !isWhatWasSet(setting, settingInFile(setting.here.decl, file.root).value)))
    throw new Error('Nothing was put back: it was changed again just now.');
  const next = settings.reduce<unknown>(
    (root, { here, old }) => fileWithSetting(here.decl, root, old ?? null),
    file.root,
  );
  const { editConfigText } = await yaml();
  const text = editConfigText(file.text, next as Record<string, unknown>, file.root, undefined);
  PutSchema.parse(await client.call('PUT /v1/config/file', { body: { path, text, etag: file.etag } }));
}

export interface ComputerFile {
  /** `undefined` while it is being read; `'refused'` when this device could not read it. */
  readonly file: ReadFile | 'refused' | undefined;
  /** Reads it as the person's own press, which may ask for the passkey. */
  readonly look: () => Promise<void>;
  readonly undo: (settings: readonly ChangedSetting[]) => Promise<void>;
}

export function useComputerFile(client: FileClient, path: string): ComputerFile {
  const [file, setFile] = useState<ReadFile | 'refused'>();
  /** The newest read wins: an older answer that arrives late is dropped. */
  const newest = useRef(0);
  const read = useCallback(
    async (quiet: boolean): Promise<void> => {
      newest.current += 1;
      const mine = newest.current;
      const found = await readFile(client, path, quiet).catch(() => 'refused' as const);
      if (mine === newest.current) setFile(found);
    },
    [client, path],
  );
  useEffect(() => {
    void read(true);
    const stop = client.subscribe(ConfigChanged, frame => {
      if (frame.path === path) void read(true);
    });
    return () => {
      stop();
      newest.current += 1;
    };
  }, [client, path, read]);
  const look = useCallback(() => read(false), [read]);
  const undo = useCallback(
    async (settings: readonly ChangedSetting[]) => {
      try {
        await putBack(client, path, settings);
      } finally {
        await read(true);
      }
    },
    [client, path, read],
  );
  return { file, look, undo };
}
