/** A harness's program as it is on this machine now, or what a person is told when it is not (never a system error). */
export type LocatedProgram =
  | { readonly found: true; readonly path: string }
  | {
      readonly found: false;
      readonly reason: string;
      readonly remedy: string;
      /** It is nowhere, so installing it is the way out; unset when a path somebody wrote down is what is wrong. */
      readonly absent?: true;
    };

/** What a person is told about a tool that is not on the machine: `name` is the tool's own (`Claude Code`). */
export const programAbsent = (name: string): Extract<LocatedProgram, { found: false }> => ({
  found: false,
  absent: true,
  reason: `${name} is not on this machine yet.`,
  remedy: `Install ${name}, then look again.`,
});

/** Whether a start failed because the program is not there: Bun's own words for a name, `ENOENT` for a path. */
export const isProgramMissing = (error: unknown): boolean =>
  error instanceof Error &&
  ((error as { readonly code?: unknown }).code === 'ENOENT' || /executable not found in \$PATH/iu.test(error.message));
