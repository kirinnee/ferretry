/**
 * The browser entry for the real-component `fy-render` evidence, and the ONE
 * source of fixture truth for it.
 *
 * WHY THIS IS A TRACKED FILE RATHER THAN A STRING. It used to be a template
 * literal inside `fy-render-component.visual.test.tsx`, which the test wrote into
 * `.artifacts/` and then handed to `Bun.build`. Three things were wrong with that.
 * The JSX was never typechecked. The test wrote a source file into the repository
 * to build it. And that `Bun.build` call — the only one traversing the real
 * component graph — is the operation an independent diagnosis pinned as the wedge
 * that hung the two-file integration run, which is the configuration
 * `scripts/ci/test.sh int` uses.
 *
 * Now the compile happens in a child process
 * (`scripts/build-fy-render-integration-fixture.ts`) and this module is its
 * entrypoint. It is tracked, so the evidence reproduces; it is typechecked, so the
 * scene cannot drift from the component's props; and no `Bun.build` runs inside the
 * test runner.
 *
 * IT MOUNTS THE SHIPPED COMPONENT AND NOTHING ELSE. No daemon, no transcript, no
 * routing — none of them change what `FyRenderBlock` does, and pulling the app
 * shell in is what made the old scene's module graph large enough to be a problem.
 * `parseFyRender` is the real grammar, so a fixture that would not parse in
 * production fails here too.
 */
import { swatchAttributes } from '@ferretry/app';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { FyRenderBlock } from '../../../../app/render/fy-render-block.tsx';
import { type FyRenderWorkspaceReader, isFyRenderEmbedBlock, parseFyRender } from '../../../../app/render/fy-render.ts';
import { FY_RENDER_VISUAL_CASES } from './fy-render-visual-cases.ts';

/** `?case=` selects a fixture. */
const which = new URLSearchParams(location.search).get('case') ?? 'mermaid';

/** `?case=face`: a face file the test page hands in (`window.fyFaceFile`), drawn as an html block with the line of ours under it. */
const faceFile = (window as unknown as { fyFaceFile?: string }).fyFaceFile;
const source =
  which === 'face' && faceFile !== undefined
    ? `type: html\nalt: A new look for the whole app\n---\n${faceFile}`
    : FY_RENDER_VISUAL_CASES[which];
if (source === undefined) throw new Error(`no such fy-render fixture: ${which}`);

// The look the app reads is three root attributes (`data-style`, `data-palette`, `data-mode`); the page also keeps
// `data-theme="<palette>-<mode>"` for the watchers that still read it. `?theme=studio-light` sets them before the block
// mounts, and `window.fySetLook('mission-dark')` is how a test switches them afterwards, the way the real shell does.
const setLook = (name: string): void => {
  const root = document.documentElement;
  const { 'data-style': style, 'data-palette': palette, 'data-mode': mode } = swatchAttributes(name);
  root.setAttribute('data-style', style);
  root.setAttribute('data-palette', palette);
  root.setAttribute('data-mode', mode);
  root.setAttribute('data-theme', name);
};
Object.assign(window, { fySetLook: setLook });
setLook(
  new URLSearchParams(location.search).get('theme') ??
    document.documentElement.getAttribute('data-theme') ??
    'studio-dark',
);

const parsed = parseFyRender(source);
if (!parsed.ok) throw new Error(`fixture did not parse: ${parsed.reason}`);
if (isFyRenderEmbedBlock(parsed.block)) throw new Error('fixture is an embed block');
const block = parsed.block;

/** A workspace read that answers `tall.png` with a 400x3000 picture drawn here, so no file or network is involved. */
const readWorkspaceMedia: FyRenderWorkspaceReader = async path => {
  if (path !== 'tall.png') return { ok: false, reason: 'missing' };
  const canvas = document.createElement('canvas');
  canvas.width = 400;
  canvas.height = 3_000;
  const context = canvas.getContext('2d');
  if (context === null) return { ok: false, reason: 'unavailable' };
  const gradient = context.createLinearGradient(0, 0, 0, 3_000);
  gradient.addColorStop(0, '#6aa3d8');
  gradient.addColorStop(1, '#d8a36a');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 400, 3_000);
  const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/png'));
  if (blob === null) return { ok: false, reason: 'unavailable' };
  return { ok: true, bytes: new Uint8Array(await blob.arrayBuffer()) };
};

/** The line of ours only remembers the presses (`window.fyFaceCalls`): the app's own store is not in this scene. */
const faceCalls: string[] = [];
Object.assign(window, { fyFaceCalls: faceCalls });
const faceActions = {
  tell: (words: string) => void faceCalls.push(`tell:${words}`),
  undo: () => void faceCalls.push('undo'),
  use: (file: string) => void faceCalls.push(`use:${file.length}`),
};

const root = document.getElementById('root');
if (root === null) throw new Error('the scene has no #root to mount into');

createRoot(root).render(
  <StrictMode>
    {/* An `.md` column, as in a transcript, so a fallback wears the ordinary fence's styling. */}
    <div className="scene-pad md">
      <FyRenderBlock block={block} face={faceActions} readWorkspaceMedia={readWorkspaceMedia} />
    </div>
  </StrictMode>,
);
