import { LOGINS_CONFIG } from '../../contract/index.ts';
import { StateLoginHealth } from '../adapters/credentials/state-login-health.ts';
import { loginFileInEffect } from '../lib/config.ts';
import { addressOf, credentialOf } from '../lib/shared/credential.ts';
import { StateNoticeMemory, autoMoveAnswers, loginNoticeReader, registerNotices } from '../lib/notices/index.ts';
import { type LoginsFeature, built } from './types.ts';

/** The one-time "a login ended" notice: the notices job reads the login rows through this reader. And from when ferrets move by themselves. */
export default {
  id: 'notices',
  register: f => {
    const { kernel, uses, files, late } = f;
    const credentials = built(late.credentials, 'credentials service');
    // Read before any job of this run writes it: a login that was ever in effect here has a row in it.
    const hadLogin = new StateLoginHealth(kernel.state).load().then(
      held => Object.keys(held).length > 0,
      () => true,
    );
    const { movesHeldByJobs } = registerNotices(
      f.daemon,
      loginNoticeReader({
        list: () => credentials.list(),
        tokenIssuedAt: id => files().get(id)?.tokenIssuedAt,
        address: id => {
          const file = files().get(id);
          return file === undefined ? '' : addressOf(credentialOf(file));
        },
        movesSet: id => files().get(id)?.allowAutoMove !== undefined,
        ferrets: () => uses.ferrets.current(),
      }),
      // No file of a login stands on the disk (a broken or a held one is one), and none was ever in effect. Not read is not none.
      async () => !(await hadLogin) && kernel.config.names?.(LOGINS_CONFIG)?.length === 0,
    );
    const memory = new StateNoticeMemory(kernel.state);
    return {
      port: {
        movesHeldByJobs,
        autoMoveAnswers: async () =>
          autoMoveAnswers(files(), id => loginFileInEffect(kernel.config, id), await memory.read()),
      },
    };
  },
} satisfies LoginsFeature;
