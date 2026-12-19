import { provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { InputRequestSource } from './features/input/request-kind.tsx';
import { inputRenderer, secretsTab } from './surfaces.tsx';

/**
 * Vault's app half (§2.3), built per machine with that machine's client: the Secrets settings tab (create, replace and
 * delete; only names and instants shown) and the `ask:input` card (the owner's form for a value a ferret asked for).
 *
 * It also gives the one Requests modal (Asks owns it) this machine's input cards: a background view, once per paired
 * machine, that registers Vault's request kind through the shell's request seam and draws nothing itself.
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => ({
      settings: { secrets: secretsTab(client) },
      renderers: { 'ask:input': inputRenderer(client) },
    }),
  }),
  { background: { 'input-requests': InputRequestSource } },
);
