/**
 * Every terminal command Loops SHOWS a person or a ferret (an agenda item, a card, a CLI line, the lead's instructions) is built here and
 * nowhere else, with a placeholder (`<path>`) for a value only they know. One test takes every command in this table, fills the
 * placeholders and runs it with the real CLI against a real daemon, and another fails when a source file shows a command of its own: a
 * command cannot be added without being run.
 */
export const SHOWN_COMMANDS = {
  watchStart: (task: string) =>
    `fy watch start ${task} --probe command --target "<command>" --every 600 --rule exit-nonzero`,
  watchShow: (task: string) => `fy watch show ${task}`,
  watchApprove: (task: string, digest = '<digest>') => `fy watch approve ${task} --digest ${digest}`,
  watchHeard: (task: string) => `fy watch heard ${task}`,
  watchStop: (task: string) => `fy watch stop ${task}`,
  roundShow: (task: string) => `fy round show ${task}`,
  roundStart: (task: string) =>
    `fy round start ${task} --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>`,
  taskStageBuilt: (task: string) => `fy task stage ${task} built`,
  roundRule: (task: string) => `fy round rule ${task} <issue> --reason "<why>"`,
  loopHalt: () => 'fy loop halt --clear',
  ferretResume: () => 'fy resume <name>',
} as const;

export type ShownCommand = keyof typeof SHOWN_COMMANDS;

/**
 * WHO each shown command is FOR, and so who the integration test types it as: `owner` = the person at the machine (the admin token, no
 * session id); `lead` = a ferret that leads (the admin token naming its session); `holder` = the ferret that holds the task. A text shows a command only to the
 * one it is for: `watchApprove` is typed by the owner himself.
 */
export type ShownFor = 'owner' | 'lead' | 'holder';
export const SHOWN_FOR = {
  watchStart: 'lead',
  watchShow: 'lead',
  watchApprove: 'owner',
  watchHeard: 'lead',
  watchStop: 'owner',
  roundShow: 'lead',
  roundStart: 'holder',
  roundRule: 'lead',
  taskStageBuilt: 'holder',
  loopHalt: 'owner',
  ferretResume: 'lead',
} as const satisfies Record<ShownCommand, ShownFor>;
