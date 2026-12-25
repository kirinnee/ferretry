/** What the verb needs from the computer it runs on: one process's start. A test hands it made-up numbers. */
export interface IProcStart {
  /** The start of the process in clock ticks (a decimal string); `undefined` when nothing runs under that number. It throws when this computer cannot say. */
  startOf(pid: number): Promise<string | undefined>;
}
