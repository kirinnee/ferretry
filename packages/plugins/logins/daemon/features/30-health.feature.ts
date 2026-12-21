import { StateLoginHealth } from '../adapters/credentials/state-login-health.ts';
import { RenewNowAnswerSchema } from '../../contract/index.ts';
import { registerHealth } from '../lib/health/index.ts';
import { type LoginsFeature, built } from './types.ts';

/**
 * LOGIN HEALTH: the job that keeps each login's sign-in counter and ended level, renewing a login with its harness's own
 * command. It is built once the credentials service it reads through exists; rows and kinds reach it lazily through
 * `late.health`. It also serves the port's `renewNow`: the renew-now door other plugins (Warden) reach through the port.
 */
export default {
  id: 'health',
  register: f => {
    const credentials = built(f.late.credentials, 'credentials service');
    f.late.health = registerHealth(f.daemon, {
      catalog: built(f.late.catalog, 'logins catalog'),
      status: built(f.late.status, 'status service'),
      renew: (id, signal, canStart) => credentials.renewAhead(id, signal, canStart),
      forgetLists: () => credentials.forgetKeptLists(),
      store: new StateLoginHealth(f.kernel.state),
    });
    const registered = f.late.health;
    return {
      port: {
        // The answer is parsed on the way out: a closed word and a closed reason, nothing else can leave this door.
        renewNow: async (id, options) =>
          RenewNowAnswerSchema.parse(await registered.health.renewNow(String(id), String(options.reporter))),
      },
    };
  },
} satisfies LoginsFeature;
