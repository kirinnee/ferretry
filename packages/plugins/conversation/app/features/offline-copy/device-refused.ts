import { DaemonCallError } from '@ferretry/app';

/** The machine code a call carries when a session ended with the device-refused close (`4403`). */
const DEVICE_REFUSED = 'device_refused';

/**
 * Whether a failed read is the machine saying it no longer accepts this device (`4403`): the call error the shell's
 * client throws once a session ended with that close. Reads one `cause` level too, as `isCarrierOutage` does. Total.
 */
export const isDeviceRefused = (error: unknown): boolean => {
  if (error instanceof DaemonCallError) return error.code === DEVICE_REFUSED;
  return error instanceof Error && error.cause instanceof DaemonCallError && error.cause.code === DEVICE_REFUSED;
};
