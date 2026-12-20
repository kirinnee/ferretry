/**
 * Settings › Writing INSIDE THE REAL SETTINGS SHELL: the plugin's real tab declaration and its real body over a fake
 * machine. No daemon, no network. `/d/ws/settings/writing/writing?theme=<family>-<mode>` and
 *   ?state=ok       a plain save is the prompt in effect
 *   ?state=held     a save is written but HELD: the old prompt stays in effect and the screen says so
 *   ?state=refused  a save loses the race (409): the draft is kept and the stored text is shown beside it
 * Everything on screen is made up.
 */
import { renderSettingsShell } from '@ferretry/app/testing/settings-shell';
import { WritingSettings } from '../../../../app/settings.tsx';
import { fakeWritingDocument } from '../../../../contract/testing/index.ts';
import manifest from '../../../../manifest.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'ok';

let document_ = fakeWritingDocument();

const client = {
  call: async (route: string, init?: { body?: unknown }): Promise<unknown> => {
    if (route === 'GET /v1/writing') return structuredClone(document_);
    if (route === 'PUT /v1/writing') {
      const { text } = (init?.body ?? { text: '' }) as { text: string };
      if (state === 'refused') {
        // Someone else saved first: the stored text moved on.
        document_ = {
          ...document_,
          text: 'Titles: two to six words.\nLeave out filler.\n',
          isDefault: false,
          etag: 'e2',
        };
        throw new Error('The writing prompt changed since you read it. Read it again, then save.');
      }
      if (state === 'held') {
        document_ = {
          ...document_,
          held: ['the new words name a secret, which only the owner may add to a configuration'],
          etag: 'e2',
        };
        return { ...structuredClone(document_), inEffect: false };
      }
      document_ = {
        ...document_,
        text: text === '' ? fakeWritingDocument().text : text,
        isDefault: text === '',
        etag: 'e2',
      };
      return { ...structuredClone(document_), inEffect: true };
    }
    throw new Error(`the fake has no route ${route}`);
  },
};

renderSettingsShell({
  manifest,
  bodies: { writing: () => <WritingSettings connection={{ key: 'fake', client: client as never }} /> },
});
