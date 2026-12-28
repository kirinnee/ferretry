/**
 * "gh IS MISSING ON THIS COMPUTER", with the one press that puts it right: beside the account a project is linked to, and in the one agenda
 * item that asks for it. The press opens Settings, Computer tools of exactly this computer, where gh is ticked; only a device with the right
 * to install sees it (that page's own right: `fleet.configure`).
 *
 * Nobody asked for the read, so it opens no passkey prompt; one that fails claims nothing.
 */
import { daemonOfClient, daemonSettingsHref, useRead } from '@ferretry/app';
import { RouteLink, useChangeAuthority } from '@ferretry/app/ui';
import { endpointsClient, type PluginClient, type RendererProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useMemo } from 'react';
import { z } from 'zod';
import { type GhProgram, GhProgramEndpoints, NO_GH_KEY } from '../../../contract/index.ts';

const LIMITED = 'This device may not install it. Ask the person who owns this computer.';
/** The way, in the item: the page draws none of an item's own words where a plugin draws its part. */
const THE_WAY = 'Settings, Computer tools installs it, or shows the line to run.';
/** How often it is looked at again while it is missing: the person installs it in another tab and comes back. */
const LOOK_AGAIN_MS = 15_000;

const useGhProgram = (client: PluginClient): GhProgram | undefined => {
  const api = useMemo(() => endpointsClient(GhProgramEndpoints, client), [client]);
  return useRead(call => api.program({ ...call, quiet: true }), [api], {
    every: value => (value?.state === 'missing' ? LOOK_AGAIN_MS : undefined),
    onReturn: true,
  }).value;
};

function InstallGh({ client }: { readonly client: PluginClient }): ReactNode {
  const authority = useChangeAuthority(client);
  if (authority?.kind === 'refused') return <p className="m-0 text-meta text-muted">{LIMITED}</p>;
  if (authority?.kind !== 'open' && authority?.kind !== 'step-up') return null;
  return (
    <RouteLink
      className="kt-btn no-underline"
      data-gh-install=""
      to={daemonSettingsHref(daemonOfClient(client) ?? 'this', 'onboarding', 'tools')}
    >
      Install gh
    </RouteLink>
  );
}

/** Under a linked account: nothing at all while this computer has a `gh` that Ferretry uses. */
export function GhMissing({ client }: { readonly client: PluginClient }): ReactNode {
  const program = useGhProgram(client);
  if (program?.state !== 'missing') return null;
  return (
    <div className="grid min-w-0 justify-items-start gap-sm" data-gh-missing="">
      <p className="m-0 min-w-0 break-words text-ui text-warn" role="status">
        {program.elsewhere === undefined
          ? 'gh is missing on this computer. Ferrets need it to open pull requests.'
          : `gh is there (${program.elsewhere}), but Ferretry uses only one from Homebrew, Nix or the system’s own packages. Ferrets need it to open pull requests.`}
      </p>
      <InstallGh client={client} />
    </div>
  );
}

const ValueSchema = z.object({ raiseKey: z.literal(NO_GH_KEY), why: z.string().optional() });

/** The one item about a missing `gh`: why, the way and the press. Nothing in any other item this plugin raises. */
export const createGhMissingAsk = (client: PluginClient) => {
  function Item({ why }: { readonly why: string | undefined }): ReactNode {
    const program = useGhProgram(client);
    return (
      <div className="grid min-w-0 justify-items-start gap-sm" data-gh-missing="item">
        {why === undefined ? null : <p className="m-0 min-w-0 break-words text-ui text-fg">{why}</p>}
        {program?.state === 'missing' ? (
          <>
            <p className="m-0 text-ui text-muted">{THE_WAY}</p>
            <InstallGh client={client} />
          </>
        ) : null}
      </div>
    );
  }
  return function GhMissingAsk({ value }: RendererProps): ReactNode {
    const parsed = ValueSchema.safeParse(value);
    return parsed.success ? <Item why={parsed.data.why} /> : null;
  };
};
