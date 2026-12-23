/**
 * The PAGE half of the built-app probe (`run.ts`): it is bundled by the app's own Vite build (so `?worker&url` gives a hashed
 * `/assets/mic-worklet-<hash>.js`) and served with the app's real headers. It does what a call does at its start: gives the
 * worklet's address as `app/index.ts` does, opens the shipped microphone reader, and counts what it sends. It reports through `window.__probe`.
 */
// First, as the app's entry does it (zod's code generation is a `new Function` the page's policy refuses).
import '../../../../../app/src/security/zod-jitless.ts';
import { browserMic, provideMicWorklet } from '../../../app/lib/stream/mic-source.ts';
import { trustedWorkerUrl } from '../../../app/shell-voice.ts';

interface Probe {
  console: string[];
  units: number;
  loud: number;
  state: string[];
  failed: string;
  refused: Record<string, string>;
  violations: string[];
  /** What the browser did with the worklet's address as a PLAIN string (not through the policy), and what it reported. */
  plain: string;
  plainViolations: string[];
}
const probe: Probe = {
  console: [],
  units: 0,
  loud: 0,
  state: [],
  failed: '',
  refused: {},
  violations: [],
  plain: '',
  plainViolations: [],
};
(globalThis as unknown as { __probe: Probe }).__probe = probe;

document.addEventListener('securitypolicyviolation', event => {
  probe.violations.push(`${event.violatedDirective}: ${event.blockedURI}`);
});
const info = console.info.bind(console);
const log = console.log.bind(console);
const warn = console.warn.bind(console);
for (const [name, original] of [
  ['info', info],
  ['log', log],
  ['warn', warn],
] as const)
  console[name] = (...parts: unknown[]) => {
    probe.console.push(parts.map(String).join(' '));
    original(...parts);
  };

// The same one line `app/index.ts` gives (the page's real loader of the hashed module).
provideMicWorklet(
  async () => (await import('../../../app/mic-worklet-assets.ts')).micWorkletUrl,
  line => console.info(line),
);

// The refused forms, through the page's own policy: anything but the app's own hashed worklet is refused.
for (const url of [
  '/assets/mic-worklet-abc.js.evil',
  '/assets/mic-worklet-.js',
  'https://evil.example/assets/mic-worklet-abc.js',
  '//evil.example/assets/mic-worklet-abc.js',
  '/assets/other-abc.js',
  '/assets/../mic-worklet-abc.js',
  'blob:https://x/abc',
  'data:text/javascript,1',
]) {
  try {
    trustedWorkerUrl(url);
    probe.refused[url] = 'ACCEPTED';
  } catch {
    probe.refused[url] = 'refused';
  }
}

const mic = browserMic(
  undefined,
  async () => ({ encode: async () => new Uint8Array(4), engine: 'wasm' as const, close: () => undefined }),
  undefined,
  () => undefined,
);
try {
  await mic.start(
    unit => {
      probe.units += 1;
      if (unit.samples.some(sample => sample !== 0)) probe.loud += 1;
    },
    'clean',
    cause => {
      probe.failed = String(cause);
    },
    state => probe.state.push(JSON.stringify(state)),
  );
} catch (cause) {
  probe.failed = String(cause);
}

// Does Chrome ask Trusted Types for `addModule()`? The address as a plain string, on a context of its own, after the call above has been judged.
{
  const before = probe.violations.length;
  try {
    const plain = (await import('../../../app/mic-worklet-assets.ts')).micWorkletUrl;
    await new AudioContext().audioWorklet.addModule(plain);
    probe.plain = 'accepted';
  } catch (cause) {
    probe.plain = `refused: ${String(cause).slice(0, 140)}`;
  }
  await new Promise(resolve => setTimeout(resolve, 200));
  probe.plainViolations = probe.violations.splice(before);
}
