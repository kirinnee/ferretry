import { RegistryInstallRemovedSchema } from '../boundary.ts';

/** Providers may add plain removal notes; other providers keep their existing result shape. */
const Result = RegistryInstallRemovedSchema.pick({ notes: true }).strip();
export function removalNotes(answer: unknown): readonly string[] {
  const parsed = Result.safeParse(answer);
  return parsed.success ? (parsed.data.notes ?? []) : [];
}
