import { builtinModules } from 'node:module';
/** Bun's parser reads import specifiers without evaluating the source or loading any dependency. */
export function sourceImports(path: string, content: string): readonly string[] {
  const loader = /\.[jt]sx$/iu.test(path) ? 'tsx' : 'ts';
  try {
    return new Bun.Transpiler({ loader })
      .scan(content)
      .imports.map(entry => (builtinModules.includes(entry.path) ? `node:${entry.path}` : entry.path));
  } catch {
    throw new Error(`${path}: imports could not be read. Bundle this plugin before publishing it.`);
  }
}
