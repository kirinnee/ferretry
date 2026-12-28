/** How `fy runtime settle` answers the launch file that ran it: by its exit code. Any other code is no answer, and nothing is started. */
export const SETTLE_EXIT = { settled: 0, changed: 3, refused: 4 } as const;
