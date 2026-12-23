import type { Cookies } from '@sveltejs/kit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// odd/tasks/hotfix-2026-12-20.md S3 (L3): the return page offers the purchase ticket as a download. The
// web asks the API with the receipt this browser holds, through the same api() as every other call, and
// answers the PNG as an attachment that is never cached; a refusal keeps its status and says nothing more.

vi.mock('$app/env', () => ({ dev: true }));
vi.mock('#lib/server/config.js', () => ({ serverEnv: (name: string) => (name === 'API_INTERNAL_URL' ? 'http://api.internal' : 'internal-token-for-tests') }));

const { GET } = await import('./+server');
const { load } = await import('../+page.server');

const receipt = { reference: 'MG-NBAK33CK', accessCode: 'Y6GZQ6SUXF' };
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function event(saved: unknown, query = `?ref=${receipt.reference}`) {
	const cookies = { get: () => (saved ? JSON.stringify(saved) : undefined) } as unknown as Cookies;
	return { cookies, url: new URL(`https://demo.test/checkout/resultado/ticket${query}`), getClientAddress: () => '203.0.113.9', fetch } as never;
}

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
	fetchMock.mockReset();
	vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const apiError = (status: number, code: string) => new Response(JSON.stringify({ error: { code, message: 'Nombre y datos del comprador' } }), { status, headers: { 'content-type': 'application/json' } });

describe('ticket download (hotfix 2026-12-20 S3)', () => {
	it('without a receipt for that purchase in this browser, 404 and the API is never asked', async () => {
		for (const response of [await GET(event(null)), await GET(event([{ reference: 'MG-OTHER000', accessCode: 'X' }]))]) {
			expect(response.status).toBe(404);
			expect(await response.text()).toBe('');
		}
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("answers the API's PNG as an attachment named after the reference, never cached", async () => {
		fetchMock.mockResolvedValue(new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }));
		const response = await GET(event([receipt]));
		expect(response.status).toBe(200);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
		expect(response.headers.get('content-type')).toBe('image/png');
		expect(response.headers.get('content-disposition')).toBe('attachment; filename="chances-MG-NBAK33CK.png"');
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toBe('http://api.internal/checkout/orders/ticket');
		expect(init).toMatchObject({ method: 'POST', body: JSON.stringify(receipt) });
	});

	it('keeps the status of a refusal (409, 404, 503) without passing its body on', async () => {
		for (const [status, code] of [
			[409, 'ticket_unavailable'],
			[404, 'order_not_found'],
			[503, 'ticket_failed']
		] as const) {
			fetchMock.mockResolvedValue(apiError(status, code));
			const response = await GET(event([receipt]));
			expect(response.status).toBe(status);
			expect(await response.text()).toBe('');
			expect(response.headers.get('content-type')).not.toBe('image/png');
			expect(response.headers.get('cache-control')).toBe('private, no-store');
		}
	});

	it('passes a 429 on and turns any other refusal into 503, without a body', async () => {
		for (const [status, expected] of [
			[429, 429],
			[400, 503],
			[500, 503]
		] as const) {
			fetchMock.mockResolvedValue(apiError(status, 'x'));
			const response = await GET(event([receipt]));
			expect(response.status).toBe(expected);
			expect(await response.text()).toBe('');
		}
	});

	it('an API it cannot reach is a 503', async () => {
		fetchMock.mockRejectedValue(new Error('down'));
		expect((await GET(event([receipt]))).status).toBe(503);
	});
});

// The binary option is opt-in: the JSON calls of the same api(), such as the result page's status, read as before.
describe('api() JSON callers', () => {
	it('the result page still reads the status as JSON, and an unknown order as not found', async () => {
		fetchMock.mockResolvedValue(new Response(JSON.stringify({ reference: 'MG-NBAK33CK', status: 'paid' }), { status: 200 }));
		expect(await load(event([receipt], '?ref=MG-NBAK33CK&consulta=1'))).toEqual({ order: { reference: 'MG-NBAK33CK', status: 'paid' }, accessCode: 'Y6GZQ6SUXF', reference: 'MG-NBAK33CK', unavailable: false });
		fetchMock.mockResolvedValue(apiError(404, 'order_not_found'));
		expect(await load(event([receipt], '?ref=MG-NBAK33CK&consulta=1'))).toEqual({ order: null, accessCode: null, reference: null, unavailable: false });
	});
});
