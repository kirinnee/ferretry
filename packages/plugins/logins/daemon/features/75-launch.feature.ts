import { err } from '@ferretry/std';
import {
  LOGINS_CONFIG,
  halfOfHarness,
  keyToolAddressSentence,
  opencodeAddressChanged,
  opencodeAddressSentence,
  opencodeKeyMissing,
  restingHalfSentence,
  restingHalves,
  standsAtPresetAddress,
} from '../../contract/index.ts';
import { environmentTemplates } from '../lib/profile-templates.ts';
import { ferretryLaunchRefusal, isFerretryKey, planProvider, plannable } from '../lib/provider-plan/index.ts';
import { ambiguousLoginSentence, credentialHarnessKeys, loginOwner, SPENDER_TOOLS } from '../lib/shared/halves.ts';
import { credentialOf, takesAddress } from '../lib/shared/credential.ts';
import { supportedKindOfKey } from '../lib/shared/harness.ts';
import { keyToolOf } from '../lib/shared/key-tools.ts';
import { type LoginsFeature, built } from './types.ts';

/**
 * WHAT A LAUNCH ASKS OF A LOGIN: whether a harness may spend it, the built-in agent's provider plan, the environment
 * templates Runtimes reads and the stores a person-run wrapper signs in through. Read live from each login's own file,
 * kept nowhere.
 */
export default {
  id: 'launch',
  register: f => {
    const { kernel, files, late } = f;
    return {
      port: {
        launchRefusal: async (id, harness) => {
          const file = files().get(id);
          const fileKind = file === undefined ? undefined : supportedKindOfKey(file.harness);
          if (
            file !== undefined &&
            fileKind !== undefined &&
            loginOwner({ ...file, harness: fileKind }).kind === 'ambiguous'
          )
            return ambiguousLoginSentence(id);
          // The built-in agent spends what a provider plan can be made from, or says in one sentence why not.
          if (isFerretryKey(harness)) return ferretryLaunchRefusal(id, file);
          // OpenCode on a login at another address than its preset's: asked first, before any other half of the login can answer for it.
          if (
            harness === 'opencode' &&
            file !== undefined &&
            file.store === 'environment' &&
            opencodeAddressChanged(file)
          )
            return opencodeAddressSentence(file);
          // A tool that talks to one maker alone (dsh) is asked the same question.
          if (keyToolOf(harness) !== undefined && file?.store === 'environment' && !standsAtPresetAddress(file))
            return keyToolAddressSentence(file, harness);
          // The half nobody typed, at the maker beside another address: asked before a ferret is started or restarted.
          const half = halfOfHarness(harness);
          if (half !== undefined && file?.store === 'environment' && restingHalves(file).includes(half))
            return restingHalfSentence(file, half);
          const toolOnly =
            file !== undefined &&
            fileKind !== undefined &&
            credentialHarnessKeys({ ...file, harness: fileKind }).some(key => SPENDER_TOOLS.includes(key));
          if (supportedKindOfKey(harness) !== undefined && !toolOnly) return undefined;
          if (harness !== 'opencode' || toolOnly) {
            const kind = file === undefined ? undefined : supportedKindOfKey(file.harness);
            return file !== undefined &&
              kind !== undefined &&
              credentialHarnessKeys({ ...file, harness: kind }).includes(harness)
              ? undefined
              : `Login ${id} cannot be spent by ${harness}`;
          }
          if (file === undefined) return 'Choose an API-key or endpoint login for OpenCode';
          if (file.store === 'environment' && opencodeKeyMissing(file))
            return `Login ${id} gives OpenCode no provider key; add its OpenCode key in the login's environment`;
          return file.store === 'environment'
            ? undefined
            : 'OpenCode refuses subscription sign-ins, including Anthropic Claude subscriptions; choose an API key or endpoint login';
        },
        // Names only (the wire and the variables that hold the key and the address), read from the login's own file.
        providerPlan: async id => {
          const file = files().get(id);
          const login = file === undefined ? undefined : plannable(file);
          return login === undefined
            ? err(`there is no login named ${id} the built-in agent can spend`)
            : planProvider(id, login);
        },
        // Read live from each login's own file, kept nowhere: Runtimes asks on every read of its model.
        environmentTemplates: async () =>
          environmentTemplates(files(), id => kernel.config.fileState(LOGINS_CONFIG, id).state),
        // The stores a person-run wrapper signs in through: the one projection a ferret's launch also uses.
        launchStores: () => built(late.credentials, 'credentials service').launchStores(),
        signInKinds: async () => await built(late.signInKinds, 'store kinds')(),
        signInAddresses: async () =>
          Object.fromEntries(
            [...files()].flatMap(([id, file]) =>
              file.address !== undefined && takesAddress(credentialOf(file)) ? [[id, file.address] as const] : [],
            ),
          ),
      },
    };
  },
} satisfies LoginsFeature;
