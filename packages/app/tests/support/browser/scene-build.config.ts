/** EXPERIMENT ONLY: the app's own Vite config, building one scene module as one bundle (`SCENE_ENTRY` -> `SCENE_OUT`). Run by `vite build`. */
import { mergeConfig } from 'vite';
import app from '../../../vite.config.ts';

const entry = process.env.SCENE_ENTRY ?? '';
const merged = mergeConfig(app, {
  logLevel: 'error',
  mode: 'development',
  define: { 'process.env.NODE_ENV': '"development"' },
  plugins: [
    {
      name: 'node-crypto-stub',
      enforce: 'pre',
      resolveId: (id: string) => (id === 'node:crypto' ? '\0node-crypto-stub' : undefined),
      load: (id: string) =>
        id === '\0node-crypto-stub'
          ? "export const createHash = () => { throw new Error('node:crypto is not available in a browser scene'); }; export default {};"
          : undefined,
    },
  ],
  build: {
    outDir: process.env.SCENE_OUT,
    emptyOutDir: true,
    minify: false,
    cssMinify: false,
    cssCodeSplit: false,
    modulePreload: false,
    reportCompressedSize: false,
  },
});
// The landing page, the release stamp and the prefetch list belong to the app's own documents; a scene has one page of its own.
const documents = new Set(['fy-get-started-page', 'fy-release-version']);
merged.plugins = merged.plugins
  .flat(3)
  .filter((plugin: { name?: string } | false | null) => !plugin || !documents.has(plugin.name ?? ''));
merged.build.rollupOptions = { input: { scene: entry }, output: { entryFileNames: 'assets/scene.js' } };
export default merged;
