/**
 * The paired answer with the machine's name in it as the host answered it after a pairing brought a name, or the answer
 * untouched when no name was typed, the layer has no host to ask, or the host could not answer. A HOST key (the mode
 * flags it in `fields`) is not the owner's device, so it never names the machine, whatever name it sent.
 */
export async function answerWithMachineName(
  fields: Readonly<Record<string, unknown>>,
  typed: string | undefined,
  nameMachine: ((name: string) => Promise<string>) | undefined,
): Promise<unknown> {
  const response = fields.response;
  if (typed === undefined || nameMachine === undefined || fields.host === true) return response;
  const current = await nameMachine(typed).catch(() => undefined);
  return current === undefined || typeof response !== 'object' || response === null
    ? response
    : { ...response, daemonName: current };
}
