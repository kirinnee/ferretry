/**
 * The `onboarding.step` panel of the "Sign in" page, made for one machine's client (drawn by the setup flow). It reads, mounts
 * and listens; every sign-in itself is Logins' panel for that tool, mounted inline, so no token, code or address ever passes
 * through this page (`docs/design/harness-login.md`): the same routes and the same passkey step-up as Settings › Logins.
 */
import { PanelSlot, daemonOfClient } from '@ferretry/app';
import { endpointsClient, type PanelProps, type PluginClient } from '@ferretry/kernel/manifest';
import {
  CLAUDE_CODE_SIGN_IN_SLOT,
  CODEX_SIGN_IN_SLOT,
  LoginChanged,
  LoginListSchema,
  MISSING_TOOL_SLOT,
} from '@ferretry/plugin-logins/contract';
import { ensureOwnSignInRuntime, MachineViewSchema } from '@ferretry/plugin-runtimes/contract';
import { type ReactNode, useCallback, useMemo } from 'react';
import { OnboardingEndpoints } from '../../../contract/index.ts';
import { type FoundSetup, findSetup, takeSetup } from '../found-setup/found-setup.ts';
import { ensureBuiltinRuntimes } from './builtin-runtimes.ts';
import { BUILTIN_ROW } from './sign-in-model.ts';
import { type FlowOf, SignInPage } from './sign-in-page.tsx';

/** What each tool opens: its own sign-in slot (Logins fills it), and the subject that locks Logins' add-login panel to its keys. */
const OPENS: Readonly<Record<string, { readonly slot: string; readonly keys: string }>> = {
  'claude-code': { slot: CLAUDE_CODE_SIGN_IN_SLOT, keys: 'keys:claude' },
  codex: { slot: CODEX_SIGN_IN_SLOT, keys: 'keys:codex' },
};

/** The subject that locks Logins' add-login panel to the built-in agent's keys (`keys:<harness key>`; both of its keys take the same kinds). */
const BUILTIN_KEYS_SUBJECT = 'keys:ferretry-strict';

export function createSignInPanel(client: PluginClient) {
  const readTools = async () =>
    (await endpointsClient(OnboardingEndpoints, client).view({ quiet: true })).harnesses ?? [];
  const readLogins = async () => LoginListSchema.parse(await client.call('GET /v1/logins', { quiet: true }));
  /** The absolute command this machine resolves for a tool (`GET /v1/runtimes/machine`: nothing is run to find it), or nothing when it cannot say. */
  const commandOf = async (key: string): Promise<string | undefined> =>
    MachineViewSchema.parse(await client.call('GET /v1/runtimes/machine', { quiet: true })).tools.find(
      tool => tool.harness === key,
    )?.command;
  const subscribe = (onChange: () => void) => client.subscribe(LoginChanged, onChange);
  // Next makes the built-in agent's runtime(s) for the key login that made its row Ready. The login's chosen model is not read here yet (a gap
  // until Logins' keys-only panel says which it chose): no model is the safe answer, strict only.
  const makeRuntimes = (loginId: string) => ensureBuiltinRuntimes(client, { loginId, model: undefined });
  const makeOwnRuntime = (tool: { readonly key: string; readonly label: string }) =>
    ensureOwnSignInRuntime(client, tool);
  const readFound = () => findSetup(client);
  const takeFound = (found: FoundSetup) => takeSetup(client, found);
  return function SignInPanel({ step }: PanelProps): ReactNode {
    const daemon = daemonOfClient(client);
    const flowOf = useCallback<FlowOf>(
      (row, way, refresh, extra, useKey) => {
        // A ticked tool that is not on this machine: its install card, and the page moves on to its sign-in once the tool is here.
        if (row.state.kind === 'missing')
          return daemon === undefined ? null : (
            <span className="contents" data-sign-in-install={row.key}>
              <PanelSlot
                daemon={daemon}
                slot={MISSING_TOOL_SLOT}
                props={{
                  harness: row.key,
                  label: row.label,
                  onInstalled: refresh,
                  onChecked: (here: boolean | undefined) => {
                    if (here === true) refresh();
                  },
                }}
              />
            </span>
          );
        // The built-in agent takes keys only: Logins' add-a-login panel locked to its keys (API key, proxy or endpoint; no sign-in press).
        if (row.key === BUILTIN_ROW)
          return daemon === undefined ? null : (
            <span className="contents" data-sign-in-builtin-keys="">
              <PanelSlot
                daemon={daemon}
                slot="settings"
                include={ref => ref.plugin === 'logins' && ref.id === 'add-login'}
                subject={BUILTIN_KEYS_SUBJECT}
              />
            </span>
          );
        // Antigravity's own panel (its plugin fills it): the daemon drives agy's sign-in, so a phone can finish it.
        if (row.key === 'antigravity')
          return daemon === undefined ? null : (
            <span className="contents" data-sign-in-antigravity="">
              <PanelSlot
                daemon={daemon}
                slot="settings"
                include={ref => ref.plugin === 'antigravity' && ref.id === 'sign-in'}
              />
            </span>
          );
        if (daemon === undefined) return null;
        // A tool whose own plugin signs in (Kiro): that plugin's panel, found by the tool's key. It tells the page when it is done.
        if (row.ownSignIn === true && way === 'sign-in')
          return (
            <span className="contents" data-sign-in-own={row.key}>
              <PanelSlot
                daemon={daemon}
                slot="settings"
                include={ref => ref.plugin === row.key && ref.id === 'sign-in'}
                props={{ onSignedIn: refresh, onUseKey: useKey }}
              />
            </span>
          );
        const opens = OPENS[row.key];
        // Any other tool that needs a login (OpenCode, ..., or Kiro by a key) has no sign-in slot of its own here: it gets Logins' add-login panel locked
        // to ITS keys, so the row is never an empty line a person cannot act on.
        if (opens === undefined)
          return (
            <span className="contents" data-sign-in-keys={row.key}>
              <PanelSlot
                daemon={daemon}
                slot="settings"
                include={ref => ref.plugin === 'logins' && ref.id === 'add-login'}
                subject={`keys:${row.key}`}
              />
            </span>
          );
        return way === 'sign-in' ? (
          // The press on the row already said "sign in": the sign-in is prepared as the page opens, and the footer is only Next.
          <PanelSlot
            key={row.key}
            daemon={daemon}
            slot={opens.slot}
            props={{ setup: true, ...(extra === undefined ? {} : { extra }) }}
          />
        ) : (
          <PanelSlot
            daemon={daemon}
            slot="settings"
            include={ref => ref.plugin === 'logins' && ref.id === 'add-login'}
            subject={opens.keys}
          />
        );
      },
      [daemon],
    );
    const stable = useMemo(
      () => ({ readTools, readLogins, subscribe, commandOf, makeRuntimes, makeOwnRuntime, readFound, takeFound }),
      [],
    );
    return <SignInPage step={step} {...stable} flowOf={flowOf} />;
  };
}
