import { implementCli } from '@ferretry/kernel/manifest';
import type { FeedView } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { parseView, viewLines } from './lib/verb.ts';

export default implementCli(manifest, {
  build: ({ client, io }) => {
    const show = (view: FeedView, json: boolean): void => {
      io.out(`${json ? JSON.stringify(view) : viewLines(view).join('\n')}\n`);
    };
    return {
      verbs: {
        'feed status': async invocation => {
          show(parseView(await client.call('GET /v1/feed')), invocation.options.json === true);
          return 0;
        },
        'feed refresh': async invocation => {
          const view = parseView(await client.call('POST /v1/feed/refresh'));
          show(view, invocation.options.json === true);
          // A read that kept the old list is a failed refresh to a script, though the daemon did what it was asked.
          const outcome = view.status.last?.outcome;
          return outcome === 'refused' || outcome === 'unreachable' || outcome === 'not-set-up' ? 1 : 0;
        },
      },
    };
  },
});
