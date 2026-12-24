import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { type ConfigDef, defineConfig, defineState } from '@ferretry/kernel/contract';
import { definePlugin } from '@ferretry/kernel/manifest';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { ConversationPort } from '@ferretry/plugin-conversation/contract';
import { UsagePort } from '@ferretry/plugin-usage/contract';
import { BoardDbFile } from './contract/board-db.ts';
import {
  AnswersFileSchema,
  BoardConfigSchema,
  BoardFileSchema,
  BoardPort,
  GithubFileSchema,
  HeldLinesFileSchema,
  RoundsSwitchFileSchema,
  SweepFileSchema,
  workLoosenings,
} from './contract/index.ts';
import actions, { data, hooks, ui } from './manifest/generated/actions.ts';

// state/board/ (§9.2). A task is one file; a collection path holds one `*`.
// The cards, their events, links and the id counter are ONE sqlite file on a worker thread (`workers: ['board-db']`).
const CARDS = BoardDbFile;
/** One file per project: whether it uses the board. Damaged = the board fails closed. */
const BOARDS = defineState({
  name: 'boards',
  path: 'boards/*.json',
  store: 'json',
  format: 1,
  schema: BoardFileSchema,
});
const SWEEP = defineState({ name: 'sweep', path: 'sweep.json', store: 'json', format: 1, schema: SweepFileSchema });
/** Since when rounds start by themselves: only a yes given after it does. */
const ROUNDS_SWITCH = defineState({
  name: 'rounds-switch',
  path: 'rounds-switch.json',
  store: 'json',
  maxBytes: 1024,
  format: 1,
  schema: RoundsSwitchFileSchema,
});
/** What the owner decided while a task's ferret was stopped: told once it runs again. */
const HELD_LINES = defineState({
  name: 'held-lines',
  path: 'held-lines.json',
  store: 'json',
  maxBytes: 3 * 1024 * 1024,
  format: 1,
  schema: HeldLinesFileSchema,
});
/** How far the board has read Asks' answers (an answer committed while the board was off is owed). */
const ANSWERS = defineState({
  name: 'answers',
  path: 'answers.json',
  store: 'json',
  format: 1,
  schema: AnswersFileSchema,
});
const GITHUB = defineState({ name: 'github', path: 'github.json', store: 'json', format: 1, schema: GithubFileSchema });
/** `state/board/planning-skill/ferretry-planning/SKILL.md`: the planning skill's folder, written from the text in the binary and shared with every launch. Opaque to the kernel. */
const PLANNING_SKILL = defineState({ name: 'planning-skill', path: 'planning-skill/*', store: 'opaque', format: 1 });

const BOARD_CONFIG = defineConfig({
  file: 'board.yaml',
  schema: BoardConfigSchema,
  axis: 'configure',
  // Nothing in the file widens authority except the Work limits: a higher cap or a lifted spend limit is held for the owner.
  loosens: (before, after) => workLoosenings(before?.work, after.work),
}) as ConfigDef;

/**
 * Board (§2.3): tasks and lanes for the work you ask for, with each task's progress and its PRs.
 *
 * #1552 (docs/rebuild/inflight.md §2): a task is READ-ONLY STATUS. It never asks and has no answer route, verb or
 * button. Its asks are `task` obligations the Agenda shows (one answer row); answering one moves its tasks.
 *
 * Ownership calls (skeletons-work):
 *  - Board owns the switch routes of today's `board-projects` mount (`/v1/board/projects/…`): they live in
 *    `state/board/boards/<project>.json`. Projects owns only the `/v1/projects` registry.
 *  - Deleted as compatibility: `/v1/tasks`, `/v1/sessions/:id/tasks` (legacy-tasks), `POST /v1/board/import`, `fy board import`.
 *  - There is no GitHub route today: the watch is a job over `state/board/github.json` and `gh`.
 *  - The `/v1/sessions/:id/…` paths are `/v1/ferrets/:ferretId/…`; `tasks` are `tasks`;
 *
 * This file is the hand-written shell: identity, what the plugin needs, provides and uses, and its state. Everything it
 * declares to the outside (routes, verbs, the tool, the app action, screens, panels, the settings tab, the hooks it takes
 * and offers, the events it publishes and subscribes to) is one feature's fragment under
 * `manifest/actions/NN-<feature>.actions.ts`, merged in file-name order by `manifest/generated/actions.ts`: a feature is a
 * new fragment and this file is not edited. The number prefix is the order, which the package's contract hash covers.
 */
export default definePlugin({
  id: 'board',
  title: 'Board',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view', 'command', 'instruction'],
  words: [
    { word: 'task', means: 'one piece of work you asked for', insteadOf: ['card', 'ticket'] },
    { word: 'lane', means: 'a column a task moves through', insteadOf: ['phase', 'column'] },
    {
      word: 'progress',
      means: 'one task’s now, done and next, written by its ferret',
      insteadOf: ['status', 'sitrep (for a task)'],
    },
  ],

  needs: { asks: AsksPortV2, ferrets: FerretsPort },
  // Conversation (optional, D2 #12): nudges, alerts and the transcript tail. Off: held with a warning.
  // Usage (optional): today's spend, read only for a scope that has a spend limit (`work.capacity`). Off: no spend is read.
  uses: { projects: ProjectsPort, conversation: ConversationPort, usage: UsagePort },
  provides: { board: BoardPort },

  actions,
  ui,

  data: {
    state: [CARDS, BOARDS, SWEEP, ROUNDS_SWITCH, HELD_LINES, ANSWERS, GITHUB, PLANNING_SKILL],
    config: [BOARD_CONFIG],
    readModels: ['tasks', 'progress', 'lanes'],
    ...data,
  },

  hooks,

  // A lead reads the whole rule; a helper (a sub-ferret) reads only its task lines. Both are Board's words, so with
  // Board off (the `work` switch) a ferret is told nothing of tasks. The roles are exclusive, so one id serves both.
  instructions: [
    { id: 'board', text: 'instructions/board.md', when: { role: 'lead' } },
    { id: 'board', text: 'instructions/board-helper.md', when: { role: 'helper' } },
  ],
  doctor: ['board-store'],
  // The cards' database runs on this thread: `fyd --check` starts and stops it.
  workers: ['board-db'],
  // `shareTrees`: the planning skill's folder is shared with every launch (`roots.share`).
  // `checkDirectory`: the owner's home folder is resolved through its links (`resolvedHome`) so Board judges the home project as Projects does.
  permissions: {
    roots: [],
    shareTrees: true,
    network: ['api.github.com'],
    spawn: ['gh', 'git', 'ssh'],
    secrets: [],
    checkDirectory: true,
  },
});
