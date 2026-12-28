import { createElement } from 'react';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { AntigravityLeftSchema, AntigravitySignInSchema, AntigravityUsageSchema } from '../contract/index.ts';
import { AntigravityLeftPanel } from './features/left-panel.tsx';
import { AntigravitySignInPanel, type AntigravitySignInApi } from './features/sign-in-panel.tsx';

export default implementApp(manifest, {
  build: ({ client }) => {
    const api: AntigravitySignInApi = {
      read: async () =>
        AntigravitySignInSchema.parse(await client.call('GET /v1/antigravity/sign-in', { quiet: true })),
      start: async () => AntigravitySignInSchema.parse(await client.call('POST /v1/antigravity/sign-in')),
      submit: async code =>
        AntigravitySignInSchema.parse(await client.call('POST /v1/antigravity/sign-in/code', { body: { code } })),
      cancel: async () => AntigravitySignInSchema.parse(await client.call('DELETE /v1/antigravity/sign-in')),
      usage: async () => AntigravityUsageSchema.parse(await client.call('GET /v1/antigravity/usage', { quiet: true })),
    };
    // Onboarding's Sign in page mounts this for Antigravity, in place of telling a person to find a terminal.
    return {
      panels: {
        'sign-in': props => {
          // The page that mounts this hands plain props (the shell's panel props are open): one callback, "signed in".
          const given: Readonly<Record<string, unknown>> = { ...props };
          const onSignedIn = typeof given.onSignedIn === 'function' ? (given.onSignedIn as () => void) : undefined;
          return createElement(AntigravitySignInPanel, { api, onSignedIn });
        },
        // The Logins list and Status: what is left, or nothing at all where nobody can say that this machine is signed in.
        left: props => {
          const given: Readonly<Record<string, unknown>> = { ...props };
          return createElement(AntigravityLeftPanel, {
            read: async look =>
              AntigravityLeftSchema.parse(
                await client.call('GET /v1/antigravity/usage', { query: { look }, quiet: true }),
              ),
            look: given.look === 'status' ? 'status' : 'list',
            ...(typeof given.onShown === 'function'
              ? { onShown: given.onShown as (tool: string, shown: boolean) => void }
              : {}),
          });
        },
      },
    };
  },
});
