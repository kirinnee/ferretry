import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import type { ToolHandler } from '@ferretry/kernel/manifest';
import { PairAskInputSchema } from '../../../contract/pair-ask.ts';
import type { PairAsks } from './service.ts';

/**
 * THE `pair_ask` TOOL: a ferret's call only. It can only RAISE the owner's one request (or read how an earlier ask ended); the answer is a
 * phase and a fixed sentence, strict, with no field a code, a link or a device name could be put in (`PairAskAnswerSchema`).
 */
const NOT_AN_AGENT = 'Only a ferret calls pair_ask: the owner adds a device in the app, or with the pair command.';
const CALL_WORDS =
  'Give the device a name (up to 40 characters), rights as limited or full (ask the owner first when they did not say), and one sentence why.';

export function pairAskToolHandler(service: Pick<PairAsks, 'ask'>): ToolHandler {
  return async (call, input) => {
    if (!isFerretCall(call)) return { text: NOT_AN_AGENT, isError: true };
    const ferret = ferretOf(call);
    if (ferret === undefined) return { text: NOT_AN_AGENT, isError: true };
    const parsed = PairAskInputSchema.safeParse(input ?? {});
    if (!parsed.success) return { text: CALL_WORDS, isError: true };
    const answer = await service.ask(ferret, parsed.data);
    return { text: answer.sentence, data: answer, isError: answer.phase === 'declined' };
  };
}
