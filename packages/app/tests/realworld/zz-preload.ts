import { appendFileSync } from 'node:fs';
/** Every outside address answers from here: made-up numbers, no network. Host, path and time are written down, never a header. */
const at = (ms: number) => new Date(Date.now() + ms);
const H = 3_600_000;
const answers: Record<string, () => unknown> = {
  'api.anthropic.com/api/oauth/usage': () => ({ five_hour: { utilization: 42, resets_at: at(2 * H).toISOString() }, seven_day: { utilization: 11, resets_at: at(72 * H).toISOString() } }),
  'chatgpt.com/backend-api/wham/usage': () => ({ plan_type: 'pro', rate_limit: { limit_reached: false, primary_window: { used_percent: 37, reset_at: Math.floor(at(2 * H).getTime() / 1000), limit_window_seconds: 18_000 }, secondary_window: { used_percent: 9, reset_after_seconds: 86_400, limit_window_seconds: 604_800 } } }),
  'api.z.ai/api/monitor/usage/quota/limit': () => ({ code: 200, msg: 'ok', success: true, data: { limits: [{ type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 31, nextResetTime: at(72 * H).getTime() }, { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 64, nextResetTime: at(2 * H).getTime() }] } }),
  'www.minimax.io/v1/token_plan/remains': () => ({ model_remains: [{ model_name: 'general', current_interval_remaining_percent: 80, current_weekly_remaining_percent: 40, remains_time: H }], base_resp: { status_code: 0, status_msg: 'success' } }),
  'api.deepseek.com/user/balance': () => ({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '12.50', granted_balance: '0.00', topped_up_balance: '12.50' }] }),
  'api.moonshot.ai/v1/users/me/balance': () => ({ code: 0, data: { available_balance: 49.5, voucher_balance: 46.5, cash_balance: 3 }, scode: '0x0', status: true }),
  'openrouter.ai/api/v1/key': () => ({ data: { label: 'made-up', limit: 10, usage: 4.2, limit_remaining: 5.8, limit_reset: 'monthly', usage_monthly: 4.2, is_free_tier: false } }),
  'ai-gateway.vercel.sh/v1/credits': () => ({ balance: '95.50', total_used: '4.50' }),
};
const real = globalThis.fetch;
globalThis.fetch = Object.assign(
  async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return await real(input, init);
    const key = `${url.hostname}${url.pathname}`;
    appendFileSync(process.env.ASKED!, `${Date.now()} ${key}\n`);
    const answer = answers[key];
    return answer === undefined ? Response.json({ error: 'made-up world' }, { status: 404 }) : Response.json(answer());
  },
  { preconnect: real.preconnect },
) as typeof fetch;
