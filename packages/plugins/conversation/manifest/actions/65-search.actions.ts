/**
 * Finding cards and asks (work-search), the verb and the agent tool. Its two routes are `85-search-routes.actions.ts`: a
 * list's order is part of the contract hash, and the manifest declared `fy search` before the render and link verbs but
 * its routes after the link routes, so one file cannot hold both without moving an entry.
 */
import { tool, verb } from '@ferretry/kernel/manifest';
import { cap, SearchWorkToolInputSchema } from '../../contract/index.ts';
import { fragment } from '../kit.ts';

export default fragment({
  cli: [
    verb('search', {
      summary: 'find tasks and asks by what they say',
      args: [{ name: 'text', help: 'words to look for, or an id like F303 / A3', variadic: true }],
      options: [
        {
          flag: '--kind <kind>',
          help: 'only task | ask | topic | agenda (topic and agenda read the ask row’s own kind; ask is every ask)',
        },
        { flag: '--state <state>', help: 'open | closed | all (default all)' },
        { flag: '--open', help: 'only work still to do (the same as --state open)' },
        { flag: '--project <name>', help: "only this project's tasks (agenda items are kept)" },
        { flag: '--all', help: 'also find closed, dropped and addressed work older than 30 days' },
        {
          flag: '--topic <agenda id>',
          help: 'only the work of one topic: lead/A12, or A12 when the id alone names it (the topic itself, its agendas and its tasks)',
        },
        { flag: '--limit <n>', help: 'at most this many hits (default 20)' },
        { flag: '--cursor <cursor>', help: 'the next page of the same search (the answer prints it)' },
        { flag: '--offset <n>', help: 'skip this many hits (at most 250): the next page starts at offset + limit' },
        { flag: '--session <id>', help: 'act as this session instead of the ambient FY_SESSION_ID' },
        { flag: '--json', help: 'print the daemon response as JSON' },
      ],
    }),
  ],
  agentTools: [
    tool('search_work', {
      minimum: 'authenticated',
      caller: 'any',
      capability: cap('fleet', 'use'),
      audit: { skip: 'read' },
      guard: 'secrets',
      summary: 'Find tasks and asks by words or id before filing a duplicate; `all` adds old closed ones.',
      input: SearchWorkToolInputSchema,
    }),
  ],
});
