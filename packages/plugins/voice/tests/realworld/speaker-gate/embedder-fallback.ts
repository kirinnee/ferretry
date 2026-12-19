/** The cosine of two L2-normalised voiceprints (the machine's `SpeakerEmbedder` promises that shape): their dot product. */
export const cosine = (a: Float32Array, b: Float32Array): number => {
  let dot = 0;
  for (let index = 0; index < a.length; index += 1) dot += (a[index] as number) * (b[index] as number);
  return dot;
};
