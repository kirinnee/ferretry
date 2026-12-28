/** One turn of the loop, as the kernel's clock gives it for a sleep of zero. */
export const breathe = async (): Promise<void> => await new Promise(resolve => setImmediate(resolve));
