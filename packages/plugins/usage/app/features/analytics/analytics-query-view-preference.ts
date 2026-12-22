/** Single result or trend: a device preference, kept in this browser. */
import { devicePreference, localKey } from '@ferretry/app';
import { QUERY_VIEWS, type QueryView } from './analytics-query-trend.ts';

/** The sole browser-storage key for the Query page's Single/Trend choice. */
const QUERY_VIEW_KEY = localKey('usage', 'query-view');

export const queryViewPreference = devicePreference<QueryView>(QUERY_VIEW_KEY, QUERY_VIEWS, 'single');
