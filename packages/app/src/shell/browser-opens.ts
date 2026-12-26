import { browserNotificationOpens, type NotificationOpenInbox } from '../worker/notification-open.ts';
import { browserLaunchLinks, type LaunchInbox } from './launch-links.ts';

/**
 * The two ways the browser asks the running page to open something, made once by the entry point BEFORE React mounts so
 * neither is ever lost to an app that is still starting: a notification tap from the worker (S6) and a link tapped with the
 * installed app open, handed over in `launchQueue` (S3). Each is held until the router is up.
 */
export const browserOpens = (
  page: { readonly location: { readonly origin: string } } & object,
  navigator: Parameters<typeof browserNotificationOpens>[1],
): { readonly notificationOpens: NotificationOpenInbox; readonly launchLinks: LaunchInbox } => ({
  notificationOpens: browserNotificationOpens(page, navigator),
  launchLinks: browserLaunchLinks(page, page),
});
