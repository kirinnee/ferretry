import type { ChatRefreshEnvironment } from './chat-refresh.ts';

/** The browser's clock, timers and visibility, for the refresh (today's `browserWorkspaceRefreshEnvironment`). */
export const browserChatRefreshEnvironment: ChatRefreshEnvironment = {
  visible: () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  setInterval: (callback, milliseconds) => globalThis.setInterval(callback, milliseconds),
  clearInterval: handle => globalThis.clearInterval(handle as ReturnType<typeof globalThis.setInterval>),
  onVisibility: callback => {
    if (typeof document === 'undefined') return () => undefined;
    document.addEventListener('visibilitychange', callback);
    return () => document.removeEventListener('visibilitychange', callback);
  },
  now: () => Date.now(),
  setTimeout: (callback, milliseconds) => globalThis.setTimeout(callback, milliseconds),
  clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};
