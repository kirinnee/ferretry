import { loginFileInEffect } from '../lib/config.ts';
import { autoMoveAnswers, loginNoticeReader, registerNotices } from '../lib/notices/index.ts';
import { type LoginsFeature, built } from './types.ts';

/** The "a login ended" notice: the notices job reads the login rows through this reader. And what the Warden is told about each login's automatic moves. */
export default {
  id: 'notices',
  register: f => {
    const { kernel, uses, files, late } = f;
    const credentials = built(late.credentials, 'credentials service');
    const { jobsUnderMoves } = registerNotices(
      f.daemon,
      loginNoticeReader({
        list: () => credentials.list(),
        tokenIssuedAt: id => files().get(id)?.tokenIssuedAt,
        ferrets: () => uses.ferrets.current(),
      }),
    );
    return {
      port: {
        jobsUnderMoves,
        autoMoveAnswers: async () => autoMoveAnswers(files(), id => loginFileInEffect(kernel.config, id)),
      },
    };
  },
} satisfies LoginsFeature;
