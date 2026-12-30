import { createElement } from 'react';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { KIRO, KiroSignInLookSchema, KiroSignInViewSchema } from '../contract/index.ts';
import { ensureOwnSignInRuntime } from '@ferretry/plugin-runtimes/contract';
import { KiroAccountSignIn } from './features/account-sign-in.tsx';
import { type KiroSignInApi, KiroSignInPanel } from './features/sign-in-panel.tsx';

export default implementApp(manifest, {
  build: ({ client }) => {
    const api: KiroSignInApi = {
      read: async () => KiroSignInViewSchema.parse(await client.call('GET /v1/kiro/sign-in', { quiet: true })),
      look: async () => KiroSignInLookSchema.parse(await client.call('GET /v1/kiro/sign-in/look', { quiet: true })),
      start: async (way, account) =>
        KiroSignInViewSchema.parse(
          await client.call('POST /v1/kiro/sign-in', {
            body: { with: way, ...(account === undefined ? {} : { account }) },
          }),
        ),
      cancel: async () => KiroSignInViewSchema.parse(await client.call('DELETE /v1/kiro/sign-in')),
      use: async use => KiroSignInViewSchema.parse(await client.call('PUT /v1/kiro/sign-in/use', { body: { use } })),
      runtime: async () => await ensureOwnSignInRuntime(client, { key: KIRO, label: 'Kiro' }),
    };
    return {
      panels: {
        // The setup's Sign in page and Add login mount this with plain props: what to do once signed in, and where the keys are.
        'sign-in': props => {
          const given: Readonly<Record<string, unknown>> = { ...props };
          const tell = (name: string) => (typeof given[name] === 'function' ? (given[name] as () => void) : undefined);
          // Logins' card of one own account names it; with no account it is this computer's own sign-in.
          if (typeof given.account === 'string')
            return createElement(KiroAccountSignIn, {
              api,
              account: given.account,
              name: typeof given.name === 'string' ? given.name : given.account,
              onSignedIn: tell('onSignedIn'),
            });
          return createElement(KiroSignInPanel, { api, onSignedIn: tell('onSignedIn'), onUseKey: tell('onUseKey') });
        },
      },
    };
  },
});
