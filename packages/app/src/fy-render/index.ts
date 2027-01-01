/**
 * `@ferretry/app` — the numbers and the page look that the frames code runs in (`scripts/fy-render-shell`, `scripts/mcp-app-shell`) and the plugins
 * that open them agree on. They live in the app package because the frames are built here and a package reaches another only through a contract or a
 * package export. Each module has no dependency, so a frame stays small.
 */
export * from './bounds.ts';
export * from './html-kit.ts';
