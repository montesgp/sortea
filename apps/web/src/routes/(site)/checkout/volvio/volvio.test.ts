import type { Cookies } from '@sveltejs/kit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// odd/tasks/picker-return-help.md S1, S2: back on /sorteo or /enlaces without having paid, the page tells the web,
// which relays the newest receipt this browser holds to the API with the internal token, like every other call.
// It always answers 204 with no body, whatever the API says; the page learns only the reference, never the code.

vi.mock('$app/env', () => ({ dev: true }));
vi.mock('#lib/server/config.js', () => ({ serverEnv: (name: string) => (name === 'API_INTERNAL_URL' ? 'http://api.internal' : 'internal-token-for-tests') }));

const { GET, POST } = await import('./+server');

const newest = { reference: 'MG-NEWEST00', accessCode: 'NEWESTCODE' };
const older = { reference: 'MG-OLDER000', accessCode: 'OLDERCODE0' };

function event(saved: unknown) {
	const cookies = { get: () => (saved ? JSON.stringify(saved) : undefined) } as unknown as Cookies;
	return { cookies, url: new URL('https://demo.test/checkout/volvio'), getClientAddress: () => '203.0.113.9', fetch } as never;
}

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
	fetchMock.mockReset();
	vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('the return relay (S2)', () => {
	it('relays the newest receipt this browser holds to the API and answers 204 without a body', async () => {
		fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
		const response = await POST(event([newest, older]));
		expect(response.status).toBe(204);
		expect(await response.text()).toBe('');
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toBe('http://api.internal/checkout/orders/picker-return');
		expect(init).toMatchObject({ method: 'POST', body: JSON.stringify(newest) });
		expect((init!.headers as Record<string, string>)['x-internal-token']).toBe('internal-token-for-tests');
	});

	it('without a receipt answers 204 and never asks the API', async () => {
		for (const saved of [null, 'not json', [{ reference: '' }]]) {
			const response = await POST(event(saved));
			expect(response.status).toBe(204);
			expect(await response.text()).toBe('');
		}
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('answers 204 whatever the API says, and when it cannot be reached', async () => {
		for (const status of [404, 429, 503]) {
			fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'order_not_found', message: 'No encontramos una compra con esos datos' } }), { status }));
			const response = await POST(event([newest]));
			expect(response.status).toBe(204);
			expect(await response.text()).toBe('');
		}
		fetchMock.mockRejectedValueOnce(new Error('down'));
		expect((await POST(event([newest]))).status).toBe(204);
	});
});

describe('the reference for the WhatsApp message (S1)', () => {
	it('gives the newest purchase reference only, never its access code, and asks no one', async () => {
		const response = await GET(event([newest, older]));
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		const body = await response.text();
		expect(JSON.parse(body)).toEqual({ reference: 'MG-NEWEST00' });
		expect(body).not.toContain('NEWESTCODE');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('gives none without a receipt', async () => {
		expect(await (await GET(event(null))).json()).toEqual({ reference: null });
	});
});
