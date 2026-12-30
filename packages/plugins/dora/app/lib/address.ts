/** An address inside the machine this page is open on (`/d/<machine>/…`). */
export const onThisMachine = (path: string): string => {
  const machine = /^\/d\/([^/]+)(?:\/|$)/u.exec(globalThis.location?.pathname ?? '')?.[1];
  return machine === undefined ? path : `/d/${machine}${path}`;
};
