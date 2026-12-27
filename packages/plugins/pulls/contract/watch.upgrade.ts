/**
 * Format 1 to 2 of the watch snapshot (`state/pulls/watch/<project>.json`): a repository gained the optional parts `runs`
 * (`runsAt`, `runsProblem`, `runsFull`), `main` and `release`, and `morePulls`. Every one is optional, so a format 1 body is
 * already a valid format 2 body: the step only checks what it reads and hands it on. Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatOne = z.looseObject({ repos: z.array(z.unknown()) });

export const addMainRunsRelease = (old: unknown): unknown => FormatOne.parse(old);
