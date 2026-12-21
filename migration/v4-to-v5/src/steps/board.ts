/**
 * The Board: NOT CARRIED. The board starts empty in 5.0.
 *
 * Owner rule (2026-12-20, !A702): 5.0 keeps no backward compatibility, so it carries no old rows and keeps no old reader.
 * The Board's stage is the one fact and every task is born with a Work block; a v4 task (with its lane set, its lane id,
 * its workflow and its snoozes) has no such block and nothing reads it, so this step reads and writes nothing of it.
 * Every v4 board file (`state/board/`, `board/switch.json`, `board/lanes/<project>.json`, and a ferret's `focusTask`,
 * `focusAnchor` and `boardSkip`) stays in v4's home, which is kept untouched.
 */
import type { StepReport } from '../report.ts';
import type { Step } from './index.ts';

export const BOARD_NOT_CARRIED = 'Not carried: the Board starts empty in 5.0';

export const boardStep: Step = {
  id: 'board',
  title: 'Board (tasks, lanes, links, dependencies, history)',
  owner: ['plugin-board'],
  reads: [],
  sealed: [],
  notCarried: [
    {
      what: 'every task, lane set, link, dependency, history event, counter, sweep memory, board switch and focus of every ferret',
      why: `${BOARD_NOT_CARRIED}: 5.0 files each task by its stage and reads no old board. They stay in v4's home, which is kept untouched`,
    },
  ],
  async run(): Promise<StepReport> {
    return {
      id: this.id,
      title: this.title,
      status: 'not-carried',
      note: BOARD_NOT_CARRIED,
      kept: [],
      notCarried: this.notCarried,
      sealed: [],
    };
  },
};
