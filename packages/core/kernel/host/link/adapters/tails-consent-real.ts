import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import type { GeneratedHosted } from '../../generated-registry.ts';
import { homeOf } from '../../settings.ts';
import { savedDaemon, tailsLinkFolder } from '../lib/tails-link.ts';
import { runTailsConsent, type TailsConsentPorts } from '../lib/tails-consent.ts';
import { consentPlaces, consentStore, hostLogins } from './consent-files.ts';
import { nodeFiles } from './tails-link-real.ts';

/** The real disk and user `fyd tails allow` runs on. `args` are the words after `tails`. */
export function realTailsConsentPorts(args: readonly string[], registry: GeneratedHosted): TailsConsentPorts {
  const home = homeOf(process.env, homedir()).value;
  return {
    args,
    user: userInfo().username,
    daemon: async () =>
      savedDaemon(await nodeFiles.read(join(tailsLinkFolder(home), 'link.json')).catch(() => undefined)),
    store: consentStore(tailsLinkFolder(home)),
    places: consentPlaces(homedir(), home, process.env),
    logins: hostLogins(registry.tailHalves, homedir(), process.env),
    say: line => void process.stderr.write(`fyd tails: ${line}\n`),
  };
}

/** `fyd tails allow | deny | allowed` on this machine; the exit code is the process's. */
export async function runRealTailsConsent(args: readonly string[], registry: GeneratedHosted): Promise<number> {
  return await runTailsConsent(realTailsConsentPorts(args, registry));
}
