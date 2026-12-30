import { loginNoticeReader, registerNotices } from '../lib/notices/index.ts';
import { type LoginsFeature, built } from './types.ts';

/** The one-time "a login ended" notice: the notices job reads the login rows through this reader. */
export default {
  id: 'notices',
  register: f => {
    const { uses, files, late } = f;
    const credentials = built(late.credentials, 'credentials service');
    const { movesHeldByJobs } = registerNotices(
      f.daemon,
      loginNoticeReader({
        list: () => credentials.list(),
        tokenIssuedAt: id => files().get(id)?.tokenIssuedAt,
        movesSet: id => files().get(id)?.allowAutoMove !== undefined,
        ferrets: () => uses.ferrets.current(),
      }),
    );
    return { port: { movesHeldByJobs } };
  },
} satisfies LoginsFeature;
