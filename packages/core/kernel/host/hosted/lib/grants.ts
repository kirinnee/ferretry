import { fail, type EngineMethod, type RawHandler } from '../../../bus/index.ts';
import {
  HOST_METHODS,
  type HostMethodName,
  type ProcessGrants,
  type RootGrant,
  type StateGrant,
} from '../../../contract/bus/index.ts';

/**
 * What a hosted process may touch comes from its OWNER's manifest and never more (docs/process-bus.md rule 4). The
 * inputs here are already decided by the host: the roots and state files it resolved inside the owner's declared
 * folders. This only joins them with the host methods the owner's `tail` half asks for.
 */
export interface OwnerDeclaration {
  /** The host methods the owner's `tail` half names. Absent: none (there is no default of "all"). */
  readonly hostMethods?: readonly string[];
  /** What the owner's `permissions` allow, only as far as a host method needs it. */
  readonly permissions?: {
    readonly network?: readonly unknown[];
    readonly spawn?: readonly unknown[];
    readonly secrets?: readonly string[];
  };
  readonly roots?: readonly RootGrant[];
  readonly state?: readonly StateGrant[];
  readonly masks?: boolean;
}

/** A host method that needs a permission the owner must also hold; every other one is the owner's to ask for. */
const NEEDS: Readonly<Partial<Record<HostMethodName, (declaration: OwnerDeclaration) => boolean>>> = {
  fetch: declaration => (declaration.permissions?.network?.length ?? 0) > 0,
  spawn: declaration => (declaration.permissions?.spawn?.length ?? 0) > 0,
  'secret.use': declaration => (declaration.permissions?.secrets?.length ?? 0) > 0,
};

/**
 * The host methods one owner may call: what it named, that exists, and that its permissions allow. In `HOST_METHODS` order.
 * This decides WHICH methods, never what a call's arguments may reach: inside a granted method (`fetch`: declared hosts,
 * `spawn`: declared programs, `secret.use`: declared names) each handler narrows its own arguments (FT-7b).
 */
export function hostMethodsFor(declaration: OwnerDeclaration): readonly HostMethodName[] {
  const named = new Set(declaration.hostMethods ?? []);
  return HOST_METHODS.filter(method => named.has(method) && (NEEDS[method]?.(declaration) ?? true));
}

export function grantsFor(declaration: OwnerDeclaration): ProcessGrants {
  return {
    roots: declaration.roots ?? [],
    masks: declaration.masks ?? false,
    state: declaration.state ?? [],
  };
}

/**
 * What the engine is given to answer a process's own requests, held to the grant: a granted method keeps its registered
 * method and handler, a HOST method that is not granted answers `not-granted` (as a value, and its handler never runs),
 * and any other name is dropped, so it answers `unknown-method`. The engine itself never reads the welcome's list.
 */
export function confineHostMethods(
  declaration: OwnerDeclaration,
  methods: Readonly<Record<string, EngineMethod>>,
  handlers: Readonly<Record<string, RawHandler>>,
): { readonly methods: Record<string, EngineMethod>; readonly handlers: Record<string, RawHandler> } {
  const granted = new Set<string>(hostMethodsFor(declaration));
  const refused: RawHandler = async () => fail('not-granted');
  const confined = {
    methods: Object.create(null) as Record<string, EngineMethod>,
    handlers: Object.create(null) as Record<string, RawHandler>,
  };
  for (const name of HOST_METHODS) {
    const method = Object.hasOwn(methods, name) ? methods[name] : undefined;
    const handler = Object.hasOwn(handlers, name) ? handlers[name] : undefined;
    if (granted.has(name) && method !== undefined && handler !== undefined) {
      confined.methods[name] = method;
      confined.handlers[name] = handler;
    } else if (!granted.has(name)) {
      confined.methods[name] = { effect: 'none' };
      confined.handlers[name] = refused;
    }
  }
  return confined;
}
