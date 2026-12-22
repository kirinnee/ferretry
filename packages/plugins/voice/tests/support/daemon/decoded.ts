/**
 * The frames a stream has sent so far, decoded once each: a call decodes only the frames that arrived since the last call.
 * `frames` is append-only, so a decoded frame never changes; a rig that read every frame again on each call took a second
 * for a minute of fake audio.
 */
export const decodedOnce = <Frame, Decoded>(
  frames: readonly Frame[],
  decode: (frame: Frame) => Decoded,
): (() => readonly Decoded[]) => {
  const done: Decoded[] = [];
  return () => {
    for (let at = done.length; at < frames.length; at += 1) done.push(decode(frames[at] as Frame));
    return [...done];
  };
};
