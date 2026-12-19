/**
 * A PROJECT'S SETTINGS FILE, READ FOR A SCREEN (B5-19 S11): the project page needs two facts from it (whether the setup was
 * finished, and the runtime a "Start a ferret here" begins with), and says nothing about either until it has read the file.
 * A file that cannot be read is `failed` with the sentence, never "no settings": unknown is not empty.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectSettings } from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { readProjectSettings } from '../../lib/settings-api.ts';

export type ProjectSettingsReading =
  | { readonly phase: 'reading' }
  | { readonly phase: 'failed'; readonly message: string }
  | { readonly phase: 'ready'; readonly settings: ProjectSettings };

export function useProjectSettings(
  client: ProjectsClient,
  projectId: string,
): { readonly reading: ProjectSettingsReading; readonly reload: () => void } {
  const [reading, setReading] = useState<ProjectSettingsReading>({ phase: 'reading' });
  // A newer read, or leaving the page, makes an older read's answer stale.
  const ticket = useRef(0);
  // A read again keeps what it had until the new answer lands (a banner must not blink away and back).
  const read = useCallback(() => {
    const mine = ++ticket.current;
    readProjectSettings(client, projectId).then(
      view => ticket.current === mine && setReading({ phase: 'ready', settings: view.settings }),
      (cause: unknown) => ticket.current === mine && setReading({ phase: 'failed', message: reasonOf(cause) }),
    );
  }, [client, projectId]);
  useEffect(() => {
    read();
    return () => {
      ticket.current += 1;
    };
  }, [read]);
  return { reading, reload: read };
}
