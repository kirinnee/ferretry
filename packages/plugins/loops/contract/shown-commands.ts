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
  taskStageWork: (task: string) => `fy task stage ${task} work`,
  taskDrop: (task: string) => `fy task drop ${task} --reason "<why>"`,
  taskSupersede: (task: string) => `fy task supersede ${task} --words "<what changed>"`,
} as const;

export type ShownCommand = keyof typeof SHOWN_COMMANDS;
