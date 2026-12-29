/**
 * Gives the text that is read to its end a size (the page has no layout of its own here): a box of `scroll` pixels in 100 shows a text longer than
 * itself, and one of 100 in 100 fits, so its end is in sight at once. Returns what puts the old sizes back.
 */
export function boxSizes(scroll: number): () => void {
  const proto = HTMLElement.prototype;
  const had = ['scrollHeight', 'clientHeight'].map(name => Object.getOwnPropertyDescriptor(proto, name));
  const size = (own: number) =>
    function (this: HTMLElement) {
      return this.hasAttribute('data-read-to-end') ? own : 0;
    };
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get: size(scroll) });
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get: size(100) });
  return () => {
    ['scrollHeight', 'clientHeight'].forEach((name, index) => {
      const old = had[index];
      if (old === undefined) Reflect.deleteProperty(proto, name);
      else Object.defineProperty(proto, name, old);
    });
  };
}
