/**
 * `fy show sign-in`: a ferret puts the sign-in card in its own chat. `show` is a shared first word: another plugin adds its own
 * `show <what>` in its own manifest, and the shell lists them together.
 */
import { verb } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

export default fragment({
  cli: [
    verb('show sign-in', {
      summary: 'show the owner where to sign in, in this chat; it signs nothing in and changes nothing',
      args: [
        {
          name: 'login',
          help: 'a login, or a tool such as claude or codex; left out: whichever needs a sign-in',
          optional: true,
          variadic: true,
        },
      ],
      options: [],
    }),
  ],
});
