import { beforeEach, describe, expect, it, vi } from 'vitest';

// odd/tasks/link-page.md S6 (ADR 0019): a bio link with ?src=<code> on /enlaces records the
// touch in the tracking cookie and redirects to the clean /enlaces, like every public page.

const api = vi.fn();
vi.mock('$app/env', () => ({ dev: false }));
vi.mock('#lib/server/api', () => ({ api: (...args: unknown[]) => api(...args) }));
vi.mock('#lib/server/site.js', () => ({ loadSite: async () => ({ site: { theme: { css: '', defaultMode: 'dark' } }, suspended: false }) }));
vi.mock('#lib/server/admin-session.js', () => ({ verifiedAdminPermissions: async () => null }));

const { handle } = await import('../../../hooks.server');

function event(path: string) {
	const set = vi.fn();
	const url = new URL(`https://tienda.test${path}`);
	return {
		set,
		event: {
			url,
			request: new Request(url, { method: 'GET' }),
			isDataRequest: false,
			cookies: { get: () => undefined, set },
			locals: {},
			getClientAddress: () => '203.0.113.9',
			fetch
		} as never
	};
}

beforeEach(() => api.mockReset());

describe('tracking links on /enlaces (S6)', () => {
	it('records the touch of an active link and redirects to /enlaces without the code', async () => {
		const until = new Date(Date.now() + 7 * 86_400_000);
		api.mockResolvedValue({ ok: true, status: 200, data: { code: 'bio23456', until: until.toISOString() } });
		const { event: request, set } = event('/enlaces?src=bio23456');
		const resolve = vi.fn();
		await expect(handle({ event: request, resolve })).rejects.toMatchObject({ status: 303, location: '/enlaces' });
		expect(api).toHaveBeenCalledWith(expect.anything(), '/public/tracking-links/bio23456');
		expect(resolve).not.toHaveBeenCalled();
		expect(set).toHaveBeenCalledTimes(1);
		const [name, value, options] = set.mock.calls[0]!;
		expect(name).toBe('sortea_src');
		expect(JSON.parse(value).t.map((touch: unknown[]) => touch[0])).toEqual(['bio23456']);
		expect(options).toMatchObject({ path: '/', httpOnly: true, secure: true, sameSite: 'lax', expires: new Date(Math.floor(until.getTime() / 1000) * 1000) });
	});

	it('drops an unknown code from the address without recording anything', async () => {
		api.mockResolvedValue({ ok: false, status: 404, code: 'not_found', message: 'No encontrado' });
		const { event: request, set } = event('/enlaces?src=zzzz9999');
		await expect(handle({ event: request, resolve: vi.fn() })).rejects.toMatchObject({ status: 303, location: '/enlaces' });
		expect(set).not.toHaveBeenCalled();
	});
});
