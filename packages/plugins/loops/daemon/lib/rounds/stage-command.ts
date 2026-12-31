/** The command a lead moves a task to built with, once its rounds passed (typed against a real daemon by `shown-commands-run.test.ts`). */
export const taskStageBuilt = (task: string): string => `fy task stage ${task} built`;
