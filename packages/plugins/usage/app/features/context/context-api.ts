import { type ContextAnalysis, ContextAnalysisSchema, type ContextScope } from '../../../contract/index.ts';
import type { UsageClient } from '../../shell.ts';
import { readTagged, type TaggedRead } from '../held-read.ts';

/**
 * One read of `GET /v1/ferrets/:ferretId/context`. The scope and a recompute travel as query values; the answer is parsed
 * against the contract, so a daemon that sends another shape is an error the panel can say, never a half-drawn page.
 *
 * A poll asks "has it changed?" with the tag it holds (scope is part of what is held), and an unchanged answer is the SAME parsed
 * object. A recompute (`fresh`) and a read a person pressed (`press`: Try again) are plain, whole reads, never tagged.
 */
export const fetchContext = async (
  client: UsageClient,
  ferret: string,
  scope: ContextScope,
  how: { readonly fresh: boolean; readonly press: boolean },
  signal?: AbortSignal,
): Promise<TaggedRead<ContextAnalysis>> =>
  await readTagged(
    client,
    'GET /v1/ferrets/:ferretId/context',
    {
      params: { ferretId: ferret },
      query: { scope, ...(how.fresh ? { fresh: '1' } : {}) },
      heldQuery: { scope },
      signal,
    },
    ContextAnalysisSchema,
    how.fresh || how.press,
  );
