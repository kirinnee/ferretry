import { provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import manifest from '../manifest.ts';
import { harnessOfSubject, keysOfSubject } from './features/add-login-panel.tsx';
import { LoginSignInRequestSource } from './features/sign-in-request/sign-in-request-kind.tsx';
import { harnessSignIn } from './features/harness-sign-in-embed.tsx';
import { addRuntimeLoginPanel, addRuntimeSignInPanel } from './features/add-runtime-slots.tsx';
import { HomeLeftPanel } from './home/home-left-panel.tsx';
import { HomePausedPanel } from './home/home-paused-panel.tsx';
import { HomeSignedOutPanel } from './home/home-signed-out-panel.tsx';
import { FerretSignInPanel, needsInputOf } from './views/ferret-sign-in-panel.tsx';
import { ShowSignInPanel } from './views/show-sign-in-panel.tsx';
import { tokenLoginPanels } from './views/token-login.tsx';
import { AddLoginPanel, LocalModelsSurface, LoginSignInPanel, SignInsTab } from './views.tsx';

/**
 * Logins' app half: the Sign-ins tab (Settings › Logins) and, mounted on their own, its sign-in, add-login,
 * Claude Code and Codex sign-in and local-models panels, plus its two places on a computer’s first page. The harness's own sign-in is
 * driven from here and the daemon holds no token while it runs; a code or address a person pastes goes to the daemon
 * and is kept nowhere. Every call goes through the half's own client by route key.
 */
/** A setup page passes `setup`; the slot props are untyped at the shell, so it checks. */
const setupOf = (props: object): boolean => (props as Readonly<Record<string, unknown>>).setup === true;

export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => ({
      settings: { logins: () => createElement(SignInsTab, { client }) },
      panels: {
        ...tokenLoginPanels(client),
        'sign-ins': () => createElement(SignInsTab, { client }),
        // The subject `harness:codex` / `harness:claude` locks the panel to that tool: Codex's own page never offers Claude Code.
        // A setup page passes `setup`: its sign-in is prepared as the page opens (the button rule); the footer is only Next.
        'add-login': props => {
          const keys = keysOfSubject(props.subject);
          const harness = keys ?? harnessOfSubject(props.subject);
          return createElement(AddLoginPanel, {
            client,
            ...(harness === undefined ? {} : { harness }),
            ...(keys === undefined ? {} : { keysOnly: true }),
            ...(setupOf(props) ? { setup: true } : {}),
          });
        },
        'claude-code-login': props => {
          return createElement(LoginSignInPanel, {
            client,
            harness: 'claude-code',
            ...(props.subject === undefined ? {} : { subject: props.subject }),
            ...(setupOf(props) ? { setup: true } : {}),
          });
        },
        'codex-login': props => {
          return createElement(LoginSignInPanel, {
            client,
            harness: 'codex',
            ...(props.subject === undefined ? {} : { subject: props.subject }),
            ...(setupOf(props) ? { setup: true } : {}),
          });
        },
        // Runtimes' Add runtime page offers these two slots: a login is added and signed in right there.
        'add-runtime-login': props => addRuntimeLoginPanel(client, { ...props }),
        'add-runtime-sign-in': props => addRuntimeSignInPanel(client, { ...props }),
        'local-models': () => createElement(LocalModelsSurface, { client }),
        // A computer's first page (HOME_SLOTS): what is left on every login, and the logins that are signed out.
        left: () => createElement(HomeLeftPanel, { client }),
        'signed-out': () => createElement(HomeSignedOutPanel, { client }),
        paused: () => createElement(HomePausedPanel, { client }),
        // In a chat, above the message box: the sign-in or key this ferret's login waits for, and nothing otherwise.
        'ferret-sign-in': props =>
          createElement(FerretSignInPanel, {
            client,
            toolAsks: needsInputOf({ ...props }),
            ...(props.subject === undefined ? {} : { ferret: props.subject }),
          }),
        // Beside the transcript row of a `fy show sign-in`: the card that command promised the ferret's owner.
        'show-sign-in': props =>
          createElement(ShowSignInPanel, {
            client,
            entry: ({ ...props } as { readonly entry?: unknown }).entry,
            ...(props.subject === undefined ? {} : { ferret: props.subject }),
          }),
        // A harness's first-run "Sign in" page offers a slot each; the sign-in drawn there is this one.
        'claude-code-sign-in': props => harnessSignIn(client, 'claude-code', { ...props }),
        'codex-sign-in': props => harnessSignIn(client, 'codex', { ...props }),
      },
    }),
  }),
  // The Requests window Asks owns draws this machine's ended-login cards (a view that draws nothing).
  { background: { 'sign-in-requests': LoginSignInRequestSource } },
);
