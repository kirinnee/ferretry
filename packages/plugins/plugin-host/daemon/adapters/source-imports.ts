/** Bun's parser reads import specifiers without evaluating the source or loading any dependency. */
export function sourceImports(path: string, content: string): readonly string[] {
  // Native JSON/TOML is data. A file carrying code through an explicit loader must pass the same parser as source.
  if (/\.(?:json|toml)$/iu.test(path)) {
    try {
      if (/\.json$/iu.test(path)) JSON.parse(content);
      else Bun.TOML.parse(content);
      return [];
    } catch {
      /* It can still be code loaded with an explicit source loader. */
    }
  }
  const loader = /\.[jt]sx$/iu.test(path) ? 'tsx' : 'ts';
  try {
    return new Bun.Transpiler({ loader }).scan(content).imports.map(entry => entry.path);
  } catch {
    throw new Error(`${path}: imports could not be read. Bundle this plugin before publishing it.`);
  }
}
