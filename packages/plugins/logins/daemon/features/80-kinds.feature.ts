import type { LoginId } from '../../contract/index.ts';
import { codexCredentialSource } from '../adapters/credentials/codex-credential.ts';
import { loginKinds } from '../lib/kinds.ts';
import { type LoginsFeature, built } from './types.ts';

/** THE FIVE `logins:*` KINDS Ferrets' launch path takes: anthropic, openai, api-key, proxy and endpoint. */
export default {
  id: 'kinds',
  register: f => {
    const { kernel, files, late } = f;
    const credentials = built(late.credentials, 'credentials service');
    const harnessLogin = built(late.harnessLogin, 'harness sign-in');
    const view = built(late.view, 'login view');
    const codexCredential = codexCredentialSource({
      catalog: built(late.catalog, 'logins catalog'),
      store: built(late.store, 'login stores'),
      roots: kernel.roots,
    });
    const own = built(late.toolLogins, 'own accounts');
    const kinds = loginKinds({
      clock: kernel.clock,
      files,
      toolLogins: {
        has: id => !files().has(id) && own.get(id) !== undefined,
        credential: async (id, harness) => {
          const refused = own.refusal(id, harness);
          if (refused !== undefined) return { kind: 'unavailable', sentence: refused };
          const lent = await own.lend(harness, id);
          // Ferrets hands the files beside it on like the ones of a machine sign-in (`MachineCredentialAnswer`).
          return lent.ok ? { kind: 'file', ...lent.value } : { kind: 'unavailable', sentence: lent.error };
        },
      },
      view: id => view(id as LoginId),
      // The hook is Ferrets' trusted launch path (decision 19). Person operations stay on admitted Logins
      // routes; the private orchestration grants no caller standing and is not exported through LoginsApi.
      check: id => credentials.checkForLaunch(id),
      launchStore: id => credentials.launchStore(id),
      accountIds: id => credentials.accountIds(id),
      startSignIn: id => harnessLogin.startForLaunch({ loginId: id as LoginId }),
      signInStatus: flowId => harnessLogin.status(flowId),
      credentialProblem: id => codexCredential.problem(id),
      shareCredential: id => codexCredential.share(id),
      hintEnded: id => late.health?.health.hint(id),
      holdLaunch: async id => (await late.health?.leases.holdLaunch(id)) ?? (() => undefined),
    });
    return {
      hooks: {
        'logins:anthropic': kinds.anthropic,
        'logins:openai': kinds.openai,
        'logins:api-key': kinds['api-key'],
        'logins:proxy': kinds.proxy,
        'logins:endpoint': kinds.endpoint,
      },
    };
  },
} satisfies LoginsFeature;
