import {
  LoginChanged,
  LOGINS_CONFIG,
  LoginsToolSignIn,
  LoginsUsedBy,
  OWN_ACCOUNT_TOOLS,
  TOOL_LOGINS_CONFIG,
} from '../../contract/index.ts';
import type { LoginId, ToolLoginFile } from '../../contract/index.ts';
import { ToolLoginFolders } from '../adapters/credentials/tool-login-folder.ts';
import { toolLoginFiles } from '../lib/config.ts';
import { toolLoginRoutes } from '../lib/routes/tool-logins.ts';
import { keptRecordNames } from '../lib/tool-logins/kept-records.ts';
import { ToolLoginService } from '../lib/tool-logins/service.ts';
import type { LoginsFeature } from './types.ts';

/** OWN ACCOUNTS of the tools that sign in by themselves: their list, their changes and the door to an account's sign-in. */
export default {
  id: 'tool-logins',
  register: f => {
    const { kernel, hooks, files, late, uses } = f;
    const { config, events } = kernel;
    const whole = (file: ToolLoginFile): string => `${JSON.stringify(file, null, 2)}\n`;
    const service = new ToolLoginService({
      files: () => toolLoginFiles(config),
      free: id => config.fileState(TOOL_LOGINS_CONFIG, id).state === 'absent',
      otherLogin: id => files().has(id) || config.fileState(LOGINS_CONFIG, id).state !== 'absent',
      toolName: tool => uses.ferrets.current()?.harnessFacts(tool)?.displayName ?? tool,
      signIn: tool => {
        const key = OWN_ACCOUNT_TOOLS.find(known => known === tool);
        const found = key === undefined ? 'unavailable' : hooks.provider(LoginsToolSignIn, key);
        return found === 'unavailable' ? undefined : found;
      },
      folders: new ToolLoginFolders(kernel.roots.root('credentials'), kernel.roots),
      usedBy: async id => {
        const users = hooks.provider(LoginsUsedBy, 'runtimes');
        if (users === 'unavailable') throw new Error('nothing answers which runtimes use a login');
        return await users.of(id);
      },
      ferretOn: async id => {
        const ferrets = await uses.ferrets
          .current()
          ?.list()
          .catch(() => undefined);
        return ferrets === undefined || ferrets.some(ferret => ferret.login === id && ferret.state !== 'stopped');
      },
      keptOn: async id => await keptRecordNames(uses.ferrets.current(), id),
      // `absent`: a file that appeared at the same moment is never written over.
      create: async (id, file) =>
        await config.writeAsCaller(TOOL_LOGINS_CONFIG, id, whole(file), { ifMatch: 'absent' }),
      patch: async (id, patch) => await config.writeAsCaller(TOOL_LOGINS_CONFIG, id, { patch }),
      remove: async id => await config.remove(TOOL_LOGINS_CONFIG, id, { refuseIfHeld: true }),
      changed: (id, change) => events.publish(LoginChanged, { loginId: id as LoginId, change }),
      nowMs: () => kernel.clock.nowMs(),
    });
    late.toolLogins = service;
    return {
      routes: toolLoginRoutes(service),
      port: {
        toolLogin: id => service.get(id),
        toolLogins: () => service.all(),
        toolLoginSaid: id => service.said(id),
        adoptToolLogins: async (slots, from) => await service.adopt(slots, from),
        toolLoginRefusal: (id, tool) => service.refusal(id, tool),
      },
    };
  },
} satisfies LoginsFeature;
