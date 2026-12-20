/**
 * What a read of OLD rows can answer when it cannot give rows: one word and one sentence, so a caller never shows an empty page
 * for a host that did not answer, a log that could not be read or a ferret whose log is elsewhere. The word is for code, the
 * sentence is for a person (it says what happened and what to do).
 */
import type { BusError } from '@ferretry/kernel/contract/bus';
import type { TailOlderFailure, TailOlderWhy } from '../../contract/index.ts';

const SENTENCES: Readonly<Record<TailOlderWhy, string>> = {
  'host-down': 'The Tail host is not answering, so older rows cannot be read now. Try again in a moment.',
  'host-busy': 'The Tail host is busy, so older rows were not read. Ask again in a moment.',
  'log-unreadable': "The Tail's log could not be read, so older rows cannot be shown.",
  'masks-unavailable': 'Stored text is not shown while the secret masks are not ready. Try again in a moment.',
  'record-too-large': 'This record is stored but too large to be carried whole.',
  'unknown-row': 'The conversation log does not hold that row, so its older rows cannot be found.',
  'not-on-this-machine': "This ferret's log is on another machine, so its older rows are not on this one.",
  'unknown-place': 'This place is not in the conversation log.',
  'host-refused': 'The Tail host refused the request.',
};

export const olderFailure = (why: TailOlderWhy): TailOlderFailure => ({ ok: false, why, sentence: SENTENCES[why] });

/** The failure a bus answer maps to: the host's own reasons by their word, a dead or slow host by its code. */
export function olderOf(error: BusError): TailOlderFailure {
  if (error.code === 'refused') {
    const known = Object.keys(SENTENCES).find(why => why === error.reason);
    return olderFailure((known ?? 'host-refused') as TailOlderWhy);
  }
  if (error.code === 'busy' || error.code === 'timeout') return olderFailure('host-busy');
  return olderFailure('host-down');
}
