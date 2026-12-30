/** `fy tag`: the short words on a ferret. They are changed on the rename route (what a ferret is called), so there is no route here. */
import { verb } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

const SESSION = {
  flag: '-s, --session <id>',
  help: 'another ferret (defaults to the ferret this runs inside)',
} as const;
const JSON_FLAG = { flag: '--json', help: 'print the daemon’s answer as JSON' } as const;

export default fragment({
  cli: [
    verb('tag add <tag...>', {
      summary: 'put tags on a ferret: short words to find it by',
      args: [{ name: 'tag', help: 'letters, digits and hyphens, 24 at most', variadic: true }],
      options: [SESSION, JSON_FLAG],
    }),
    verb('tag rm <tag...>', {
      summary: 'take tags off a ferret',
      args: [{ name: 'tag', help: 'the tag to take off', variadic: true }],
      options: [SESSION, JSON_FLAG],
    }),
    verb('tag ls', {
      summary: 'list a ferret’s tags, or every tag on this machine when run outside a ferret',
      args: [],
      options: [SESSION, JSON_FLAG],
    }),
  ],
});
