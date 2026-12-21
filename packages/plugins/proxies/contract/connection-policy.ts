/** The host forwarder and worker browser relay make the same decision for EACH connection, never once per browser. */
export function proxyFailureDecision(
  onDown: 'stop' | 'direct',
  failure: { readonly why: string; readonly refusedTarget: boolean },
): { readonly kind: 'direct' } | { readonly kind: 'refuse'; readonly why: string } {
  if (failure.refusedTarget) return { kind: 'refuse', why: `${failure.why}, so this request is not sent around it` };
  if (onDown === 'stop')
    return { kind: 'refuse', why: `${failure.why}, and onDown is stop, so nothing leaves this machine` };
  return { kind: 'direct' };
}
