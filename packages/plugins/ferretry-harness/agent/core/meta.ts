import { readMeta, ResumeMetaSchema } from '../../contract/index.ts';

/** The `lastSeq` a runner puts in `session/resume` params under `_meta["ferretry.dev"]`, or undefined when it sent none. */
export function lastSeqOf(params: unknown): number | undefined {
  return readMeta((params as { _meta?: unknown } | null | undefined)?._meta, ResumeMetaSchema)?.lastSeq;
}
