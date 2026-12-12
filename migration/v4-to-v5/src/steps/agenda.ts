/**
 * Asks and the Agenda plugin: NOT CARRIED. Asks start empty in 5.0.
 *
 * Owner decision (2026-12-12, on the Asks v2 train, PR #3120): v4's agenda items are not carried. 5.0 keeps the machine's
 * one agenda in a new `asks.sqlite` and has no importer (`ASKS_SCHEMA`, packages/core/asks/daemon/lib/store/schema.ts:
 * "no v4 import"), and the agenda is off in 5.0 until cutover. The converter therefore reads and writes nothing of it:
 * every v4 agenda file (`state/sessions/<sid>/agenda*.json`, the history, the version archives, the held answers, the
 * seen marks, the change queues, `state/machine-agenda/`, the buzz lines of `state/notifications.jsonl`) stays in v4's
 * home, which is kept untouched. The fixture's boot check (`fixtures/boot-v5.ts`, `checkAgenda`) asserts the same thing
 * from v5's side: the route answers and shows none of v4's items.
 *
 * Whoever adds an importer replaces this step (and that check) with a real conversion.
 */
import type { StepReport } from '../report.ts';
import type { Step } from './index.ts';

export const AGENDA_NOT_CARRIED = 'Not carried: Asks start empty in 5.0';

export const agendaStep: Step = {
  id: 'asks',
  title: 'Asks and agenda',
  owner: ['core-asks', 'plugin-agenda'],
  reads: [],
  sealed: [],
  notCarried: [
    {
      what: 'every ask, answer, notice, held answer, history, version archive, seen mark and queued change, of every ferret and of the machine agenda',
      why: `${AGENDA_NOT_CARRIED}: 5.0 keeps its agenda in a new store and has no importer. They stay in v4's home, which is kept untouched`,
    },
  ],
  async run(): Promise<StepReport> {
    return {
      id: this.id,
      title: this.title,
      status: 'not-carried',
      note: AGENDA_NOT_CARRIED,
      kept: [],
      notCarried: this.notCarried,
      sealed: [],
    };
  },
};
