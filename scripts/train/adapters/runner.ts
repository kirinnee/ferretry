/** Running a program. One seam, so `gh` and `git` adapters are tested with canned output. */
export interface RunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface Runner {
  run(command: readonly string[], options?: { readonly cwd?: string; readonly input?: string }): Promise<RunResult>;
}

/** The real one: `Bun.spawn`, output read whole, the child's environment inherited. */
export const bunRunner: Runner = {
  async run(command, options = {}) {
    const child = Bun.spawn([...command], {
      cwd: options.cwd,
      stdin: options.input === undefined ? 'ignore' : new Blob([options.input]),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, status] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { status, stdout, stderr };
  },
};
