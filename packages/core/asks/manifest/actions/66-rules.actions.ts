/**
 * The owner's standing rules a ferret keeps (`contract/rules.ts`): `fy agenda rule add|replace|drop` and `fy agenda rules`. Not `fy rules`:
 * that one is about sign-ins. They speak `GET|POST /v1/ferrets/:ferretId/agenda-rules`, which hold the limits and who may do what.
 */
import { manifestFragment, verb } from '@ferretry/kernel/manifest';

const RULE_ID = { name: 'id', help: 'the rule, like R2' } as const;
const WORDS = {
  name: 'words',
  help: "the owner's own words: the one plain line that is the rule (- reads it from standard input)",
  variadic: true,
} as const;

export default manifestFragment({
  cli: [
    verb('agenda rule add <words...>', {
      withPlugin: 'agenda',
      summary: 'write down a rule the owner gave that holds from now on, so it is read again after a compaction',
      args: [WORDS],
      options: [],
    }),
    verb('agenda rule replace <id> <words...>', {
      withPlugin: 'agenda',
      summary: 'the owner said the same subject again: the new words take the place of the older rule',
      args: [RULE_ID, WORDS],
      options: [],
    }),
    verb('agenda rule on <item>', {
      withPlugin: 'agenda',
      summary: 'show your rules on one open item you raised yourself',
      args: [{ name: 'item', help: 'your open item, like A3' }],
      options: [],
    }),
    verb('agenda rule drop <id>', {
      withPlugin: 'agenda',
      summary: 'the rule no longer holds: it leaves what you read again, and the owner can still see that it ended',
      args: [RULE_ID],
      options: [],
    }),
    verb('agenda rules', {
      withPlugin: 'agenda',
      summary: 'the rules in force, each with its time (--all: the ended ones too)',
      args: [],
      options: [{ flag: '--all', help: 'also the rules that ended, and how' }],
    }),
  ],
});
