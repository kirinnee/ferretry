import type { StateDamage, StatePort } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { WARDEN_SETUP_ANSWER, type WardenSetupAnswer, type WardenSetupAnswerView } from '../../contract/index.ts';

/** What is wrong with the file itself, for good: it is made again. An `io` fault may pass by itself, and a `higher_format` file is a newer build's. */
const MENDABLE: ReadonlySet<StateDamage['reason']> = new Set(['unparsable', 'no_format', 'schema']);

/**
 * The one record of whether a PERSON answered the Warden's setup (`state/warden/setup-answer.json`). Absent or damaged reads as
 * `none` (the narrower reading: the one quiet offer may be shown once more), never as an error. A write replaces the record; the same
 * answer twice changes nothing (the first instant stays); a damaged file is removed and made again by the next write, because the
 * port never writes over a damaged file and a person's answer must not be lost to it.
 */
export class StateSetupAnswer {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<WardenSetupAnswerView> {
    const read = await this.state.read(WARDEN_SETUP_ANSWER);
    if (!read.ok || read.value === undefined) return { answer: 'none' };
    return { answer: read.value.answer, at: read.value.at };
  }

  /** Records the answer at `at`; answers what is stored afterwards. THROWS when the file cannot be written (a fault, never a damaged file). */
  async write(answer: WardenSetupAnswer, at: Instant): Promise<WardenSetupAnswerView> {
    const put = () =>
      this.state.update(WARDEN_SETUP_ANSWER, current =>
        current?.answer === answer ? current : { format: 1 as const, answer, at },
      );
    let written = await put();
    if (!written.ok && MENDABLE.has(written.error.reason)) {
      await this.state.remove(WARDEN_SETUP_ANSWER);
      written = await put();
    }
    if (!written.ok) throw new Error(written.error.sentence);
    return { answer: written.value.answer, at: written.value.at };
  }
}
