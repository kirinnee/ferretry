import { definePlugin } from '@ferretry/kernel/manifest';
import { RemotesPort } from '@ferretry/plugin-remotes/contract';

export default definePlugin({
  id: 'worker-access',
  title: 'Commands on worker computers',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view', 'command'],
  uses: { remotes: RemotesPort },
});
