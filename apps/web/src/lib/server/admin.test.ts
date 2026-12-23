import { beforeEach, describe, expect, it, vi } from 'vitest';

// A list without defaults (the audit log) keeps forwarding only what the address names
// (owner-feedback-2026-11-17 S1 added defaults for the orders list).
const api = vi.fn();
vi.mock('./admin-session', () => ({ adminToken: async () => 'token' }));
vi.mock('./api', () => ({ api: (...args: unknown[]) => api(...args) }));

const { adminListLoad } = await import('./admin');

beforeEach(() => api.mockReset());

describe('adminListLoad without defaults', () => {
	it('sends no filter for an empty or missing value, and "todos" as a plain value', async () => {
		api.mockResolvedValue({ ok: true, status: 200, data: { events: [] } });
		const event = { url: new URL('https://demo.localhost/admin/auditoria?action=&target=todos&page=2'), cookies: {} } as never;
		const loaded = await adminListLoad(event, '/admin/audit', ['action', 'actor', 'target', 'page']);
		expect(api.mock.calls[0]![1]).toBe('/admin/audit?target=todos&page=2');
		expect(loaded).toEqual({ result: { events: [] }, error: null, filters: { action: '', actor: '', target: 'todos', page: '2' } });
	});

	// odd/tasks/checkout-insights.md S6: the conversion page names its campaign in the path, as the API calls it.
	it('adds the filters to a path that already carries a query', async () => {
		api.mockResolvedValue({ ok: true, status: 200, data: {} });
		const event = { url: new URL('https://demo.localhost/admin/plataforma/o/conversion?campaign=c&from=01/11/2026'), cookies: {} } as never;
		await adminListLoad(event, '/platform/organizations/o/conversion?campaignId=c', ['from', 'to'], { from: 'Desde', to: 'Hasta' });
		expect(api.mock.calls[0]![1]).toBe('/platform/organizations/o/conversion?campaignId=c&from=2026-11-01');
	});
});
