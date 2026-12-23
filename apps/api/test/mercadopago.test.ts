import { mapMercadoPagoStatus } from '@sortea/domain';
import { describe, expect, it } from 'vitest';
import { createMercadoPagoProvider, paymentPayer } from '../src/payments/mercadopago';
import { ProviderError, type ProviderCheckoutRequest } from '../src/payments/provider';

// Payloads are shaped like the examples of the official reference
// (developers/es/reference/online-payments/checkout-pro: create, get and search order).

const credentials = { accessToken: 'APP_USR-test', webhookSecret: 'secret' };
const now = new Date('2026-11-04T12:00:00Z');

interface Seen {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: unknown;
}

function fakeFetch(body: unknown, seen: Seen[] = [], status = 200): typeof fetch {
	return (async (input: string | URL | Request, init: RequestInit = {}) => {
		seen.push({
			url: String(input),
			method: init.method ?? 'GET',
			headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value])),
			body: init.body ? JSON.parse(String(init.body)) : null
		});
		return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
	}) as typeof fetch;
}

const checkout: ProviderCheckoutRequest = {
	orderReference: 'TD-7K2Q9XHD',
	idempotencyKey: '5b1f8a3e-3a51-4c43-9d6c-0b0e6f1d2a11',
	items: [
		{ id: 'variant-1', title: 'Manual', quantity: 2, unitPriceMinor: 1_200_000, currency: 'ARS' },
		{ id: 'delivery', title: 'Envío', quantity: 1, unitPriceMinor: 350_005, currency: 'ARS' }
	],
	payer: { email: 'juana@example.com', firstName: 'Juana', lastName: 'Pérez', documentType: 'DNI', documentNumber: '30123456' },
	sandbox: false,
	returnUrls: { success: 'https://moto.test/checkout/resultado?ref=TD-7K2Q9XHD', failure: 'https://moto.test/f', pending: 'https://moto.test/p' },
	expiresAt: new Date(now.getTime() + 60 * 60_000),
	statementDescriptor: 'Taller Demo tienda oficial de motos'
};

const created = {
	id: 'ORD01JQ4S4KY8HWQ6NA5PXB65B3D3',
	type: 'online',
	processing_mode: 'manual',
	status: 'created',
	status_detail: 'created',
	external_reference: 'TD-7K2Q9XHD',
	total_amount: '27500.05',
	checkout_url: 'https://www.mercadopago.com.ar/checkout/v1/redirect?order_id=ORD01JQ4S4KY8HWQ6NA5PXB65B3D3&pref_id=1-abc',
	user_id: '12345',
	currency: 'ARS',
	created_date: '2026-11-04T12:00:00.045317772Z',
	last_updated_date: '2026-11-04T12:00:00.045317772Z'
};

const processed = {
	...created,
	status: 'processed',
	status_detail: 'accredited',
	total_paid_amount: '27500.05',
	last_updated_date: '2026-11-04T12:10:00.000Z',
	transactions: {
		payments: [
			{ id: 'PAY01J67CQQH5904WDBVZEM4JMEP3', amount: '27500.05', paid_amount: '27500.05', status: 'processed', status_detail: 'accredited', reference: { id: '183961436800' } }
		]
	}
};

describe('Mercado Pago Orders adapter: checkout', () => {
	it('creates a Checkout Pro order with decimal strings, a duration, return URLs and an idempotency key', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(fakeFetch(created, seen), () => now);
		const result = await provider.createCheckout(credentials, checkout);

		expect(result).toEqual({ id: created.id, redirectUrl: created.checkout_url });
		expect(seen).toHaveLength(1);
		const [request] = seen;
		expect(request!.method).toBe('POST');
		expect(request!.url).toBe('https://api.mercadopago.com/v1/orders');
		expect(request!.headers['x-idempotency-key']).toBe(checkout.idempotencyKey);
		expect(request!.headers.authorization).toBe('Bearer APP_USR-test');
		expect(request!.body).toEqual({
			type: 'online',
			processing_mode: 'manual',
			total_amount: '27500.05',
			external_reference: 'TD-7K2Q9XHD',
			expiration_time: 'PT1H',
			payer: { email: 'juana@example.com', first_name: 'Juana', last_name: 'Pérez', identification: { type: 'DNI', number: '30123456' } },
			items: [
				{ external_code: 'variant-1', title: 'Manual', quantity: 2, unit_price: '12000.00' },
				{ external_code: 'delivery', title: 'Envío', quantity: 1, unit_price: '3500.05' }
			],
			config: {
				statement_descriptor: 'Taller Demo tienda ofi',
				online: {
					success_url: checkout.returnUrls.success,
					failure_url: checkout.returnUrls.failure,
					pending_url: checkout.returnUrls.pending,
					auto_return: 'approved'
				}
			}
		});
	});

	it('fits a variant UUID into the 30 characters Mercado Pago allows for an item code', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(fakeFetch(created, seen), () => now);
		const variantId = '6d7dd2a3-a2df-4317-b721-6987bb033aec';
		await provider.createCheckout(credentials, { ...checkout, items: [{ ...checkout.items[0]!, id: variantId }, checkout.items[1]!] });
		const items = (seen[0]!.body as { items: { external_code: string }[] }).items;
		expect(items.map((item) => item.external_code)).toEqual(['6d7dd2a3a2df4317b7216987bb033a', 'delivery']);
		expect(items.every((item) => item.external_code.length <= 30)).toBe(true);
	});

	it('sends the picture, description and category of an item that has them, and none for the delivery fee (checkout-insights L11)', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(fakeFetch(created, seen), () => now);
		await provider.createCheckout(credentials, {
			...checkout,
			items: [
				{ ...checkout.items[0]!, pictureUrl: 'https://moto.test/tenants/org/manual.webp', description: 'Manual de taller en PDF', categoryId: 'virtual_goods' },
				{ id: 'variant-2', title: 'Calcomanía', quantity: 1, unitPriceMinor: 350_000, currency: 'ARS', pictureUrl: 'https://media.test/org/sticker.png', categoryId: 'others' },
				checkout.items[1]!
			]
		});
		expect((seen[0]!.body as { items: unknown[] }).items).toEqual([
			{
				external_code: 'variant-1',
				title: 'Manual',
				description: 'Manual de taller en PDF',
				picture_url: 'https://moto.test/tenants/org/manual.webp',
				category_id: 'virtual_goods',
				quantity: 2,
				unit_price: '12000.00'
			},
			{ external_code: 'variant-2', title: 'Calcomanía', picture_url: 'https://media.test/org/sticker.png', category_id: 'others', quantity: 1, unit_price: '3500.00' },
			{ external_code: 'delivery', title: 'Envío', quantity: 1, unit_price: '3500.05' }
		]);
		expect((seen[0]!.body as { total_amount: string }).total_amount).toBe('31000.05');
	});

	it('drops a picture that is not a public https address and keeps the rest of the item', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(fakeFetch(created, seen), () => now);
		const refused = [
			'http://moto.test/manual.webp',
			'https://localhost/manual.webp',
			'https://tienda.localhost/manual.webp',
			'https://127.0.0.1/manual.webp',
			'https://10.1.2.3/manual.webp',
			'https://192.168.0.10/manual.webp',
			'https://172.20.0.1/manual.webp',
			'https://169.254.169.254/latest',
			'https://[::1]/manual.webp',
			'https://intranet/manual.webp',
			'/tenants/org/manual.webp',
			'media:org/manual.webp',
			'not a url'
		];
		for (const pictureUrl of refused) {
			await provider.createCheckout(credentials, { ...checkout, items: [{ ...checkout.items[0]!, pictureUrl, categoryId: 'virtual_goods' }] });
		}
		expect(seen.map((request) => (request.body as { items: unknown[] }).items)).toEqual(
			refused.map(() => [{ external_code: 'variant-1', title: 'Manual', category_id: 'virtual_goods', quantity: 2, unit_price: '12000.00' }])
		);
	});

	it('sends the description on one line, trimmed and at most 256 characters, and none when it is blank', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(fakeFetch(created, seen), () => now);
		const long = `${'Manual de taller '.repeat(30)}fin`;
		for (const description of ['  Manual\n\nde   taller  ', long, '   ', '']) {
			await provider.createCheckout(credentials, { ...checkout, items: [{ ...checkout.items[0]!, description }] });
		}
		const sent = seen.map((request) => (request.body as { items: { description?: string }[] }).items[0]!);
		expect(sent[0]!.description).toBe('Manual de taller');
		expect(sent[1]!.description).toBe(`${long.slice(0, 255).trimEnd()}…`);
		expect(sent[1]!.description!.length).toBeLessThanOrEqual(256);
		expect(sent[2]).not.toHaveProperty('description');
		expect(sent[3]).not.toHaveProperty('description');
	});

	it('in sandbox mode sends no payer, so a test buyer can pay a test seller (spike L4)', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(fakeFetch(created, seen), () => now);
		await provider.createCheckout(credentials, { ...checkout, sandbox: true });
		const body = seen[0]!.body as Record<string, unknown>;
		expect(body).not.toHaveProperty('payer');
		expect(JSON.stringify(body)).not.toContain('juana@example.com');
		expect(JSON.stringify(body)).not.toContain('30123456');
	});

	it('sends no payer for an order without one, in production too: Mercado Pago tells who paid (direct-raffle-checkout L3)', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(fakeFetch(created, seen), () => now);
		const { payer: _payer, ...direct } = checkout;
		await provider.createCheckout(credentials, direct);
		const body = seen[0]!.body as Record<string, unknown>;
		expect(body).not.toHaveProperty('payer');
		expect(body).toMatchObject({ external_reference: 'TD-7K2Q9XHD', config: { online: { success_url: checkout.returnUrls.success, auto_return: 'approved' } } });
	});

	it('expresses the time left until the order expires as an ISO 8601 duration, never longer', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(fakeFetch(created, seen), () => now);
		const at = (ms: number) => new Date(now.getTime() + ms);
		for (const expiresAt of [at(59 * 60_000 + 30_500), at(2 * 3_600_000 + 5_000), at(45_000)]) {
			await provider.createCheckout(credentials, { ...checkout, expiresAt });
		}
		expect(seen.map((request) => (request.body as { expiration_time: string }).expiration_time)).toEqual(['PT59M30S', 'PT2H5S', 'PT1M']);
	});

	it('keeps only the HTTP status of a refused creation', async () => {
		const provider = createMercadoPagoProvider(fakeFetch({ message: 'payer juana@example.com invalid' }, [], 400), () => now);
		const error = await provider.createCheckout(credentials, checkout).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ProviderError);
		expect((error as ProviderError).status).toBe(400);
		expect((error as Error).message).not.toContain('juana');
	});
});

describe('Mercado Pago Orders adapter: order reads', () => {
	it('maps a processed order to an approved payment in minor units, with the seller as merchant', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(fakeFetch(processed, seen));
		const result = await provider.getOrder(credentials, processed.id);
		expect(seen[0]!.url).toBe(`https://api.mercadopago.com/v1/orders/${processed.id}`);
		expect(result).toEqual({
			id: processed.id,
			status: 'processed',
			statusDetail: 'accredited',
			externalReference: 'TD-7K2Q9XHD',
			amountMinor: 2_750_005,
			currency: 'ARS',
			collectorId: '12345',
			approvedAt: new Date('2026-11-04T12:10:00.000Z'),
			refundedMinor: 0,
			// This fake answers the order to every path, so the payment read finds no fees.
			feeMinor: null,
			netMinor: null,
			releaseDate: null,
			releaseStatus: null,
			updatedAt: new Date('2026-11-04T12:10:00.000Z'),
			attempts: 1,
			// The numeric payment id of the processed transaction (odd/tasks/order-buyer-data.md S2).
			operationId: '183961436800',
			// The payment read answered, without a payer: known, with nothing in it.
			payer: { id: null, email: null, firstName: null, lastName: null, nameSource: null, phone: null, identification: null }
		});
	});

	it('maps every order status of the docs, refunds and chargebacks included', async () => {
		const refund = { id: 'REF01KRH48XPG7HJSJ565BDTVPH2F', transaction_id: 'PAY01J67CQQH5904WDBVZEM4JMEP3', amount: '1000.00', status: 'processed' };
		const cases = [
			{ order: created, status: 'pending', approved: false, refundedMinor: 0, attempts: 0 },
			{ order: { ...processed, status: 'processing', status_detail: 'in_process' }, status: 'in_process', approved: false, refundedMinor: 0, attempts: 1 },
			{ order: { ...processed, status: 'action_required', status_detail: 'waiting_capture' }, status: 'pending', approved: false, refundedMinor: 0, attempts: 1 },
			{ order: { ...processed, status: 'failed', status_detail: 'rejected_by_issuer' }, status: 'rejected', approved: false, refundedMinor: 0, attempts: 1 },
			{ order: { ...created, status: 'canceled', status_detail: 'canceled' }, status: 'cancelled', approved: false, refundedMinor: 0, attempts: 0 },
			{ order: { ...created, status: 'expired', status_detail: 'expired' }, status: 'cancelled', approved: false, refundedMinor: 0, attempts: 0 },
			{
				order: { ...processed, status_detail: 'partially_refunded', transactions: { ...processed.transactions, refunds: [refund, { ...refund, id: 'REF2', amount: '5.00', status: 'failed' }] } },
				status: 'approved',
				approved: true,
				refundedMinor: 100_000,
				attempts: 1
			},
			{ order: { ...processed, status: 'refunded', status_detail: 'refunded', transactions: { ...processed.transactions, refunds: [{ ...refund, amount: '27500.05' }] } }, status: 'refunded', approved: false, refundedMinor: 2_750_005, attempts: 1 },
			// A full refund without its movement listed still returns the whole order.
			{ order: { ...processed, status: 'refunded', status_detail: 'refunded' }, status: 'refunded', approved: false, refundedMinor: 2_750_005, attempts: 1 },
			{
				order: {
					...processed,
					status: 'charged_back',
					status_detail: 'settled',
					transactions: { ...processed.transactions, chargebacks: [{ id: 'CBK12JRTXT3GC8CJGW394QZZ349M7', transaction_id: 'PAY01J67CQQH5904WDBVZEM4JMEP3', case_id: '123456789', status: 'settled' }] }
				},
				status: 'charged_back',
				approved: false,
				refundedMinor: 0,
				attempts: 1
			}
		];
		for (const { order, status, approved, refundedMinor, attempts } of cases) {
			const result = await createMercadoPagoProvider(fakeFetch(order)).getOrder(credentials, order.id);
			expect([order.status, mapMercadoPagoStatus(result.status), result.approvedAt !== null, result.refundedMinor, result.attempts]).toEqual([
				order.status,
				status,
				approved,
				refundedMinor,
				attempts
			]);
			expect(result.amountMinor).toBe(2_750_005);
		}
	});

	it('answers 404 without calling Mercado Pago for an id that is not an order id', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(fakeFetch(processed, seen));
		for (const id of ['1234567890', 'ORD/../users/me', '']) {
			const error = await provider.getOrder(credentials, id).catch((caught: unknown) => caught);
			expect((error as ProviderError).status).toBe(404);
		}
		expect(seen).toEqual([]);
	});

	it('searches the account orders by creation date, 50 per page', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(fakeFetch({ data: [processed], paging: { total: '54', total_pages: '2', offset: '0', limit: '50' } }, seen));
		const page = await provider.searchOrders(credentials, {
			createdFrom: new Date('2026-10-20T00:00:00Z'),
			createdTo: new Date('2026-10-21T00:00:00Z'),
			offset: 50,
			limit: 50
		});
		expect(page.total).toBe(54);
		expect(page.results.map((order) => [order.id, order.status, order.amountMinor])).toEqual([[processed.id, 'processed', 2_750_005]]);
		const url = new URL(seen[0]!.url);
		expect(url.pathname).toBe('/v1/orders');
		expect(Object.fromEntries(url.searchParams)).toEqual({
			begin_date: '2026-10-20T00:00:00.000Z',
			end_date: '2026-10-21T00:00:00.000Z',
			offset: '50',
			limit: '50'
		});
	});

	it('without a paging total, keeps asking while a page comes back full', async () => {
		const order = (index: number) => ({ ...processed, id: `ORD01JQ${String(index).padStart(6, '0')}` });
		const pages = [Array.from({ length: 50 }, (_, index) => order(index)), Array.from({ length: 50 }, (_, index) => order(50 + index)), [order(100), order(101)]];
		const seen: string[] = [];
		const fetchPages = (async (input: string | URL | Request) => {
			const url = new URL(String(input));
			seen.push(url.searchParams.get('offset')!);
			const data = pages[Number(url.searchParams.get('offset')) / 50] ?? [];
			// No `paging.total`, as some responses come.
			return new Response(JSON.stringify({ data, paging: { offset: url.searchParams.get('offset'), limit: '50' } }), { status: 200 });
		}) as typeof fetch;
		const provider = createMercadoPagoProvider(fetchPages);
		const ids: string[] = [];
		// The reconciliation's paging: next offset until it reaches the total or a page is empty.
		for (let offset = 0; ; ) {
			const page = await provider.searchOrders(credentials, { createdFrom: new Date('2026-10-20T00:00:00Z'), createdTo: new Date('2026-10-21T00:00:00Z'), offset, limit: 50 });
			ids.push(...page.results.map((result) => result.id));
			offset += page.results.length;
			if (page.results.length === 0 || offset >= page.total) break;
		}
		expect(seen).toEqual(['0', '50', '100']);
		expect(ids).toHaveLength(102);
		expect(new Set(ids).size).toBe(102);
	});

	it('without a paging total, stops on a short or empty page and asks once more after an exact multiple', async () => {
		const order = (index: number) => ({ ...processed, id: `ORD01JQ${String(index).padStart(6, '0')}` });
		const full = (offset: number) => Array.from({ length: 50 }, (_, index) => order(offset + index));
		const offsets = async (pageAt: (offset: number) => unknown[]) => {
			const seen: number[] = [];
			const provider = createMercadoPagoProvider((async (input: string | URL | Request) => {
				const offset = Number(new URL(String(input)).searchParams.get('offset'));
				seen.push(offset);
				return new Response(JSON.stringify({ data: pageAt(offset), paging: { offset: String(offset), limit: '50' } }), { status: 200 });
			}) as typeof fetch);
			for (let offset = 0; ; ) {
				const page = await provider.searchOrders(credentials, { createdFrom: new Date('2026-10-20T00:00:00Z'), createdTo: new Date('2026-10-21T00:00:00Z'), offset, limit: 50 });
				offset += page.results.length;
				if (page.results.length === 0 || offset >= page.total) break;
			}
			return seen;
		};
		expect(await offsets((offset) => (offset === 0 ? full(0).slice(0, 7) : []))).toEqual([0]);
		expect(await offsets(() => [])).toEqual([0]);
		expect(await offsets((offset) => (offset < 100 ? full(offset) : []))).toEqual([0, 50, 100]);
	});

	it('verifies the account with /users/me, as before', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(fakeFetch({ id: 12345, nickname: 'TALLERDEMO' }, seen));
		expect(await provider.verifyAccount(credentials)).toEqual({ collectorId: '12345', nickname: 'TALLERDEMO', testUser: false });
		expect(seen[0]!.url).toBe('https://api.mercadopago.com/users/me');
	});

	it('reports a test user when /users/me tags the account test_user', async () => {
		const tagged = createMercadoPagoProvider(fakeFetch({ id: 12345, nickname: 'TESTUSER123', tags: ['user_product_seller', 'test_user', 'normal'] }));
		expect(await tagged.verifyAccount(credentials)).toEqual({ collectorId: '12345', nickname: 'TESTUSER123', testUser: true });
		const seller = createMercadoPagoProvider(fakeFetch({ id: 12345, tags: ['normal', 'user_product_seller'] }));
		expect((await seller.verifyAccount(credentials)).testUser).toBe(false);
	});
});

describe('Mercado Pago Orders adapter: fees, net and release from the Payments API', () => {
	/** The payment of a processed order, as `GET /v1/payments/{id}` answers it (official reference fields). */
	const paymentRead = {
		id: 183961436800,
		status: 'approved',
		status_detail: 'accredited',
		external_reference: 'TD-7K2Q9XHD',
		transaction_amount: 27500.05,
		currency_id: 'ARS',
		fee_details: [
			{ type: 'mercadopago_fee', amount: 1729.78, fee_payer: 'collector' },
			{ type: 'financing_fee', amount: 2200, fee_payer: 'payer' }
		],
		transaction_details: { net_received_amount: 25770.27, total_paid_amount: 29700.05, installment_amount: 9900.02 },
		money_release_date: '2026-11-18T12:10:00.000-04:00',
		money_release_status: 'pending'
	};

	type Answer = { status: number; body: unknown } | Error;

	/** Answers by path: the order read, then the payment read. */
	function routedFetch(routes: Record<string, Answer>, seen: Seen[] = []): typeof fetch {
		return (async (input: string | URL | Request, init: RequestInit = {}) => {
			const url = new URL(String(input));
			seen.push({ url: url.toString(), method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string>, body: null });
			const answer = routes[url.pathname];
			if (!answer) return new Response('{}', { status: 404 });
			if (answer instanceof Error) throw answer;
			return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
		}) as typeof fetch;
	}

	const ok = (body: unknown): Answer => ({ status: 200, body });
	const orderPath = `/v1/orders/${processed.id}`;
	const paymentPath = '/v1/payments/183961436800';

	it('reads the order payment by its reference id and adds the collector fees, net and release', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(processed), [paymentPath]: ok(paymentRead) }, seen));
		const result = await provider.getOrder(credentials, processed.id);
		expect(seen.map((request) => new URL(request.url).pathname)).toEqual([orderPath, paymentPath]);
		// The same account's credentials read the payment.
		expect(seen[1]!.headers.authorization).toBe('Bearer APP_USR-test');
		expect(result).toMatchObject({
			status: 'processed',
			amountMinor: 2_750_005,
			// Only the fees the seller pays: the buyer's financing is not the seller's cost.
			feeMinor: 172_978,
			netMinor: 2_577_027,
			releaseDate: new Date('2026-11-18T16:10:00.000Z'),
			releaseStatus: 'pending'
		});
	});

	it('accepts the payment reference as `reference_id`, with the spike figures', async () => {
		const order = {
			...processed,
			total_amount: '1500.00',
			transactions: { payments: [{ id: 'PAY01KSPIKE', amount: '1500.00', status: 'processed', reference_id: '187156957767' }] }
		};
		const spike = {
			...paymentRead,
			id: 187156957767,
			transaction_amount: 1500,
			fee_details: [{ type: 'mercadopago_fee', amount: 61.5, fee_payer: 'collector' }],
			transaction_details: { net_received_amount: 1438.5 },
			money_release_date: '2026-11-06T15:00:00.000-04:00',
			money_release_status: 'released'
		};
		const provider = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(order), '/v1/payments/187156957767': ok(spike) }));
		expect(await provider.getOrder(credentials, processed.id)).toMatchObject({
			feeMinor: 6_150,
			netMinor: 143_850,
			releaseDate: new Date('2026-11-06T19:00:00.000Z'),
			releaseStatus: 'released'
		});
	});

	it('reads the payment that took the money when the order lists a rejected attempt first', async () => {
		const seen: Seen[] = [];
		const order = {
			...processed,
			transactions: {
				payments: [{ id: 'PAY01KFAILED', status: 'failed', status_detail: 'rejected_by_issuer', reference: { id: '183961436799' } }, ...processed.transactions.payments]
			}
		};
		const provider = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(order), [paymentPath]: ok(paymentRead) }, seen));
		const result = await provider.getOrder(credentials, processed.id);
		expect(seen.map((request) => new URL(request.url).pathname)).toEqual([orderPath, paymentPath]);
		expect(result).toMatchObject({ feeMinor: 172_978, attempts: 2 });
	});

	it('also reads it for refunded and charged-back orders, whose fees and release still count', async () => {
		for (const status of ['refunded', 'charged_back']) {
			const seen: Seen[] = [];
			const order = { ...processed, status, status_detail: status, transactions: { payments: [{ ...processed.transactions.payments[0]!, status }] } };
			const provider = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(order), [paymentPath]: ok(paymentRead) }, seen));
			const result = await provider.getOrder(credentials, processed.id);
			expect([status, seen.length, result.feeMinor, result.netMinor]).toEqual([status, 2, 172_978, 2_577_027]);
		}
	});

	it('a payment that reports no fee paid by the seller has a fee of zero, not an unknown one', async () => {
		const free = { ...paymentRead, fee_details: [{ type: 'financing_fee', amount: 2200, fee_payer: 'payer' }], transaction_details: { net_received_amount: 27500.05 } };
		const provider = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(processed), [paymentPath]: ok(free) }));
		expect(await provider.getOrder(credentials, processed.id)).toMatchObject({ feeMinor: 0, netMinor: 2_750_005 });
	});

	it('makes no extra request for orders that took no money', async () => {
		const attempt = (status: string) => ({ transactions: { payments: [{ ...processed.transactions.payments[0]!, status }] } });
		const unpaid = [
			created,
			{ ...processed, status: 'processing', status_detail: 'in_process', ...attempt('processing') },
			{ ...processed, status: 'action_required', status_detail: 'waiting_payment', ...attempt('action_required') },
			{ ...processed, status: 'failed', status_detail: 'rejected_by_issuer', ...attempt('failed') },
			{ ...created, status: 'canceled', status_detail: 'canceled' },
			{ ...created, status: 'expired', status_detail: 'expired' }
		];
		for (const order of unpaid) {
			const seen: Seen[] = [];
			const provider = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(order), [paymentPath]: ok(paymentRead) }, seen));
			const result = await provider.getOrder(credentials, processed.id);
			expect([order.status, seen.length, result.feeMinor, result.netMinor, result.releaseDate, result.releaseStatus]).toEqual([order.status, 1, null, null, null, null]);
		}
	});

	it('makes no extra request when the payment has no numeric reference id', async () => {
		const seen: Seen[] = [];
		const order = { ...processed, transactions: { payments: [{ id: 'PAY01KNOREF', status: 'processed' }, { id: 'PAY01KODD', status: 'processed', reference_id: '../users/me' }] } };
		const provider = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(order) }, seen));
		expect(await provider.getOrder(credentials, processed.id)).toMatchObject({ status: 'processed', feeMinor: null });
		expect(seen).toHaveLength(1);
	});

	it('when the payment read fails, the order read still succeeds without fees and the failure is logged without credentials', async () => {
		const failures: Answer[] = [{ status: 404, body: { message: 'Payment not found' } }, { status: 500, body: { message: 'internal' } }, new TypeError('fetch failed')];
		for (const failure of failures) {
			const warnings: { message: string; details: Record<string, unknown> }[] = [];
			const provider = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(processed), [paymentPath]: failure }), () => now, (message, details) => warnings.push({ message, details }));
			const result = await provider.getOrder(credentials, processed.id);
			expect(result).toMatchObject({
				status: 'processed',
				amountMinor: 2_750_005,
				approvedAt: new Date('2026-11-04T12:10:00.000Z'),
				feeMinor: null,
				netMinor: null,
				releaseDate: null,
				releaseStatus: null
			});
			expect(warnings).toHaveLength(1);
			expect(warnings[0]!.details).toMatchObject({ orderId: processed.id, paymentId: '183961436800' });
			expect(JSON.stringify(warnings)).not.toContain('APP_USR-test');
		}
	});

	it('a payment answer without readable fields leaves them unknown', async () => {
		const provider = createMercadoPagoProvider(
			routedFetch({ [orderPath]: ok(processed), [paymentPath]: ok({ id: 183961436800, fee_details: [{ amount: 'x', fee_payer: 'collector' }], money_release_date: 'soon' }) }),
			() => now,
			() => {}
		);
		expect(await provider.getOrder(credentials, processed.id)).toMatchObject({ status: 'processed', feeMinor: null, netMinor: null, releaseDate: null, releaseStatus: null });
	});

	it('a failing order read still fails, and the payment is not read', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(routedFetch({ [orderPath]: { status: 500, body: {} }, [paymentPath]: ok(paymentRead) }, seen));
		const error = await provider.getOrder(credentials, processed.id).catch((caught: unknown) => caught);
		expect((error as ProviderError).status).toBe(500);
		expect(seen).toHaveLength(1);
	});

	it('the orders search makes no payment reads: re-reads by id bring the fees', async () => {
		const seen: Seen[] = [];
		const provider = createMercadoPagoProvider(routedFetch({ '/v1/orders': ok({ data: [processed], paging: { total: '1' } }), [paymentPath]: ok(paymentRead) }, seen));
		const page = await provider.searchOrders(credentials, { createdFrom: new Date('2026-10-20T00:00:00Z'), createdTo: new Date('2026-10-21T00:00:00Z'), offset: 0, limit: 50 });
		expect(seen).toHaveLength(1);
		expect(page.results.map((order) => order.feeMinor)).toEqual([null]);
	});
});

describe('Mercado Pago Orders adapter: the payer from the Payments API (direct-raffle-checkout L6)', () => {
	type Answer = { status: number; body: unknown };

	function routedFetch(routes: Record<string, Answer>, seen: string[] = []): typeof fetch {
		return (async (input: string | URL | Request) => {
			const url = new URL(String(input));
			seen.push(url.pathname);
			const answer = routes[url.pathname];
			if (!answer) return new Response('{}', { status: 404 });
			return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
		}) as typeof fetch;
	}

	const ok = (body: unknown): Answer => ({ status: 200, body });
	const orderPath = `/v1/orders/${processed.id}`;
	const paymentPath = '/v1/payments/183961436800';
	/** The payer of `GET /v1/payments/{id}`, as the official reference shows it. */
	const payer = {
		id: 1_234_567_890,
		email: 'Comprador@Example.com',
		first_name: 'Juana',
		last_name: 'Pérez',
		identification: { type: 'DNI', number: '30123456' },
		phone: { area_code: '11', number: '23456789' }
	};

	it('reads who paid from the same payment read that brings the fees: id, email, name and document', async () => {
		const seen: string[] = [];
		const provider = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(processed), [paymentPath]: ok({ id: 183961436800, payer }) }, seen));
		const result = await provider.getOrder(credentials, processed.id);
		expect(seen).toEqual([orderPath, paymentPath]);
		expect(result.payer).toEqual({
			id: '1234567890',
			email: 'Comprador@Example.com',
			firstName: 'Juana',
			lastName: 'Pérez',
			nameSource: 'payer',
			phone: '11 23456789',
			identification: { type: 'DNI', number: '30123456' }
		});
	});

	it('takes the email from the order when the payment has none, and leaves missing or blank fields unknown', async () => {
		const order = { ...processed, payer: { email: 'orden@example.com' } };
		const sparse = { id: 183961436800, payer: { id: '', email: null, first_name: '  ', identification: { type: 'DNI', number: '' } } };
		const provider = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(order), [paymentPath]: ok(sparse) }));
		expect((await provider.getOrder(credentials, processed.id)).payer).toEqual({
			id: null,
			email: 'orden@example.com',
			firstName: null,
			lastName: null,
			nameSource: null,
			phone: null,
			identification: null
		});

		const bare = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(processed), [paymentPath]: ok({ id: 183961436800 }) }));
		expect((await bare.getOrder(credentials, processed.id)).payer).toEqual({ id: null, email: null, firstName: null, lastName: null, nameSource: null, phone: null, identification: null });
	});

	it('the payer stays unknown when the payment read fails, even if the order names an email', async () => {
		const order = { ...processed, payer: { email: 'orden@example.com' } };
		for (const status of [404, 500]) {
			const provider = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(order), [paymentPath]: { status, body: {} } }), () => now, () => {});
			const result = await provider.getOrder(credentials, processed.id);
			expect([status, result.status, result.payer]).toEqual([status, 'processed', null]);
		}
	});

	it('an order that took no money, and the orders search, read no payer', async () => {
		const provider = createMercadoPagoProvider(routedFetch({ [`/v1/orders/${created.id}`]: ok(created), [paymentPath]: ok({ payer }) }));
		expect((await provider.getOrder(credentials, created.id)).payer).toBeNull();
		const search = createMercadoPagoProvider(routedFetch({ '/v1/orders': ok({ data: [processed], paging: { total: '1' } }), [paymentPath]: ok({ payer }) }));
		const page = await search.searchOrders(credentials, { createdFrom: new Date('2026-10-20T00:00:00Z'), createdTo: new Date('2026-10-21T00:00:00Z'), offset: 0, limit: 50 });
		expect(page.results.map((order) => order.payer)).toEqual([null]);
	});

	// odd/tasks/order-buyer-data.md S1, L2: everything Mercado Pago reports, with fallbacks; empty strings and objects are missing.
	const readPayer = async (payment: unknown) =>
		(await createMercadoPagoProvider(routedFetch({ [orderPath]: ok(processed), [paymentPath]: ok(payment) })).getOrder(credentials, processed.id)).payer!;
	/** What MG-J3T53T69's payment read looked like (L2): empty name, an empty phone object, an empty `additional_info.payer`. */
	const emptyPayer = { id: 99, email: 'x@example.com', first_name: '', last_name: '', phone: { area_code: '', number: '' }, identification: { type: 'CUIL', number: '20301234567' } };

	it('takes the name from additional_info.payer when the payer has none, as the payer\'s', async () => {
		const read = await readPayer({ id: 183961436800, payer: emptyPayer, additional_info: { payer: { first_name: ' Ana ', last_name: 'Ruiz' } } });
		expect([read.firstName, read.lastName, read.nameSource]).toEqual(['Ana', 'Ruiz', 'payer']);
		// The payer's own name wins over additional_info.
		const own = await readPayer({ id: 183961436800, payer: { ...emptyPayer, first_name: 'Juana', last_name: '' }, additional_info: { payer: { first_name: 'Ana', last_name: 'Ruiz' } } });
		expect([own.firstName, own.lastName, own.nameSource]).toEqual(['Juana', null, 'payer']);
	});

	it('falls back to the card holder name, whole and trimmed in the first name, marked as the card\'s', async () => {
		const read = await readPayer({ id: 183961436800, payer: emptyPayer, additional_info: { payer: {} }, card: { cardholder: { name: '  JUANA   M GOMEZ ', identification: {} } } });
		expect([read.firstName, read.lastName, read.nameSource]).toEqual(['JUANA M GOMEZ', '', 'card']);
		for (const card of [{ cardholder: { name: '   ' } }, { cardholder: {} }, {}, null]) {
			const none = await readPayer({ id: 183961436800, payer: emptyPayer, additional_info: {}, card });
			expect([none.firstName, none.lastName, none.nameSource]).toEqual([null, null, null]);
		}
	});

	it('reads the phone from the payer, else from additional_info.payer; an empty phone is none', async () => {
		expect((await readPayer({ id: 183961436800, payer: emptyPayer })).phone).toBeNull();
		expect((await readPayer({ id: 183961436800, payer: { ...emptyPayer, phone: { area_code: '', number: '1123456789' } } })).phone).toBe('1123456789');
		const fallback = { id: 183961436800, payer: emptyPayer, additional_info: { payer: { phone: { area_code: '351', number: '4567890' } } } };
		expect((await readPayer(fallback)).phone).toBe('351 4567890');
		// An area code alone is no phone anyone can call.
		expect((await readPayer({ id: 183961436800, payer: { ...emptyPayer, phone: { area_code: '11', number: ' ' } } })).phone).toBeNull();
	});

	it('blank payer fields fall through to additional_info.payer, and a numeric phone number counts', () => {
		const read = paymentPayer({ payer: { first_name: '', last_name: ' ', phone: { area_code: '', number: '' } }, additional_info: { payer: { first_name: 'Bea', phone: { number: 777 } } } }, {} as never);
		expect(read).toMatchObject({ firstName: 'Bea', nameSource: 'payer', phone: '777' });
	});

	it('an area code alone is no phone, and the card holder name is trimmed with its spaces collapsed', () => {
		const read = paymentPayer({ payer: { phone: { area_code: '11' } }, card: { cardholder: { name: '  JUAN   CARLOS ' } } }, {} as never);
		expect(read).toMatchObject({ firstName: 'JUAN CARLOS', lastName: '', nameSource: 'card', phone: null });
	});

	it('reports the operation number: the numeric payment id, even when the payment read fails, and none for an order that took no money (S2)', async () => {
		const failed = createMercadoPagoProvider(routedFetch({ [orderPath]: ok(processed), [paymentPath]: { status: 500, body: {} } }), () => now, () => {});
		expect((await failed.getOrder(credentials, processed.id)).operationId).toBe('183961436800');
		const pending = createMercadoPagoProvider(routedFetch({ [`/v1/orders/${created.id}`]: ok(created) }));
		expect((await pending.getOrder(credentials, created.id)).operationId).toBeNull();
		const search = createMercadoPagoProvider(routedFetch({ '/v1/orders': ok({ data: [processed, created], paging: { total: '2' } }) }));
		const page = await search.searchOrders(credentials, { createdFrom: new Date('2026-10-20T00:00:00Z'), createdTo: new Date('2026-10-21T00:00:00Z'), offset: 0, limit: 50 });
		expect(page.results.map((order) => order.operationId)).toEqual(['183961436800', null]);
	});
});
