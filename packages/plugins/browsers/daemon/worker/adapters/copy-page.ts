import type { ElementHandle, Page } from 'playwright-core';
import { playwrightNodeOf } from '../../target/lib/fields.ts';
import type { CopyFrame, CopyHandle, CopyablePage } from '../copy-read.ts';
import { trustedFrameOrigin, type FrameOriginCdp } from '../frame-origin.ts';

/** The pinned in-process Playwright frame identity; absent means refuse, never infer it from an address. */
function frameIdOf(frame: CopyFrame): string | undefined {
  const client = frame as CopyFrame & { _connection?: { toImpl?: (object: unknown) => unknown } };
  const server = client._connection?.toImpl?.(frame) as { _id?: unknown } | undefined;
  return typeof server?._id === 'string' && server._id !== '' ? server._id : undefined;
}

/** Secure-copy's handle: the existing pinned browser-node reach, plus the owning frame's browser id. */
function copyHandleOf(handle: ElementHandle, pageCdp: () => Promise<FrameOriginCdp>): CopyHandle {
  return {
    ownerFrame: async () => await handle.ownerFrame(),
    declaredOrigin: async () => await handle.evaluate(element => element.ownerDocument?.defaultView?.origin),
    dispose: async () => await handle.dispose(),
    identity: async frame => {
      if (frame !== (await handle.ownerFrame()) || frame.isDetached()) return undefined;
      const frameId = frameIdOf(frame);
      if (frameId === undefined) return undefined;
      const held = await playwrightNodeOf(handle);
      const node = held.node as { backendNodeId?: unknown };
      const backendNodeId = node.backendNodeId;
      if (typeof backendNodeId !== 'number' || !Number.isSafeInteger(backendNodeId) || backendNodeId <= 0)
        return undefined;
      const cdp = await pageCdp();
      const info = (await cdp.send('Target.getTargetInfo', {})) as { targetInfo?: { targetId?: unknown } };
      // A backend node id is unique only within its target. OOP frames we cannot resolve here fail closed.
      if (typeof held.targetId !== 'string' || held.targetId !== info.targetInfo?.targetId) return undefined;
      return { cdp, frameId, backendNodeId };
    },
  };
}

/** The page, with the browser's own answer for a frame's security origin (never the page's `self.origin`, which a script can overwrite). */
export function copyPageOf(page: Page, pageCdp: () => Promise<FrameOriginCdp>): CopyablePage {
  const frameOrigin = async (): Promise<string> => await trustedFrameOrigin(await pageCdp());
  return {
    locator: selector => {
      const raw = page.locator(selector).first();
      const locator: ReturnType<CopyablePage['locator']> = {
        first: () => locator,
        count: async () => await raw.count(),
        elementHandle: async options => {
          const handle = await raw.elementHandle(options);
          return handle === null ? null : copyHandleOf(handle, async () => await pageCdp());
        },
      };
      return locator;
    },
    frameOrigin,
  };
}
