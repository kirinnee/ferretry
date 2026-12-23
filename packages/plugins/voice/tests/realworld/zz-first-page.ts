// The page: a microphone that says the clip `delay` ms after the Unmute is pressed, read by the shipped browserMic of one build.
import { browserMic, type MicEnvironment } from '@@MIC@@';
const made = new AudioContext({ sampleRate: 16_000 });
const out = made.createMediaStreamDestination();
out.channelCount = 1;
let clip: AudioBuffer;
let delay = 0;
let units: { packet: string; at: number }[] = [];
let pressedAt = 0;
let error = '';
const environment: MicEnvironment = {
  getUserMedia: async () => out.stream.clone(),
  createContext: rate => new AudioContext({ sampleRate: rate }),
  visible: () => true, onVisibility: () => () => undefined, now: () => performance.now(), repeat: () => () => undefined,
};
const mic = browserMic(environment);
let muted = true;
document.body.innerHTML = '<button id="b" style="width:300px;height:200px">mute</button>';
document.querySelector('#b')?.addEventListener('click', () => {
  muted = !muted;
  mic.setMuted(muted);
  if (muted) return;
  pressedAt = performance.now();
  const voice = new AudioBufferSourceNode(made, { buffer: clip });
  voice.connect(out);
  voice.start(made.currentTime + delay / 1000);
});
(globalThis as any).__first = {
  start: async (b64: string) => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const pcm = new Int16Array(bytes.buffer, 0, bytes.byteLength >> 1);
    clip = made.createBuffer(1, pcm.length, 16_000);
    clip.getChannelData(0).set(Float32Array.from(pcm, v => v / 32768));
    await made.resume();
    mic.setMuted(true);
    await mic.start(unit => void units.push({ packet: btoa(String.fromCharCode(...unit.packet)), at: performance.now() }), 'clean', cause => { error = String(cause); });
  },
  set: (ms: number) => { delay = ms; units = []; pressedAt = 0; },
  take: () => ({ units: units.map(u => ({ packet: u.packet, after: pressedAt > 0 ? Math.round(u.at - pressedAt) : -1 })), error }),
};
