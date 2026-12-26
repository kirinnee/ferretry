/** The rebuild loop's three answers (a build loop of fresh rounds, `daemon/lib/rebuild/`): routes and the `fy round` verbs of its seats. */
import { manifestFragment, route, verb } from '@ferretry/kernel/manifest';
import { reviewed, TEXT, use } from '../shared.ts';

/** Only the ferret in that seat of the open round may answer (checked in the handler); the first answer counts, so a repeat is harmless. */
const answer = {
  minimum: 'operator',
  caller: 'any',
  capability: use,
  noStore: true,
  audit: reviewed,
  guard: TEXT,
  naturallyIdempotent: 'the first answer of a seat counts and the same again is the same answer',
} as const;

export default manifestFragment({
  routes: [
    route('POST /v1/rounds/:task/weigh', answer),
    route('POST /v1/rounds/:task/checkpoint', answer),
    route('POST /v1/rounds/:task/redesign', answer),
  ],
  cli: [
    verb('round weigh', {
      summary:
        'the dampener places every finding of the round (need, small note or merged) from a JSON file; every problem comes back at once',
      args: [{ name: 'task', help: 'the task, for example F12' }],
      options: [{ flag: '--file <path>', help: 'the weighing as JSON', required: true }],
    }),
    verb('round checkpoint', {
      summary: 'the checkpointer answers whether the goals can still be reached and are worth it',
      args: [{ name: 'task', help: 'the task, for example F12' }],
      options: [
        { flag: '--answer <choice>', help: 'go-on | cannot-be-reached | not-worth-it', required: true },
        { flag: '--why <words>', help: 'your reasons, in plain words: the owner reads them', required: true },
      ],
    }),
    verb('round redesign', {
      summary: 'the design check answers whether the approach is wrong: keep it, or one new design page',
      args: [{ name: 'task', help: 'the task, for example F12' }],
      options: [
        { flag: '--keep', help: 'the approach is right' },
        { flag: '--new <page file>', help: 'a text file with ONE design page (8000 characters at most)' },
        { flag: '--why <words>', help: 'your reasons', required: true },
      ],
    }),
  ],
});
