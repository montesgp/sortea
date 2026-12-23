import { beforeEach, describe, expect, it, vi } from 'vitest';

// odd/tasks/direct-raffle-checkout.md S3: the products the raffle link can charge directly are the
// organization's active digital ones, one option per active variant, with its price. The API checks
// the choice (it must give chances); this only lists the candidates.
const adminApi = vi.fn();
const adminLoad = vi.fn();
vi.mock('#lib/server/admin.js', () => ({ adminApi: (...args: unknown[]) => adminApi(...args), adminLoad: (...args: unknown[]) => adminLoad(...args) }));
vi.mock('#lib/server/admin-session.js', () => ({ adminToken: async () => 'token' }));
vi.mock('#lib/server/site.js', () => ({ invalidateSite: () => undefined }));

const { load, actions } = await import('./+page.server');

const products = [
	{ id: 'p1', name: 'Calcomanía digital', kind: 'digital', status: 'active', activeVariants: 1 },
	{ id: 'p2', name: 'Remera', kind: 'physical', status: 'active', activeVariants: 2 },
	{ id: 'p3', name: 'Manual', kind: 'digital', status: 'active', activeVariants: 2 },
	{ id: 'p4', name: 'Borrador', kind: 'digital', status: 'draft', activeVariants: 1 },
	{ id: 'p5', name: 'Agotado', kind: 'digital', status: 'active', activeVariants: 0 }
];
const details: Record<string, unknown> = {
	p1: { id: 'p1', name: 'Calcomanía digital', variants: [{ id: 'v1', name: 'Única', priceMinor: 550_000, currency: 'ARS', active: true }] },
	p3: {
		id: 'p3',
		name: 'Manual',
		variants: [
			{ id: 'v3', name: 'PDF', priceMinor: 1_200_000, currency: 'ARS', active: true },
			{ id: 'v4', name: 'Viejo', priceMinor: 900_000, currency: 'ARS', active: false },
			{ id: 'v5', name: 'PDF y video', priceMinor: 2_000_000, currency: 'ARS', active: true }
		]
	}
};

function event(tab: string) {
	return { url: new URL(`https://demo.localhost/admin/sitio?tab=${tab}`), cookies: {} } as never;
}

beforeEach(() => {
	adminApi.mockReset();
	adminLoad.mockReset();
	adminLoad.mockImplementation(async (_event, path: string) => (path === '/admin/faqs' ? { faqs: [] } : { blocks: [], media: [], legal: {} }));
	adminApi.mockImplementation(async (_event, path: string) => {
		if (path === '/admin/products') return { ok: true, status: 200, data: { products } };
		const id = path.split('/').at(-1)!;
		return details[id] ? { ok: true, status: 200, data: details[id] } : { ok: false, status: 404, code: 'not_found', message: 'x' };
	});
});

describe('direct payment products (S3)', () => {
	it('lists each active variant of the active digital products with its price on the link page tab', async () => {
		const data = (await load(event('enlaces'))) as { directProducts: unknown };
		expect(data.directProducts).toEqual([
			{ variantId: 'v1', label: 'Calcomanía digital · $ 5.500' },
			{ variantId: 'v3', label: 'Manual, PDF · $ 12.000' },
			{ variantId: 'v5', label: 'Manual, PDF y video · $ 20.000' }
		]);
		expect(adminApi.mock.calls.map((call) => call[1])).toEqual(['/admin/products', '/admin/products/p1', '/admin/products/p3']);
	});

	it('does not ask for them on the other tabs', async () => {
		const data = (await load(event('marca'))) as { directProducts: unknown };
		expect(data.directProducts).toBeNull();
		expect(adminApi.mock.calls.map((call) => call[1])).toEqual(['/admin/products']);
	});

	it('is null when a product could not be read, so the stored choice is kept', async () => {
		adminApi.mockImplementation(async (_event, path: string) =>
			path === '/admin/products' ? { ok: true, status: 200, data: { products } } : { ok: false, status: 503, code: 'api_unreachable', message: 'x' }
		);
		expect(((await load(event('enlaces'))) as { directProducts: unknown }).directProducts).toBeNull();
	});
});

describe('saving the link page (S3)', () => {
	it("returns the API's issue with its path, so the editor shows it under its field", async () => {
		const issue = { path: 'raffleCheckout.variantId', message: 'Elegí un producto activo' };
		adminApi.mockResolvedValue({ ok: false, status: 400, code: 'invalid_content', message: 'Revisá los datos marcados', details: { issues: [issue] } });
		const body = new URLSearchParams({ key: 'links', intent: 'draft', featured: 'raffle', raffleCheckoutMode: 'direct', raffleVariantId: 'v1' });
		const request = new Request('https://demo.localhost/admin/sitio?tab=enlaces&/save', { method: 'POST', body });
		const result = (await actions.save!({ ...(event('enlaces') as object), request } as never)) as { status: number; data: Record<string, unknown> };
		expect(result.status).toBe(400);
		expect(result.data).toMatchObject({
			target: 'links',
			ok: false,
			message: 'Destino del link del sorteo: Elegí un producto activo',
			issue,
			content: { raffleCheckout: { mode: 'direct', variantId: 'v1' } }
		});
	});
});

