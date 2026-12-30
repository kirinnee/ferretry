/**
 * Loaded into a test's daemon (`fresh-daemon.ts`, `makerAt`): a request to the maker's API goes to the test's own server, whole. It is
 * loaded after the loopback fence, so what it does not know still meets the fence.
 */
const at = process.env.FY_TEST_MAKER_AT ?? '';
const MAKERS: readonly string[] = ['api.anthropic.com', 'chatgpt.com'];

if (at !== '')
  globalThis.fetch = new Proxy(globalThis.fetch, {
    apply(target, self, args) {
      const [input, ...rest] = args as [unknown, ...unknown[]];
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!MAKERS.includes(url.hostname)) return Reflect.apply(target, self, args);
      const moved = `${at}${url.pathname}${url.search}`;
      return Reflect.apply(target, self, [input instanceof Request ? new Request(moved, input) : moved, ...rest]);
    },
  });
