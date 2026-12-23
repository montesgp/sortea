import type { Cookies } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Owner feedback 2026-11-11b, S7: "No encontramos tu compra en este navegador" right after a purchase.
// The page polls the status while it waits; a refused or failed status request is not "no order".

const api = vi.fn();
vi.mock('#lib/server/api.js', () => ({ api: (...args: unknown[]) => api(...args) }));
vi.mock('$app/env', () => ({ dev: true }));

const { load } = await import('./+page.server');

function event(receipt: unknown, ref?: string) {
	const cookies = { get: () => (receipt ? JSON.stringify(receipt) : undefined) } as unknown as Cookies;
	return { cookies, url: new URL(`https://demo.test/checkout/resultado${ref ? `?ref=${ref}` : ''}`) } as never;
}

const receipt = { reference: 'MG-NBAK33CK', accessCode: 'Y6GZQ6SUXF' };
const unknown = { order: null, accessCode: null, reference: null, unavailable: false };

beforeEach(() => api.mockReset());

describe('result page load', () => {
	it('shows the order the browser holds', async () => {
		api.mockResolvedValue({ ok: true, status: 200, data: { reference: 'MG-NBAK33CK', status: 'expired' } });
		expect(await load(event(receipt, 'MG-NBAK33CK'))).toEqual({ order: { reference: 'MG-NBAK33CK', status: 'expired' }, accessCode: 'Y6GZQ6SUXF', reference: 'MG-NBAK33CK', unavailable: false });
	});

	it('a status the API cannot give now (rate limit, outage) keeps the order known to this browser', async () => {
		for (const status of [429, 503]) {
			api.mockResolvedValue({ ok: false, status, code: 'x', message: 'x' });
			expect(await load(event(receipt, 'MG-NBAK33CK'))).toEqual({ order: null, accessCode: 'Y6GZQ6SUXF', reference: 'MG-NBAK33CK', unavailable: true });
		}
	});

	it("without a receipt, or with another order's, the browser has no order", async () => {
		expect(await load(event(null, 'MG-NBAK33CK'))).toEqual(unknown);
		expect(await load(event(receipt, 'MG-OTHER000'))).toEqual(unknown);
		expect(api).not.toHaveBeenCalled();
	});

	// odd/tasks/direct-raffle-checkout.md S14 (L9): two purchases in two tabs, then the first one is paid.
	it('shows the purchase of the return address among the ones this browser holds, else the newest', async () => {
		const newer = { reference: 'MG-SECOND00', accessCode: 'SECONDCODE' };
		api.mockResolvedValue({ ok: true, status: 200, data: { reference: 'MG-NBAK33CK', status: 'paid' } });
		expect(await load(event([newer, receipt], 'MG-NBAK33CK'))).toMatchObject({ accessCode: 'Y6GZQ6SUXF', reference: 'MG-NBAK33CK' });
		expect(api).toHaveBeenLastCalledWith(expect.anything(), '/checkout/orders/status', { method: 'POST', body: receipt });
		api.mockResolvedValue({ ok: true, status: 200, data: { reference: 'MG-SECOND00', status: 'paid' } });
		expect(await load(event([newer, receipt]))).toMatchObject({ accessCode: 'SECONDCODE', reference: 'MG-SECOND00' });
		expect(api).toHaveBeenLastCalledWith(expect.anything(), '/checkout/orders/status', { method: 'POST', body: newer });
		api.mockClear();
		expect(await load(event([newer, receipt], 'MG-OTHER000'))).toEqual(unknown);
		expect(api).not.toHaveBeenCalled();
	});

	it('an order the API does not know is not found', async () => {
		api.mockResolvedValue({ ok: false, status: 404, code: 'order_not_found', message: 'x' });
		expect(await load(event(receipt))).toEqual(unknown);
	});
});

// odd/tasks/checkout-insights.md S2: back from Mercado Pago (the return address carries `?ref=`), the page tells
// the API, with the receipt this browser holds and the status Mercado Pago put in the address. It never fails the page.
describe('the return from Mercado Pago', () => {
	const back = (query: string) => ({ cookies: { get: () => JSON.stringify(receipt) } as unknown as Cookies, url: new URL(`https://demo.test/checkout/resultado?${query}`) }) as never;
	const returns = () => api.mock.calls.filter(([, path]) => path === '/checkout/orders/return');

	it('records it with the receipt and the status, then reads the status as before', async () => {
		api.mockResolvedValue({ ok: true, status: 200, data: { reference: 'MG-NBAK33CK', status: 'pending_payment' } });
		expect(await load(back('ref=MG-NBAK33CK&status=approved&collection_status=approved'))).toMatchObject({ reference: 'MG-NBAK33CK', unavailable: false });
		expect(returns()).toEqual([[expect.anything(), '/checkout/orders/return', { method: 'POST', body: { ...receipt, status: 'approved' } }]]);
		expect(api).toHaveBeenLastCalledWith(expect.anything(), '/checkout/orders/status', { method: 'POST', body: receipt });
		api.mockClear();
		await load(back('ref=MG-NBAK33CK&collection_status=rejected'));
		expect(returns()).toEqual([[expect.anything(), '/checkout/orders/return', { method: 'POST', body: { ...receipt, status: 'rejected' } }]]);
		api.mockClear();
		await load(back('ref=MG-NBAK33CK'));
		expect(returns()).toEqual([[expect.anything(), '/checkout/orders/return', { method: 'POST', body: { ...receipt, status: null } }]]);
	});

	it('a refused or failed record does not change the page', async () => {
		api.mockImplementation(async (_event: unknown, path: string) =>
			path === '/checkout/orders/return' ? Promise.reject(new Error('down')) : { ok: true, status: 200, data: { reference: 'MG-NBAK33CK', status: 'paid' } }
		);
		expect(await load(back('ref=MG-NBAK33CK&status=approved'))).toEqual({ order: { reference: 'MG-NBAK33CK', status: 'paid' }, accessCode: 'Y6GZQ6SUXF', reference: 'MG-NBAK33CK', unavailable: false });
	});

	it('opening the page without the return address, or from the site’s own link, records nothing', async () => {
		api.mockResolvedValue({ ok: true, status: 200, data: { reference: 'MG-NBAK33CK', status: 'paid' } });
		await load(back(''));
		await load(back('ref=MG-NBAK33CK&consulta=1'));
		expect(returns()).toEqual([]);
	});

	// Found in staging (L5): the page refreshes its status while the payment waits; those refreshes are not returns.
	it('records nothing on the page’s own status refreshes, only on the navigation back', async () => {
		api.mockResolvedValue({ ok: true, status: 200, data: { reference: 'MG-NBAK33CK', status: 'pending_payment' } });
		const refresh = { ...(back('ref=MG-NBAK33CK&status=approved') as object), isDataRequest: true } as never;
		await load(refresh);
		await load(refresh);
		expect(returns()).toEqual([]);
		expect(api).toHaveBeenLastCalledWith(expect.anything(), '/checkout/orders/status', { method: 'POST', body: receipt });
	});

	it('reads the literal «null» Mercado Pago puts in the address as no status', async () => {
		api.mockResolvedValue({ ok: true, status: 200, data: { reference: 'MG-NBAK33CK', status: 'pending_payment' } });
		await load(back('ref=MG-NBAK33CK&status=null&collection_status=null'));
		expect(returns()).toEqual([[expect.anything(), '/checkout/orders/return', { method: 'POST', body: { ...receipt, status: null } }]]);
		api.mockClear();
		await load(back('ref=MG-NBAK33CK&status=null&collection_status=rejected'));
		expect(returns()).toEqual([[expect.anything(), '/checkout/orders/return', { method: 'POST', body: { ...receipt, status: 'rejected' } }]]);
	});
});
