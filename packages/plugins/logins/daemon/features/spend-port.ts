import { type Needer, neederMayReach } from '@ferretry/kernel/manifest';
import { CredentialPlacementSchema, OutboundHttpRequestSchema } from '@ferretry/core-vault/contract';
import type { LoginsApi } from '../../contract/index.ts';
import { spendHostsOf, spendableHosts, spendSecretOf } from '../lib/credentials/spend-secret.ts';
import { type LoginsContext, type SharedLoginsApi, built } from './types.ts';

/**
 * THE PORT EACH PLUGIN IS HANDED (§3.7), built once per needing plugin by the kernel. Every read is shared (`shared`, the
 * members the features added); the one call that spends a key is held to the CALLER's own manifest network as well as to
 * the login's own hosts, so a piece that declares no host (Runtimes) reaches none, and Usage reaches only the hosts it declares.
 *
 * A login's key on ONE request (Usage's quota read): the secret is read from the login's OWN record, never from the
 * caller, and so is the host: the allowance is {@link spendHostsOf} (today's keyed Test rule), and a host the caller
 * names outside it is dropped. The Vault then holds this plugin to the secrets it declares or an owner-written record
 * names, and to its own network. Everything the caller passed is copied ONCE here and only the copy is used.
 *
 * An own account's sign-in file goes to the plugin of its own tool alone: WHO asks is the kernel's `needer.id`, and no caller can name itself.
 */
export const loginsPortFor =
  (f: LoginsContext, shared: SharedLoginsApi) =>
  (needer: Needer): LoginsApi => ({
    ...shared,
    toolLoginCredential: async id => await built(f.late.toolLogins, 'own accounts').lend(needer.id, String(id)),
    authorizeFetch: async (loginId, variable, hostAllowlist, request, placement) => {
      const credentials = built(f.late.credentials, 'credentials service');
      const id = String(loginId);
      const key = String(variable);
      const named = [...hostAllowlist].map(String);
      // Parsed ONCE into plain data (S162): the request the Vault is handed is this copy, never the caller's object.
      const asked = OutboundHttpRequestSchema.safeParse(request);
      const placed = placement === undefined ? undefined : CredentialPlacementSchema.safeParse(placement);
      if (!asked.success || (placed !== undefined && !placed.success)) return { kind: 'refused' };
      const login = (await credentials.list()).logins.find(candidate => candidate.id === id);
      const name = spendSecretOf(login, key);
      if (name === undefined) return { kind: 'refused' };
      const hosts = spendableHosts(spendHostsOf(login, await credentials.presets()), named, hostname =>
        neederMayReach(needer, hostname),
      );
      if (hosts.length === 0) return { kind: 'refused' };
      return await f.needs.vault.authorizeFetch(name, hosts, asked.data, placed?.data);
    },
  });
