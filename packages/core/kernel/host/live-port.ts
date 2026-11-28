/**
 * A cached provider is still a live capability: check its owner again at each property access and invocation. What it hands out
 * still READS like the owner's value: `in`, the prototype and `Array.isArray` answer for the owner's object, because a consumer that
 * validates it (a schema parser asks all three) must not see an empty stand-in with every field missing.
 */
export function livePort<T>(value: T, check: () => void): T {
  if ((typeof value !== 'object' || value === null) && typeof value !== 'function') return value;
  const cache = new WeakMap<object, unknown>();
  const wrap = (source: object, receiver?: object): unknown => {
    const callable = typeof source === 'function';
    // A function is wrapped for the object it was read from: one shared by many owners (`Array.prototype.values`) must not stay
    // bound to the first, so only an object is remembered.
    const existing = callable ? undefined : cache.get(source);
    if (existing !== undefined) return existing;
    const proxy = new Proxy(callable ? () => {} : Array.isArray(source) ? [] : {}, {
      get: (_target, key) => {
        check();
        if (callable && key === 'bind')
          return (thisArg: unknown, ...args: unknown[]) => {
            check();
            return wrap(Reflect.apply(Function.prototype.bind, source, [receiver ?? thisArg, ...args]));
          };
        const field = Reflect.get(source, key, source);
        return (typeof field === 'object' && field !== null) || typeof field === 'function'
          ? wrap(field, source)
          : field;
      },
      apply: (_target, _this, args) => {
        check();
        return Reflect.apply(source as (...args: unknown[]) => unknown, receiver, args);
      },
      has: (_target, key) => {
        check();
        return Reflect.has(source, key);
      },
      getPrototypeOf: () => Reflect.getPrototypeOf(source),
      ownKeys: target => [...new Set([...Reflect.ownKeys(target), ...Reflect.ownKeys(source)])],
      getOwnPropertyDescriptor: (target, key) => {
        const own = Reflect.getOwnPropertyDescriptor(target, key);
        if (own?.configurable === false) return own;
        const descriptor = Reflect.getOwnPropertyDescriptor(source, key);
        return descriptor === undefined ? own : { ...descriptor, configurable: true };
      },
    });
    if (!callable) cache.set(source, proxy);
    return proxy;
  };
  return wrap(value as object) as T;
}
