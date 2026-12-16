// The speaker gate's page: the AEC rig's scene (the SHIPPED voice mode, its recorder and the AEC probe), bundled from this folder so the
// rig's own `scene.tsx` stays the one other gates build from. Loaded by a dynamic import, as the AEC rig's scene is (`sideEffects: false`).
await import('../aec-rig/scene.tsx');
