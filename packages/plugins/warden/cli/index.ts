import { implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import { DialogLearnAnswerSchema, type DialogLearnAnswer } from '../contract/dialog-rules.ts';
import { StopReadSchema, stopReadWords, WardenAckAnswerSchema, type WardenAckAnswer } from '../contract/stops.ts';
import { z } from 'zod';
import manifest from '../manifest.ts';

/** What `fy warden dialog learn` prints: the screen, what each row is, the rule proposed and what to do next. */
export function renderLearn(answer: DialogLearnAnswer, ferret: string): string {
  const { proposal } = answer;
  const rows = proposal.rows.map(row => `  ${row.pressed ? '→' : ' '} ${String(row.number)}. ${row.label}`);
  const lines = [`${ferret} is parked on: ${proposal.title}`, ...rows];
  if (answer.saved) lines.push('', 'Saved. The next time that screen shows, it is cleared at once.');
  else if (answer.heldFor.length > 0)
    lines.push('', 'Held for you (nothing is in effect yet):', ...answer.heldFor.map(sentence => `  - ${sentence}`));
  else if (proposal.rule !== undefined)
    lines.push(
      '',
      `Proposed rule ${proposal.rule.id}: when this screen shows, ${'press' in proposal.rule.action ? 'press Esc' : `choose “${proposal.rule.action.choose}”`}.`,
      `To save it: fy warden dialog learn ${ferret} --confirm`,
    );
  if (proposal.note !== undefined) lines.push('', proposal.note);
  return `${lines.join('\n')}\n`;
}

/** The numbers and the words of `fy warden ack 3 4 "what happens now"`: leading whole numbers, then everything else is the words. */
export function parseAckArgs(args: readonly string[]): { readonly numbers: number[]; readonly words: string } {
  const numbers: number[] = [];
  let index = 0;
  while (index < args.length && /^[1-9][0-9]*$/u.test(args[index] ?? '')) {
    numbers.push(Number(args[index]));
    index += 1;
  }
  return { numbers, words: args.slice(index).join(' ').trim() };
}

/** What `fy warden ack` prints: what was taken over, and what was not and why. */
export function renderAck(answer: WardenAckAnswer): string {
  const lines: string[] = [];
  if (answer.taken.length > 0) lines.push(`Taken over: ${answer.taken.join(', ')}.`);
  for (const refused of answer.refused) lines.push(`Not taken: ${String(refused.id)}: ${refused.why}.`);
  return `${lines.join('\n')}\n`;
}

const StopsAnswerSchema = z.object({
  stops: z.array(StopReadSchema.extend({ sentence: z.string() })),
});

/**
 * `fy warden dialog learn <ferret> [--confirm] [--row N]`: the owner teaches Ferretry how to leave a screen it does not
 * know. Without `--confirm` it only PROPOSES (nothing is saved); `--confirm` is the owner's yes. A refusal prints its
 * sentence and exits 1.
 */
export default implementCli(manifest, {
  build({ client, io }) {
    return {
      verbs: {
        'warden ack': async (invocation: VerbInvocation): Promise<number> => {
          const { numbers, words } = parseAckArgs(invocation.args);
          if (numbers.length === 0 || words === '') {
            io.err('Say which stop and what happens now: fy warden ack <number> "<what happens now>"\n');
            return 2;
          }
          const usd = invocation.options['usd'];
          const needsOwner = invocation.options['needs-owner'] === true;
          if (usd !== undefined && !needsOwner) {
            io.err('--usd belongs to --needs-owner: it says how much you ask the owner for.\n');
            return 2;
          }
          try {
            const answer = WardenAckAnswerSchema.parse(
              await client.call('POST /v1/warden/stops/ack', {
                body: {
                  numbers,
                  outcome: needsOwner ? 'needs-owner' : 'handled',
                  words,
                  ...(typeof usd === 'string' && usd !== '' ? { amountUsd: Number(usd) } : {}),
                },
              }),
            );
            io.out(invocation.options['json'] === true ? `${JSON.stringify(answer, null, 2)}\n` : renderAck(answer));
            return answer.refused.length > 0 && answer.taken.length === 0 ? 1 : 0;
          } catch (error) {
            io.err(`${error instanceof Error ? error.message : String(error)}\n`);
            return 1;
          }
        },
        'warden stops': async (invocation: VerbInvocation): Promise<number> => {
          try {
            const answer = StopsAnswerSchema.parse(await client.call('GET /v1/warden/stops', {}));
            io.out(
              invocation.options['json'] === true
                ? `${JSON.stringify(answer, null, 2)}\n`
                : answer.stops.length === 0
                  ? 'No stop is waiting for anybody.\n'
                  : `${answer.stops.map(stop => `${String(stop.id)}. ${stop.sentence} (${stopReadWords(stop)})`).join('\n')}\n`,
            );
            return 0;
          } catch (error) {
            io.err(`${error instanceof Error ? error.message : String(error)}\n`);
            return 1;
          }
        },
        'warden dialog learn': async (invocation: VerbInvocation): Promise<number> => {
          const ferret = invocation.args[0] ?? '';
          const row = invocation.options['row'];
          try {
            const answer = DialogLearnAnswerSchema.parse(
              await client.call('POST /v1/warden/dialog/learn', {
                body: {
                  ferret,
                  ...(invocation.options['confirm'] === true ? { confirm: true } : {}),
                  ...(typeof row === 'string' && row !== '' ? { row: Number(row) } : {}),
                },
              }),
            );
            io.out(
              invocation.options['json'] === true
                ? `${JSON.stringify(answer, null, 2)}\n`
                : renderLearn(answer, ferret),
            );
            return 0;
          } catch (error) {
            io.err(`${error instanceof Error ? error.message : String(error)}\n`);
            return 1;
          }
        },
      },
    };
  },
});
