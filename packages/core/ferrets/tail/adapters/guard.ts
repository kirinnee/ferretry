/**
 * The fence over the transcript files the Tail host may read. PENDING the kernel's pinned-root reader (`platformRootPinner`
 * and `openTranscriptBytes`, one fence path with no prefix check and no second walk): until it is exported to this package the
 * guard allows nothing, so a host built from this reads no transcript at all rather than reading one unfenced.
 */
export function transcriptGuard(_environment: Readonly<Record<string, string>>): (file: string) => boolean {
  return () => false;
}
