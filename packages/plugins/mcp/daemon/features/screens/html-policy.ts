/** Parse inert markup with Bun's HTML parser. A regex alone must not decide which tags a browser sees. */
export async function screenHtmlRefusal(html: string): Promise<string | undefined> {
  let external = false;
  let moduleMap = false;
  let scripts = '';
  await new HTMLRewriter()
    .on('script', {
      element(element) {
        if (['src', 'href', 'xlink:href'].some(name => element.hasAttribute(name))) external = true;
        if (element.getAttribute('type')?.trim().toLowerCase() === 'importmap') moduleMap = true;
      },
      text(chunk) {
        scripts += chunk.text;
      },
    })
    .transform(new Response(html))
    .text();
  // Imports are refused, including relative imports: reviewed screens must carry their executable bytes in full.
  if (external || moduleMap || /\b(?:import|importScripts)\b/u.test(scripts))
    return 'This screen loads scripts from outside the reviewed page. It cannot be approved.';
  return undefined;
}
