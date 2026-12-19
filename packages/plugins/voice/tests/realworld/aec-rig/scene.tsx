// The voice rig's scene (the SHIPPED voice mode on a page, with its recorder) plus this rig's probe. Bundled by `rig.ts`.
// The package says `sideEffects: false`, so a bare `import '…'` of either file would be dropped by the bundler: the probe is CALLED and the
// rig's scene is loaded by a dynamic import, which stays.
import { installProbe } from './probe.ts';

installProbe();
await import('../voice-rig/scene.tsx');
