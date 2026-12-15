/**
 * The page half of the AEC rig's own stamps: when the OUTPUT context (the one the reply plays on: the one that makes a
 * `MediaStreamAudioDestinationNode`) is suspended and resumed, which is how the shipped player PAUSES a reply (`reply-player.ts`). It only
 * stamps: the call goes through unchanged. It also stamps each CUT: the `hush` frame that carries a `cut` is the page telling the machine
 * the PERSON stopped the reply (`contract/stream-lines.ts`). Imported before the voice rig's scene so the patches are in place before the page runs.
 */
export function installProbe(): void {
  const now = (): number => performance.timeOrigin + performance.now();
  const outputs = new WeakSet<BaseAudioContext>();
  const edges: { kind: 'suspend' | 'resume'; at: number }[] = [];
  const cuts: { at: number }[] = [];
  (globalThis as unknown as { __aec: unknown }).__aec = { output: edges, cuts };
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function patchedSend(this: WebSocket, data: Parameters<WebSocket['send']>[0]) {
    if (typeof data === 'string' && data.startsWith('{"t":"hush"')) {
      try {
        if ((JSON.parse(data) as { cut?: unknown }).cut !== undefined) cuts.push({ at: now() });
      } catch {
        // Not a frame: nothing to stamp.
      }
    }
    return send.call(this, data);
  };

  const makeDestination = AudioContext.prototype.createMediaStreamDestination;
  AudioContext.prototype.createMediaStreamDestination = function patchedDestination(this: AudioContext) {
    outputs.add(this);
    return makeDestination.call(this);
  };
  for (const kind of ['suspend', 'resume'] as const) {
    const original = AudioContext.prototype[kind];
    AudioContext.prototype[kind] = function patched(this: AudioContext) {
      if (outputs.has(this)) edges.push({ kind, at: now() });
      return original.call(this);
    };
  }
}
