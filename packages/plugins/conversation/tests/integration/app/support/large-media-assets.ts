/** The three-megabyte WAV tone the large-media test plays (16 kHz, mono, 16-bit: every Chromium plays and seeks it), made here so no binary is committed. */
export const THREE_MIB = 3 * 1024 * 1024;

/** `seconds` of a rising tone as a canonical 44-byte-header WAV. */
export const toneWav = (seconds: number): Uint8Array => {
  const rate = 16_000;
  const samples = Math.round(seconds * rate);
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) bytes[at + index] = value.charCodeAt(index);
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (let index = 0; index < samples; index += 1) {
    const t = index / rate;
    const hertz = 220 + 20 * (t % 10);
    view.setInt16(44 + index * 2, Math.round(Math.sin(2 * Math.PI * hertz * t) * 9_000), true);
  }
  return bytes;
};
