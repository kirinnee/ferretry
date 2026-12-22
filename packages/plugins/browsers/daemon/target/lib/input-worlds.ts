import type { InputCdpSession } from './fields.ts';

const ISOLATED_WORLD = 'ferretry-input';

export class Refusal extends Error {}

export const objectOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};

export async function ask(session: InputCdpSession, method: string, params?: Readonly<Record<string, unknown>>) {
  return objectOf(await session.send(method, params));
}

/** The ids of the frames a session owns, its root first: the main frame, or an out-of-process frame's own top. */
function frameIdsOf(tree: unknown): string[] {
  const ids: string[] = [];
  const walk = (entry: unknown): void => {
    const node = objectOf(entry);
    const id = objectOf(node.frame).id;
    if (typeof id === 'string' && id !== '') ids.push(id);
    if (Array.isArray(node.childFrames)) for (const child of node.childFrames as readonly unknown[]) walk(child);
  };
  walk(tree);
  return ids;
}

/** A field as an object of the trusted world, and the context of its session's root frame for the focus proof. */
export interface TrustedField {
  readonly objectId: string;
  readonly rootContextId: number;
  readonly contextId: number;
}

/** The isolated worlds made for one write, one per session and frame, so a card of several fields makes each once. */
export class IsolatedWorlds {
  private readonly made = new Map<InputCdpSession, Map<string, number>>();

  private async worldOf(session: InputCdpSession, frameId: string): Promise<number> {
    let frames = this.made.get(session);
    if (frames === undefined) {
      frames = new Map();
      this.made.set(session, frames);
    }
    const known = frames.get(frameId);
    if (known !== undefined) return known;
    const created = await ask(session, 'Page.createIsolatedWorld', { frameId, worldName: ISOLATED_WORLD });
    const contextId = created.executionContextId;
    if (typeof contextId !== 'number') throw new Refusal();
    frames.set(frameId, contextId);
    return contextId;
  }

  async rootContext(session: InputCdpSession): Promise<number> {
    const [root] = frameIdsOf(objectOf(await ask(session, 'Page.getFrameTree')).frameTree);
    if (root === undefined) throw new Refusal();
    return await this.worldOf(session, root);
  }

  /** Resolves the node in the first frame of the session whose world can hold it; a refusal when none can. */
  async resolve(session: InputCdpSession, backendNodeId: number): Promise<TrustedField> {
    const frames = frameIdsOf(objectOf(await ask(session, 'Page.getFrameTree')).frameTree);
    const [root] = frames;
    if (root === undefined) throw new Refusal();
    const rootContextId = await this.worldOf(session, root);
    for (const frameId of frames) {
      try {
        const executionContextId = await this.worldOf(session, frameId);
        const resolved = objectOf(
          objectOf(await ask(session, 'DOM.resolveNode', { backendNodeId, executionContextId })).object,
        );
        if (typeof resolved.objectId === 'string')
          return { objectId: resolved.objectId, rootContextId, contextId: executionContextId };
      } catch {
        // This frame cannot hold the node (or is gone); the next may.
      }
    }
    throw new Refusal();
  }
}
