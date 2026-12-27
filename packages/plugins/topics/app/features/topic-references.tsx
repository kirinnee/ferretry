import { type ReactNode, useMemo } from 'react';
import { ReferenceSurfaceProvider, useReferenceProofs, useReferenceSurface, useRouter } from '../shell.ts';

/**
 * WHAT A TOPIC'S WORDS MAY LINK TO (D7: every reference can be pressed everywhere). A topic's tabs drew their words with no reader at all,
 * so every kind stayed plain text. This gives them the chat's own readers (`useReferenceProofs`: task, item, topic, project, skill,
 * terminal, page), scoped to the topic's lead, so a name proves only where its owner says the thing is there, and a press shows it
 * beside the lead's chat (`useOpenBeside`). A surface the topic is drawn in that already proves a kind keeps its own.
 */
export function TopicReferences({
  daemon,
  lead,
  children,
}: {
  readonly daemon: string;
  /** The ferret leading the topic; without one only the machine-wide kinds prove. */
  readonly lead: string | undefined;
  readonly children: ReactNode;
}) {
  const { navigate } = useRouter();
  const outer = useReferenceSurface();
  const proofs = useReferenceProofs(daemon, lead, navigate);
  const surface = useMemo(() => ({ ...proofs.props, referenceAnswers: proofs.answers, ...outer }), [outer, proofs]);
  return <ReferenceSurfaceProvider surface={surface}>{children}</ReferenceSurfaceProvider>;
}
