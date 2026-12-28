/**
 * A KEY CHANGED UNDER A RUNNING FERRET. A login's key is put into the CLI's environment once, at launch, so a ferret keeps the
 * old one however often the stored one changes: its provider refuses it and nothing on the screen says why. Only a restart
 * hands it the new one (`outdatedReasons`).
 *
 * Read from what a launch keeps already, so nothing new is stored: the NAMES of the secrets it referenced, when it was, and
 * when the Vault last wrote each name. Only a name the LOGIN itself refers to counts: a launch references others too (an MCP
 * server's token renews itself every hour), and those must never mark a ferret. FAIL SAFE: whatever cannot be read says no.
 */
import type { Instant } from '@ferretry/std';

export interface ChangedKeyPorts {
  /** The secret names the ferret's last launch referenced, and when that launch was; `undefined` when either is not known. */
  launched(): Promise<{ readonly names: readonly string[]; readonly at: Instant } | undefined>;
  /** The secret names the ferret's login refers to now. */
  loginNames(): Promise<readonly string[]>;
  /** When each stored secret was last written, by name. Never a value. */
  written(): Promise<readonly { readonly name: string; readonly updatedAt: Instant }[]>;
}

/** Whether a key of the ferret's login was written again after the ferret was started with it. */
export async function loginKeyChanged(ports: ChangedKeyPorts): Promise<boolean> {
  const launched = await ports.launched();
  if (launched === undefined || launched.names.length === 0) return false;
  const login = await ports.loginNames();
  const used = new Set(launched.names.filter(name => login.includes(name)));
  if (used.size === 0) return false;
  const since = Date.parse(launched.at);
  return (await ports.written()).some(secret => used.has(secret.name) && Date.parse(secret.updatedAt) > since);
}
