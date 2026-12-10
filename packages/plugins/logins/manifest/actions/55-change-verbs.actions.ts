/** The verbs that change a login: sign out, disable, enable, label and remove (each goes through the changes routes). */
import { verb } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

export default fragment({
  cli: [
    verb('login signout', {
      summary: 'sign one out; every runtime on it then needs sign-in',
      args: [{ name: 'id', help: 'the login' }],
      options: [
        { flag: '--dry-run', help: 'show what would change, and change nothing' },
        { flag: '-y, --yes', help: 'do not ask before a change that removes or replaces something (for scripts)' },
        { flag: '--json', help: 'print the change and its outcome as JSON' },
      ],
    }),
    verb('login disable', {
      summary: 'switch a sign-in off without deleting it: nothing new starts on it; running ferrets keep going',
      args: [{ name: 'id', help: 'the login' }],
      options: [
        { flag: '--until <when>', help: 'switch back on by itself: a date (2026-11-01), a time or a wait (3d, 12h)' },
        { flag: '--reason <text>', help: 'why, shown beside the switch and in every refusal' },
        { flag: '--dry-run', help: 'show what would change, and change nothing' },
        { flag: '-y, --yes', help: 'do not ask before a change that removes or replaces something (for scripts)' },
        { flag: '--json', help: 'print the change and its outcome as JSON' },
      ],
    }),
    verb('login enable', {
      summary: 'switch a disabled sign-in back on',
      args: [{ name: 'id', help: 'the login' }],
      options: [
        { flag: '--dry-run', help: 'show what would change, and change nothing' },
        { flag: '-y, --yes', help: 'do not ask before a change that removes or replaces something (for scripts)' },
        { flag: '--json', help: 'print the change and its outcome as JSON' },
      ],
    }),
    verb('login label', {
      summary: 'give a sign-in a label, or take it away with --clear',
      args: [
        { name: 'id', help: 'the login' },
        { name: 'label', help: 'the label', optional: true },
      ],
      options: [
        { flag: '--clear', help: 'remove the label' },
        { flag: '--dry-run', help: 'show what would change, and change nothing' },
        { flag: '-y, --yes', help: 'do not ask before a change that removes or replaces something (for scripts)' },
        { flag: '--json', help: 'print the change and its outcome as JSON' },
      ],
    }),
    verb('login rm', {
      summary: 'remove a sign-in (refused while a runtime file uses it; a runtime derived from it goes with it)',
      args: [{ name: 'id', help: 'the login' }],
      options: [
        { flag: '--dry-run', help: 'show what would change, and change nothing' },
        { flag: '-y, --yes', help: 'do not ask before a change that removes or replaces something (for scripts)' },
        { flag: '--json', help: 'print the change and its outcome as JSON' },
      ],
    }),
  ],
});
