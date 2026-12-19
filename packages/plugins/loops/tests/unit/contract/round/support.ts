import { FindingSchema, type Evidence, type Finding } from '../../../../contract/index.ts';

/** A finding with a test as proof, in a file inside the diff, unless the test says otherwise. Its issue defaults to one per id. */
export const finding = (over: Partial<Finding> & { id: string }): Finding =>
  FindingSchema.parse({
    issue: `I-${over.id}`,
    reviewer: 'sol',
    lens: 'edge-cases',
    file: 'src/a.ts',
    line: 10,
    severity: 'medium',
    text: `problem ${over.id}`,
    evidence: [{ kind: 'test', detail: `test for ${over.id}` }],
    outsideDiff: false,
    ...over,
  });

export const ev = (kind: Evidence['kind'], detail: string): Evidence => ({ kind, detail });

/** Real-looking full commit ids: the judge refuses anything else. */
export const sha = (c: string): string => c.repeat(40);
