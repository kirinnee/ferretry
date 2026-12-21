import type { ChatCompanionEnvironment } from './chat-companions.ts';

/** The browser's clock, timers and visibility, for the chat's refresh and the headless follower (`follow-ferret.ts`). */
export const browserChatCompanionEnvironment: ChatCompanionEnvironment = {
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
