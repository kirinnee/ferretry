import type { Plugin } from 'vite';

/** The page's start file loads the rest by `import()`: the head asks for the rest's files and styles at once, as it did when they were one. */
export function preloadRest(): Plugin {
  return {
    name: 'fy-preload-rest',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const bundle = ctx.bundle;
        if (bundle === undefined || !/app[\\/]index\.html$/u.test(ctx.filename)) return html;
        const chunks = Object.values(bundle).filter(item => item.type === 'chunk');
        const byFile = new Map(chunks.map(chunk => [chunk.fileName, chunk]));
        const rest = chunks.find(chunk => (chunk.facadeModuleId ?? '').endsWith('/packages/app/src/main.tsx'));
        if (rest === undefined) throw new Error('no chunk of main.tsx');
        const files = new Set<string>();
        const css = new Set<string>();
        const walk = (file: string): void => {
          const chunk = byFile.get(file);
          if (chunk === undefined || files.has(file)) return;
          files.add(file);
          for (const next of chunk.imports) walk(next);
          for (const sheet of (chunk as { viteMetadata?: { importedCss?: Set<string> } }).viteMetadata?.importedCss ?? []) css.add(sheet);
        };
        walk(rest.fileName);
        const links = [
          ...[...css].filter(file => !html.includes(`/${file}"`)).map(file => `    <link rel="stylesheet" crossorigin href="/${file}">`),
          ...[...files].filter(file => !html.includes(`/${file}"`)).map(file => `    <link rel="modulepreload" crossorigin href="/${file}">`),
        ];
        return html.replace('</head>', `${links.join('\n')}\n  </head>`);
      },
    },
  };
}
