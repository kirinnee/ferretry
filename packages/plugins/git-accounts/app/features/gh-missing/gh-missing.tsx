/**
 * "gh IS MISSING ON THIS COMPUTER", with the one press that puts it right: beside the account a project is linked to, and in the one agenda
 * item that asks for it (whose own words say the rest, so only the press stands there). The press opens Settings, Computer tools of exactly
 * this computer, where gh is ticked; only a device with the right to install sees it (that page's own right: `fleet.configure`).
 *
 * Nobody asked for the read, so it opens no passkey prompt; one that fails claims nothing.
 */
import { daemonOfClient, daemonSettingsHref, useRead } from '@ferretry/app';
import { RouteLink, useChangeAuthority } from '@ferretry/app/ui';
import { endpointsClient, type PluginClient, type RendererProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useMemo } from 'react';
import { z } from 'zod';
import { GhProgramEndpoints, NO_GH_KEY } from '../../../contract/index.ts';

const LIMITED = 'This device may not install it. Ask the person who owns this computer.';
/** How often it is looked at again while it is missing: the person installs it in another tab and comes back. */
const LOOK_AGAIN_MS = 15_000;

export function GhMissing({ client, words }: { readonly client: PluginClient; readonly words: boolean }): ReactNode {
  const api = useMemo(() => endpointsClient(GhProgramEndpoints, client), [client]);
  const read = useRead(call => api.program({ ...call, quiet: true }), [api], {
    every: value => (value?.state === 'missing' ? LOOK_AGAIN_MS : undefined),
    onReturn: true,
  });
  const authority = useChangeAuthority(client);
  if (read.value?.state !== 'missing') return null;
  const mayInstall = authority?.kind === 'open' || authority?.kind === 'step-up';
  const { elsewhere } = read.value;
  return (
    <div className="grid min-w-0 justify-items-start gap-sm" data-gh-missing="">
      {words ? (
        <p className="m-0 min-w-0 break-words text-ui text-warn" role="status">
          {elsewhere === undefined
            ? 'gh is missing on this computer. Ferrets need it to open pull requests.'
            : `gh is there (${elsewhere}), but Ferretry uses only one from Homebrew, Nix or the system’s own packages. Ferrets need it to open pull requests.`}
        </p>
      ) : null}
      {mayInstall ? (
        <RouteLink
          className="kt-btn no-underline"
          data-gh-install=""
          to={daemonSettingsHref(daemonOfClient(client) ?? 'this', 'onboarding', 'tools')}
        >
          Install gh
        </RouteLink>
      ) : authority?.kind === 'refused' ? (
        <p className="m-0 text-meta text-muted">{LIMITED}</p>
      ) : null}
    </div>
  );
}

const ValueSchema = z.object({ raiseKey: z.string() });

/** The press in the agenda's item; nothing in any other item this plugin raises. */
export const createGhMissingAsk = (client: PluginClient) =>
  function GhMissingAsk({ value }: RendererProps): ReactNode {
    const parsed = ValueSchema.safeParse(value);
    return parsed.success && parsed.data.raiseKey === NO_GH_KEY ? <GhMissing client={client} words={false} /> : null;
  };
