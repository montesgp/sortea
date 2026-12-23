import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import CheckoutPage from './+page.svelte';

// odd/tasks/checkout-insights.md S2: the cart's checkout sends the purchase context with the order, like
// /enlaces and /sorteo: the page, the hidden fields its script fills and the browser's user agent.

vi.mock('#lib/server/cart.js', () => ({
	readCart: () => ({ lines: [{ variantId: '00000000-0000-4000-8000-000000000001', quantity: 1 }], campaign: null }),
	clearCart: () => undefined
}));
const api = vi.hoisted(() => vi.fn());
vi.mock('#lib/server/api.js', () => ({ api }));

const { actions } = await import('./+page.server');

const quote = {
	ok: true,
	currency: 'ARS',
	lines: [{ variantId: '00000000-0000-4000-8000-000000000001', name: 'Manual Taller Demo', kind: 'digital', quantity: 1, unitPriceMinor: 1_200_000, lineTotalMinor: 1_200_000 }],
	subtotalMinor: 1_200_000,
	deliveryFeeMinor: 0,
	totalMinor: 1_200_000,
	requiresDelivery: false,
	chances: null
};
const site = { organization: { name: 'Taller Demo' }, delivery: { pickupEnabled: false, shippingEnabled: false, shippingFeeMinor: 0 } };
const cookies = { get: () => undefined, getAll: () => [], set: () => undefined, delete: () => undefined, serialize: () => '' };
const filled = {
	firstName: 'Juana',
	lastName: 'Pérez',
	documentType: 'DNI',
	documentNumber: '30123456',
	email: 'juana@example.com',
	phone: '+54 9 11 2345-6789',
	country: 'AR',
	province: 'Córdoba',
	city: 'Río Cuarto',
	terms: 'on',
	privacy: 'on'
};

function submit(fields: Record<string, string>, userAgent?: string) {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) body.set(key, value);
	const request = new Request('http://tallerdemo.localhost/checkout', { method: 'POST', body, headers: userAgent ? { 'user-agent': userAgent } : {} });
	return actions.default({ request, cookies, url: new URL('http://tallerdemo.localhost/checkout') } as never);
}

describe('the purchase context of the cart checkout (S2)', () => {
	it('sends the page, the referrer host, the seconds and the user agent with the order', async () => {
		api.mockReset();
		api.mockResolvedValueOnce({ ok: false, status: 400, code: 'invalid', message: 'No' });
		await submit({ ...filled, ctxReferrer: 'm.facebook.com', ctxSeconds: '120' }, 'Mozilla/5.0 (iPhone) FBAN/FBIOS');
		expect(api).toHaveBeenCalledTimes(1);
		expect(api.mock.calls[0]![1]).toBe('/checkout/orders');
		expect(api.mock.calls[0]![2].body.context).toEqual({ page: 'checkout', referrerHost: 'm.facebook.com', secondsOnPage: 120, userAgent: 'Mozilla/5.0 (iPhone) FBAN/FBIOS' });
	});

	it('without JavaScript sends only the page and the user agent', async () => {
		api.mockReset();
		api.mockResolvedValueOnce({ ok: false, status: 400, code: 'invalid', message: 'No' });
		await submit(filled);
		expect(api.mock.calls[0]![2].body.context).toEqual({ page: 'checkout', referrerHost: null, secondsOnPage: null, userAgent: null });
	});

	it('puts the hidden fields inside the checkout form', () => {
		const html = render(CheckoutPage, { props: { data: { quote, countries: ['AR'], subdivisions: [], attempt: null, closed: null, site }, form: null } as never }).body;
		const form = /<form [^>]*method="POST"[^>]*>([\s\S]*?)<\/form>/.exec(html)?.[1] ?? '';
		expect(form).toMatch(/<input type="hidden" name="ctxReferrer"/);
		expect(form).toMatch(/<input type="hidden" name="ctxSeconds"/);
	});
});
