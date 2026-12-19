/**
 * The verbs that sign a login in. Declared after the presets verb, so they live beside the other verbs rather than
 * beside the sign-in routes: the verb list's order is part of the manifest.
 */
import { verb } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

export default fragment({
  cli: [
    verb('login signin', {
      summary: 'sign one in, or in again',
      args: [{ name: 'id', help: 'the login' }],
      options: [
        {
          flag: '--force',
          help: 'start over: end the sign-in already running for it, and clear a leftover Codex sign-in from its port',
        },
      ],
    }),
    verb('login token claude', {
      summary: 'sign Claude in with a 1-year token (no Remote Control, no Chrome); the token goes into the Vault',
      args: [{ name: 'id', help: 'the new sign-in id (lowercase letters, digits and dashes)' }],
      options: [],
    }),
  ],
});
