/**
 * The `onboarding.step` panel of the "Sign in" page, made for one machine's client (drawn by the setup flow). It reads, mounts
 * and listens; every sign-in itself is Logins' panel for that tool, mounted inline, so no token, code or address ever passes
 * through this page (`docs/design/harness-login.md`): the same routes and the same passkey step-up as Settings › Logins.
 */
import { PanelSlot, daemonOfClient } from '@ferretry/app';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import {
  CLAUDE_CODE_SIGN_IN_SLOT,
  CODEX_SIGN_IN_SLOT,
  LoginChanged,
  LoginListSchema,
} from '@ferretry/plugin-logins/contract';
import { type ReactNode, useCallback, useMemo } from 'react';
import { z } from 'zod';
import { HarnessViewSchema } from '../../../contract/index.ts';
import { BUILTIN_ROW } from '../agents/agents-model.ts';
import { ensureBuiltinRuntimes } from './builtin-runtimes.ts';
import { poolFilesOf } from './pool-files.ts';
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
    z
      .object({ harnesses: z.array(HarnessViewSchema).optional() })
      .parse(await client.call('GET /v1/onboarding', { quiet: true })).harnesses ?? [];
  const readLogins = async () => LoginListSchema.parse(await client.call('GET /v1/logins', { quiet: true }));
  const subscribe = (onChange: () => void) => client.subscribe(LoginChanged, onChange);
  const pools = poolFilesOf(client);
  // Next makes the built-in agent's runtime(s) for the key login that made its row Ready. The login's chosen model is not read here yet (a gap
  // until Logins' keys-only panel says which it chose): no model is the safe answer, strict only.
  const makeRuntimes = (loginId: string) => ensureBuiltinRuntimes(client, { loginId, model: undefined });
  return function SignInPanel({ step }: PanelProps): ReactNode {
    const daemon = daemonOfClient(client);
    const flowOf = useCallback<FlowOf>(
      (row, way, onAct) => {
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
        const opens = OPENS[row.key];
        if (daemon === undefined || opens === undefined) return null;
        return way === 'sign-in' ? (
          // The press on the row already said "sign in": the flow starts, and its idle press is the footer's primary.
          <PanelSlot daemon={daemon} slot={opens.slot} props={{ onAct, autoStart: true }} />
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
    const stable = useMemo(() => ({ readTools, readLogins, subscribe, pools, makeRuntimes }), []);
    return <SignInPage step={step} {...stable} flowOf={flowOf} />;
  };
}
