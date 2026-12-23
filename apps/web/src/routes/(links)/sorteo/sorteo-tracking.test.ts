import { beforeEach, describe, expect, it, vi } from 'vitest';

// odd/tasks/sorteo-route.md S3: a tracking link that lands on /sorteo records the touch like on the
// home page and redirects to the clean /sorteo; a purchase from there carries it (sorteo-page.test.ts).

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

describe('tracking links on /sorteo (S3)', () => {
	it('records the touch of an active link and redirects to /sorteo without the code', async () => {
		const until = new Date(Date.now() + 7 * 86_400_000);
		api.mockResolvedValue({ ok: true, status: 200, data: { code: 'vid23456', until: until.toISOString() } });
		const { event: request, set } = event('/sorteo?src=vid23456');
		const resolve = vi.fn();
		await expect(handle({ event: request, resolve })).rejects.toMatchObject({ status: 303, location: '/sorteo' });
		expect(api).toHaveBeenCalledWith(expect.anything(), '/public/tracking-links/vid23456');
		expect(resolve).not.toHaveBeenCalled();
		const [name, value] = set.mock.calls[0]!;
		expect(name).toBe('sortea_src');
		expect(JSON.parse(value).t.map((touch: unknown[]) => touch[0])).toEqual(['vid23456']);
	});
});
