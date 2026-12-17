/** The planning job: how often the board looks at what could run, and the name `kick` wakes it by. */
export const WORK_PLAN_JOB = 'board-work-plan';
/** Every 30 seconds (and at once on any board write, ferret start or stop): a deadline is noticed within one beat. */
export const WORK_PLAN_INTERVAL_MS = 30_000;
