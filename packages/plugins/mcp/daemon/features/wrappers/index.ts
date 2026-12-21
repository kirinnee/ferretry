import type { KernelPorts } from '@ferretry/kernel/contract';
import { mintedValueOf, type SecretName } from '@ferretry/core-vault/contract';
import { milliseconds } from '@ferretry/std';
import {
  MCP_WRAPPER_CONFIG,
  McpSignInChanged,
  McpWrapperAddressSchema,
  type McpOAuthSignedOut,
} from '../../../contract/index.ts';
import { chosenWrapperLauncher } from '../../adapters/link-launcher.ts';
import { SpawnWrapperLauncher, wrapperCommand } from '../../adapters/wrapper-process.ts';
import { McpWrappers } from '../../lib/wrapper/directory.ts';
import type { McpOAuthService } from '../../lib/oauth/service.ts';

/** What a sign-out says when the server's old wrapper could not be confirmed ended in time: it was signed out here, and the wrapper keeps being ended. */
const WRAPPER_NOT_ENDED =
  'The sign-in is removed, but the server’s old wrapper could not be confirmed ended yet. Ferretry keeps ending it.';

export interface WrappersFeatureDeps {
  readonly kernel: Pick<KernelPorts, 'clock' | 'hosted' | 'log' | 'spawn' | 'config' | 'lifecycle' | 'events'>;
  readonly oauth: Pick<McpOAuthService, 'renewAhead' | 'signInRequired' | 'accessExpiry'>;
  readonly vault: Parameters<typeof mintedValueOf>[0];
  /** The daemon's own executable, which the fallback launcher starts a wrapper from. */
  readonly execPath: string;
  /** 32 random bytes, base64url. */
  readonly credential: () => string;
}

export interface WrappersFeature {
  readonly wrappers: McpWrappers;
  /** A sign-in was finished or renewed: tell the sign-in subscribers, and give a parked or running wrapper the store's answer. */
  signInChanged(component: string): void;
  /**
   * A sign-in ENDED (`out` is the sign-in service's answer): its wrapper is ended, not told, and waited for, so "signed out" is not
   * said while a wrapper may still hold the token. An end that could not be confirmed in time says so on the answer.
   */
  signedOut(component: string, out: McpOAuthSignedOut): Promise<McpOAuthSignedOut>;
}

/**
 * THE WRAPPERS: one child per signed-in remote server, holding its token. The daemon is the source of truth: a wrapper is handed the
 * token the Vault holds (read back through the one getter this plugin has, for a secret it minted) over its control channel, and asks
 * here to renew it. Each start runs in this machine's Tail host while it is up and in the daemon otherwise (FT-22).
 */
export function wrappersFeature(deps: WrappersFeatureDeps): WrappersFeature {
  const { kernel, oauth, vault } = deps;
  const clock = {
    nowMs: () => kernel.clock.nowMs(),
    after: (delayMs: number, fn: () => void) => kernel.clock.after(milliseconds(delayMs), fn),
  };
  const tailHost = chosenWrapperLauncher({
    hosted: kernel.hosted,
    clock,
    say: line => kernel.log.warn(line),
    fallback: new SpawnWrapperLauncher(kernel.spawn, wrapperCommand(deps.execPath)),
  });
  const wrappers = new McpWrappers({
    launcher: tailHost.launcher,
    clock,
    address: () => kernel.config.file(MCP_WRAPPER_CONFIG) ?? McpWrapperAddressSchema.parse({}),
    credential: deps.credential,
    tokens: access => ({
      renew: async () => await oauth.renewAhead(access as SecretName),
      current: async () => {
        const name = access as SecretName;
        const needs = await oauth.signInRequired(name);
        const token = needs === undefined ? (await mintedValueOf(vault)?.mintedValue(name))?.trim() : undefined;
        if (token === undefined || token === '')
          return {
            unavailable: 'The sign-in to this server can no longer be renewed. Sign in to it again in Ferretry.',
          };
        const expiresAt = await oauth.accessExpiry(name);
        return { token, ...(expiresAt === undefined ? {} : { expiresAt }) };
      },
    }),
  });
  kernel.lifecycle.onStop(() => {
    wrappers.stopAll();
    tailHost.close();
  });
  return {
    wrappers,
    signInChanged: component => {
      kernel.events.publish(McpSignInChanged, { component });
      void wrappers.signInChanged(component).catch(() => undefined);
    },
    signedOut: async (component, out) => {
      kernel.events.publish(McpSignInChanged, { component });
      const ended = await wrappers.signedOut(component).catch(() => false);
      return ended ? out : { ...out, note: WRAPPER_NOT_ENDED };
    },
  };
}
