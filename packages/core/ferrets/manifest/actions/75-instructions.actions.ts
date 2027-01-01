/** Which of its own prompt sections this ferret launched with: the `instructions` tool and `fy instructions`. */
import { route, tool, verb } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
    // The text of one part (agenda, work, topics), for a ferret started without it: `fy instructions --text <part>`; `changed`: the rules reworded since it read them.
    route('GET /v1/instructions/:part', {
      minimum: 'authenticated',
      caller: 'any',
      noStore: true,
      // `changed` also notes that the ferret has read them. The reason below is part of the published route, so it says so when that changes anyway.
      audit: { skip: 'a read of Ferretry’s own instruction text: it changes nothing' },
      guard: { none: 'Ferretry’s own instruction text for one part; never a value' },
    }),
  ],
  agentTools: [
    // Today's `instructions` tool: which of its own system-prompt sections THIS ferret launched with. The launch parts own
    // those sections, so Ferrets answers it, for the ferret the session credential names.
    tool('instructions', {
      minimum: 'authenticated',
      caller: 'any',
      audit: { skip: 'a read of the ferret’s own launch sections: it changes nothing' },
      guard: { none: 'section names and on/off; never a value' },
      input: z.strictObject({}),
      summary:
        'Which Ferretry sections your prompt launched with (hypermedia, Pack mode, agenda mode, lessons) and how to turn each on. Check before saying one is missing.',
    }),
  ],
  cli: [
    verb('instructions', {
      summary: 'which of its own instruction sections this ferret launched with',
      args: [],
      options: [
        { flag: '--json', help: 'print the report as JSON' },
        {
          flag: '--text <part>',
          help: 'print the text of one part (agenda, work or topics) as this computer has it now; changed: the rules that were changed since you read them',
        },
      ],
    }),
  ],
});
