/** Parse inert markup with Bun's HTML parser. A regex alone must not decide which tags a browser sees. */
export async function screenHtmlRefusal(html: string): Promise<string | undefined> {
  let external = false;
  let moduleMap = false;
  const scripts: string[] = [];
  let executable = false;
  await new HTMLRewriter()
    .on('script', {
      element(element) {
        if (['src', 'href', 'xlink:href'].some(name => element.hasAttribute(name))) external = true;
        if (element.getAttribute('type')?.trim().toLowerCase() === 'importmap') moduleMap = true;
        const type = (element.getAttribute('type') ?? '').trim().toLowerCase();
        executable =
          type === '' || type === 'module' || /^(?:text|application)\/(?:x-)?(?:java|ecma)script(?:;|$)/u.test(type);
        if (executable) scripts.push('');
      },
      text(chunk) {
        if (executable) scripts[scripts.length - 1] += chunk.text;
      },
    })
    .transform(new Response(html))
    .text();
  if (external || moduleMap) return 'This screen loads scripts from outside the reviewed page. It cannot be approved.';
  const scan = new Bun.Transpiler({ loader: 'js' });
  // Give other daemon work a turn before scanning a bounded page. No third-party code is executed.
  await Bun.sleep(1);
  let yieldedAt = performance.now();
  for (const script of scripts) {
    try {
      if (scan.scanImports(script).some(entry => entry.kind === 'import-statement' || entry.kind === 'dynamic-import'))
        return 'This screen loads scripts from outside the reviewed page. It cannot be approved.';
      if (performance.now() - yieldedAt >= 20) {
        await Bun.sleep(1);
        yieldedAt = performance.now();
      }
    } catch {
      return 'This screen’s JavaScript could not be checked. It cannot be approved.';
    }
  }
  // Computed import(expr) and importScripts are left to the unchanged sealed frame's script/worker policy.
  return undefined;
}
