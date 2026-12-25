/**
 * Every terminal command Loops SHOWS a person or a ferret (an agenda item, a card, a CLI line, the lead's instructions) is built here and
 * nowhere else, with a placeholder (`<path>`) for a value only they know. One test takes every command in this table, fills the
 * placeholders and runs it with the real CLI against a real daemon, and another fails when a source file shows a command of its own: a
 * command cannot be added without being run.
 */
export const SHOWN_COMMANDS = {
  watchStart: (task: string) =>
    `fy watch start ${task} --probe command --target "<command>" --every 600 --rule exit-nonzero --wake <name>`,
  watchShow: (task: string) => `fy watch show ${task}`,
  watchApprove: (task: string, digest = '<digest>') => `fy watch approve ${task} --digest ${digest}`,
  watchStop: (task: string) => `fy watch stop ${task}`,
  roundShow: (task: string) => `fy round show ${task}`,
  roundStart: (task: string) =>
    `fy round start ${task} --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>`,
  roundStatus: (task: string) => `fy round status ${task}`,
  roundStop: (task: string) => `fy round stop ${task}`,
  taskStageWork: (task: string) => `fy task stage ${task} work`,
  taskDrop: (task: string) => `fy task drop ${task} --reason "<why>"`,
  taskToSpec: (task: string) => `fy task stage ${task} spec --reason "<why>"`,
  taskTemplate: () => 'fy task spec --template make',
  taskTinyTemplate: () => 'fy task spec --template tiny',
  taskSpec: (task: string) => `fy task spec ${task} --file <path>`,
  taskSupersede: (task: string) => `fy task supersede ${task} --words "<what changed>"`,
  roundRule: (task: string) => `fy round rule ${task} <issue> --reason "<why>"`,
  loopHalt: () => 'fy loop halt --clear',
  ferretResume: () => 'fy resume <name>',
} as const;

export type ShownCommand = keyof typeof SHOWN_COMMANDS;

/**
 * WHO each shown command is FOR, and so who the integration test types it as: `owner` = the person at the machine (the admin token, no
 * session id); `lead` = a ferret that leads (the admin token naming its session); `holder` = the ferret that holds the task; `owner-ferret`
 * = the ferret that OWNS the task (a different one from the holder), whom the Board lets change a spec. A text shows a command only to the
 * one it is for: `watchApprove` is typed by the owner himself; after New spec the task's owner ferret is told `taskSupersede`.
 */
export type ShownFor = 'owner' | 'lead' | 'holder' | 'owner-ferret';
export const SHOWN_FOR = {
  watchStart: 'lead',
  watchShow: 'lead',
  watchApprove: 'owner',
  watchStop: 'owner',
  roundShow: 'lead',
  roundStart: 'holder',
  roundStatus: 'lead',
  roundStop: 'lead',
  roundRule: 'lead',
  taskStageWork: 'owner',
  taskDrop: 'owner',
  taskToSpec: 'holder',
  taskTemplate: 'holder',
  taskTinyTemplate: 'holder',
  taskSpec: 'holder',
  taskSupersede: 'owner-ferret',
  loopHalt: 'owner',
  ferretResume: 'lead',
} as const satisfies Record<ShownCommand, ShownFor>;
