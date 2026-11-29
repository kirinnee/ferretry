/**
 * A cached provider is still a live capability: check its owner again at each property access and invocation. What it hands out
 * still READS like the owner's value: `in`, the prototype and `Array.isArray` answer for the owner's object, because a consumer that
 * validates it (a schema parser asks all three) must not see an empty stand-in with every field missing.
 */
export function livePort<T>(value: T, check: () => void): T {
  if ((typeof value !== 'object' || value === null) && typeof value !== 'function') return value;
  const cache = new WeakMap<object, unknown>();
  const methods = new WeakMap<object, WeakMap<object, unknown>>();
  const wrapValue = (field: unknown, receiver?: object): unknown =>
    (typeof field === 'object' && field !== null) || typeof field === 'function' ? wrap(field, receiver) : field;
  const denyMutation = (): false => {
    check();
    return false;
  };
  const wrap = (source: object, receiver?: object): unknown => {
    const callable = typeof source === 'function';
    // Remember a method for each receiver: shared functions keep both their identity and the right owner.
    let sourceCache = cache;
    if (callable && receiver !== undefined) {
      sourceCache = methods.get(receiver) ?? new WeakMap<object, unknown>();
      methods.set(receiver, sourceCache);
    }
    const existing = sourceCache.get(source);
    if (existing !== undefined) return existing;
    const proxy = new Proxy(callable ? () => {} : Array.isArray(source) ? [] : {}, {
      get: (_target, key) => {
        check();
        // Borrowed array methods use their realm's Array when the default species is absent. Do not make provider
        // constructors callable with `new`: a raw instance would expose the provider's custom prototype again.
        if (source === Array && key === Symbol.species) return undefined;
        if (callable && key === 'bind')
          return (thisArg: unknown, ...args: unknown[]) => {
            check();
            return wrap(Reflect.apply(Function.prototype.bind, source, [receiver ?? thisArg, ...args]));
          };
        const field = Reflect.get(source, key, source);
        return wrapValue(field, source);
      },
      apply: (_target, _this, args) => {
        check();
        return Reflect.apply(source as (...args: unknown[]) => unknown, receiver, args);
      },
      has: (_target, key) => {
        check();
        return Reflect.has(source, key);
      },
      getPrototypeOf: () => {
        check();
        const prototype = Reflect.getPrototypeOf(source);
        // Keep realm intrinsics recognizable (plain-object validation relies on this), but never expose a provider's
        // mutable custom prototype. Its fields and constructor are capabilities too.
        return prototype === null ||
          prototype === Object.prototype ||
          prototype === Array.prototype ||
          prototype === Function.prototype
          ? prototype
          : (wrap(prototype) as object);
      },
      ownKeys: target => {
        check();
        return [...new Set([...Reflect.ownKeys(target), ...Reflect.ownKeys(source)])];
      },
      getOwnPropertyDescriptor: (target, key) => {
        check();
        const own = Reflect.getOwnPropertyDescriptor(target, key);
        // An array's non-configurable length is writable, so reporting its live value respects the proxy invariant.
        if (Array.isArray(source) && key === 'length') return { ...own, value: source.length };
        if (own?.configurable === false) return own;
        const descriptor = Reflect.getOwnPropertyDescriptor(source, key);
        if (descriptor === undefined) return own;
        if ('value' in descriptor)
          return { ...descriptor, value: wrapValue(descriptor.value, source), configurable: true };
        const getter = descriptor.get;
        return {
          ...descriptor,
          get:
            getter === undefined
              ? undefined
              : (wrap(() => wrapValue(Reflect.apply(getter, source, []), source)) as () => unknown),
          set: descriptor.set === undefined ? undefined : (wrap(descriptor.set, source) as (value: unknown) => void),
          configurable: true,
        };
      },
      set: denyMutation,
      defineProperty: denyMutation,
      deleteProperty: denyMutation,
      setPrototypeOf: denyMutation,
      preventExtensions: denyMutation,
      isExtensible: target => {
        check();
        return Reflect.isExtensible(target);
      },
    });
    sourceCache.set(source, proxy);
    return proxy;
  };
  return wrap(value as object) as T;
}
