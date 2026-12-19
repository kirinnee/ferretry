/** The verbs that read the model catalogs. */
import { verb } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

export default fragment({
  cli: [
    verb('login models list', {
      summary: 'every model catalog in effect, where it came from, and its models by tier',
      args: [],
      options: [{ flag: '--json', help: 'print the answer as JSON' }],
    }),
    verb('login models refresh', {
      summary: 'check now for a newer published model catalog',
      args: [],
      options: [{ flag: '--json', help: 'print the answer as JSON' }],
    }),
  ],
});
