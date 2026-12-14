/** The protocol streams go directly between git and SSH; never buffer a pack in fy or the daemon. */
export const runGitSsh = async (program: string, argv: readonly string[]): Promise<number> =>
  await Bun.spawn([program, ...argv], { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' }).exited;
