import { LoginsToolRenewals } from '../../contract/index.ts';
import { StateLoginHealth } from '../adapters/credentials/state-login-health.ts';
import { registerHealth } from '../lib/health/index.ts';
import { ToolRenewals } from '../lib/health/tools.ts';
import { type LoginsFeature, built } from './types.ts';

/**
 * LOGIN HEALTH: the job that keeps each login's sign-in counter and ended level, renewing a login with its harness's own
 * command. It is built once the credentials service it reads through exists; rows and kinds reach it lazily through
 * `late.health`.
 */
export default {
  id: 'health',
  register: f => {
    const credentials = built(f.late.credentials, 'credentials service');
    f.late.health = registerHealth(f.daemon, {
      catalog: built(f.late.catalog, 'logins catalog'),
      status: built(f.late.status, 'status service'),
      renew: id => credentials.renewAhead(id),
      forgetLists: () => credentials.forgetKeptLists(),
      store: new StateLoginHealth(f.kernel.state),
      // After the agent logins, in the same pass: the installed tools (W1-20 part B). MCP servers join here later.
      groups: [
        new ToolRenewals({
          // Looked up on every pass: with nothing in the slot (no Tools) there is no tool to renew.
          tools: () => {
            const source = f.hooks.provider(LoginsToolRenewals, 'tools');
            return source === 'unavailable' ? undefined : source;
          },
          clock: f.kernel.clock,
          warn: (message, fields) => f.kernel.log.warn(message, fields),
        }),
      ],
    });
    return undefined;
  },
} satisfies LoginsFeature;
