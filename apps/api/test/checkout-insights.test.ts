import { randomUUID } from 'node:crypto';
import { eq, schema as s, type BuyerSnapshot } from '@sortea/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { backfillPayments } from '../src/payments/backfill';
import type { ProviderPayer } from '../src/payments/provider';
import { adminHeaders, checkoutBody, checkoutIdOf, createTenant, createTestContext, headers, openCampaign, placeOrder, webhookRequest, type TenantFixture, type TestContext } from './helpers';

/**
 * Checkout insights (odd/tasks/checkout-insights.md T1). S1: a purchase of the option chosen on /sorteo
 * is a «Selección de chances» order (`raffle_picker`), which behaves like a direct-link one everywhere
 * (buyer from Mercado Pago, retry without payer, backfill, list and detail). S2: every new order records
 * how its buyer reached the payment (page, referrer host, user agent and what it says, the relayed
 * address and its approximate location, seconds on the page, return from Mercado Pago), only platform
 * admins read it, and recording it never fails a checkout.
 */
let ctx: TestContext;
let tenant: TenantFixture;
const start = new Date('2026-11-28T15:00:00Z');
const platformAdmin = randomUUID();
const iphoneInstagram =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 334.0.4.32.98 (iPhone14,5; iOS 17_5; es_AR; es; scale=3.00; 1170x2532; 606160637)';
const windowsChrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'insights');
	await openCampaign(ctx, tenant);
	const auth = await adminHeaders(ctx, tenant);
	await ctx.app.inject({ method: 'PUT', url: '/admin/cms/blocks/links', headers: auth, payload: { content: { raffleCheckout: { mode: 'direct', variantId: tenant.manualVariantId } } } });
	const published = await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: auth });
	expect(published.statusCode, published.body).toBe(200);
	await ctx.db.withPlatform((db) => db.insert(s.platformAdmins).values({ userId: platformAdmin, email: 'insights-platform@test' }).onConflictDoNothing());
	ctx.geo.places.set('190.12.34.56', { country: 'AR', region: 'Córdoba', city: 'Río Cuarto' });
});
beforeEach(() => {
	ctx.clock.now = start;
	ctx.geo.ready = true;
	ctx.geo.failing = false;
});
afterAll(() => ctx.close());

const ip = (address: string) => ({ 'x-client-ip': address });

async function directOrder(payload?: Record<string, unknown>, extra: Record<string, string> = {}) {
	const response = await ctx.app.inject({ method: 'POST', url: '/checkout/direct-orders', headers: headers(tenant, extra), ...(payload ? { payload } : {}) });
	expect(response.statusCode, response.body).toBe(201);
	const body = response.json() as { reference: string; accessCode: string; redirectUrl: string };
	return { ...body, checkoutId: checkoutIdOf(body.redirectUrl), id: (await orderRow(body.reference)).id };
}

async function cartOrder(context: unknown, extra: Record<string, string> = {}) {
	const response = await ctx.app.inject({ method: 'POST', url: '/checkout/orders', headers: headers(tenant, extra), payload: { ...checkoutBody(tenant), context } });
	expect(response.statusCode, response.body).toBe(201);
	const body = response.json() as { reference: string; accessCode: string };
	return { ...body, id: (await orderRow(body.reference)).id };
}

async function orderRow(reference: string) {
	const [order] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.reference, reference)));
	return order!;
}

async function contextRow(orderId: string) {
	const [row] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.orderCheckoutContexts).where(eq(s.orderCheckoutContexts.orderId, orderId)));
	return row ?? null;
}

const payer = (fields: Partial<ProviderPayer> = {}): ProviderPayer => ({ id: null, email: null, firstName: null, lastName: null, nameSource: null, phone: null, identification: null, ...fields });

describe('«Selección de chances» (S1)', () => {
	it('an option chosen on /sorteo is a raffle_picker order; the plain direct payment stays direct_link', async () => {
		const picked = await directOrder({ variantId: tenant.manualVariantId });
		expect(await orderRow(picked.reference)).toMatchObject({ origin: 'raffle_picker', status: 'pending_payment', buyer: null, contactId: null, reservedEntries: 1 });
		const plain = await directOrder();
		expect((await orderRow(plain.reference)).origin).toBe('direct_link');
	});

	it('gets its buyer from Mercado Pago like a direct-link order, and is retried when the payer cannot be read', async () => {
		const order = await directOrder({ variantId: tenant.manualVariantId });
		const unreadable = ctx.simulator.pay(order.checkoutId, 'approved', null);
		const retried = await ctx.app.inject(webhookRequest(tenant, unreadable.id));
		expect(retried.statusCode).toBe(503);
		expect(await orderRow(order.reference)).toMatchObject({ status: 'pending_payment', buyer: null, contactId: null });

		const paid = ctx.simulator.pay(order.checkoutId, 'approved', payer({ id: '987', email: 'picker@example.com', firstName: 'Lía', lastName: 'Sosa', identification: { type: 'DNI', number: '33.444.555' } }));
		expect((await ctx.app.inject(webhookRequest(tenant, paid.id))).statusCode).toBe(200);
		const row = await orderRow(order.reference);
		expect(row).toMatchObject({ status: 'paid', origin: 'raffle_picker', buyer: { firstName: 'Lía', lastName: 'Sosa', email: 'picker@example.com' } });
		expect(row.contactId).not.toBeNull();
		const entries = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.participationEntries).where(eq(s.participationEntries.orderId, row.id)));
		expect(entries).toHaveLength(1);

		// The panel lists and opens it with its origin.
		const auth = await adminHeaders(ctx, tenant);
		const listed = await ctx.app.inject({ method: 'GET', url: `/admin/orders?q=${order.reference}`, headers: auth });
		expect(listed.json().orders).toEqual([expect.objectContaining({ reference: order.reference, origin: 'raffle_picker', buyerEmailMissing: false })]);
		const detail = await ctx.app.inject({ method: 'GET', url: `/admin/orders/${row.id}`, headers: auth });
		expect(detail.json()).toMatchObject({ origin: 'raffle_picker', hasBuyer: true });
	});

	it('backfill-payments fills a missing payer name on it like on a direct-link order', async () => {
		const order = await directOrder({ variantId: tenant.manualVariantId });
		const paid = ctx.simulator.pay(order.checkoutId, 'approved', payer({ id: '654', email: 'sin.nombre@example.com', firstName: 'Ana', lastName: 'Paz', nameSource: 'payer', identification: { type: 'DNI', number: '34.111.222' } }));
		expect((await ctx.app.inject(webhookRequest(tenant, paid.id))).statusCode).toBe(200);
		const row = await orderRow(order.reference);
		await ctx.db.withTenant(tenant.id, (tx) => tx.update(s.orders).set({ buyer: { ...(row.buyer as BuyerSnapshot), firstName: '', lastName: '' } }).where(eq(s.orders.id, row.id)));
		await backfillPayments({ db: ctx.db, payments: ctx.simulator, keyRing: ctx.deps.keyRing }, tenant.host.replace(/\.test$/, ''), { apply: true });
		expect((await orderRow(order.reference)).buyer).toMatchObject({ firstName: 'Ana', lastName: 'Paz', nameSource: 'payer' });
	});
});

describe('the purchase context of a new order (S2)', () => {
	it('a cart checkout records the page, referrer, seconds, user agent and what it says, the relayed address and its place', async () => {
		const order = await cartOrder({ page: 'checkout', referrerHost: 'l.instagram.com', secondsOnPage: 95, userAgent: iphoneInstagram }, ip('190.12.34.56'));
		expect(await contextRow(order.id)).toEqual({
			orderId: order.id,
			organizationId: tenant.id,
			page: 'checkout',
			referrerHost: 'l.instagram.com',
			userAgent: iphoneInstagram,
			inApp: 'instagram',
			browser: 'WebView',
			device: 'mobile',
			os: 'iOS',
			ipAddress: '190.12.34.56',
			country: 'AR',
			region: 'Córdoba',
			city: 'Río Cuarto',
			secondsOnPage: 95,
			returnedAt: null,
			returnStatus: null,
			returnCount: 0,
			pickerReturns: 0,
			createdAt: start
		});
	});

	it('/enlaces and /sorteo record their page; an address in the body is ignored, only the relayed one counts', async () => {
		const links = await directOrder({ context: { page: 'enlaces', userAgent: windowsChrome, ipAddress: '8.8.8.8' }, ipAddress: '8.8.8.8' }, ip('190.12.34.56'));
		expect(await contextRow(links.id)).toMatchObject({ page: 'enlaces', ipAddress: '190.12.34.56', city: 'Río Cuarto', inApp: null, browser: 'Chrome', device: 'desktop', os: 'Windows', referrerHost: null, secondsOnPage: null });
		const picker = await directOrder({ variantId: tenant.manualVariantId, context: { page: 'sorteo', secondsOnPage: 12 } }, ip('2800:810:4f2::1'));
		expect(await contextRow(picker.id)).toMatchObject({ page: 'sorteo', ipAddress: '2800:810:4f2::1', country: null, region: null, city: null, secondsOnPage: 12, userAgent: null, inApp: null, browser: null, device: null, os: null });
		expect(ctx.geo.asked).not.toContain('8.8.8.8');
	});

	it('without a context (or with a malformed one) the page comes from the route and the order is still created', async () => {
		const plain = await directOrder(undefined, ip('190.12.34.56'));
		expect(await contextRow(plain.id)).toMatchObject({ page: 'enlaces', ipAddress: '190.12.34.56', userAgent: null, secondsOnPage: null });
		const picked = await directOrder({ variantId: tenant.manualVariantId, context: { page: 'tienda' } });
		expect((await contextRow(picked.id))?.page).toBe('sorteo');
		const cart = await cartOrder(undefined);
		expect((await contextRow(cart.id))?.page).toBe('checkout');
	});

	it('an address that is not one is not stored; a geolocation that is not ready or fails stores no place and the checkout goes on', async () => {
		const unknown = await directOrder(undefined, ip('unknown'));
		expect(await contextRow(unknown.id)).toMatchObject({ ipAddress: null, country: null, city: null });

		ctx.geo.ready = false;
		const loading = await directOrder(undefined, ip('190.12.34.56'));
		expect(await contextRow(loading.id)).toMatchObject({ ipAddress: '190.12.34.56', country: null, region: null, city: null });

		ctx.geo.failing = true;
		const failing = await cartOrder({ page: 'checkout' }, ip('190.12.34.56'));
		expect(await contextRow(failing.id)).toMatchObject({ page: 'checkout', ipAddress: '190.12.34.56', country: null, city: null });
		expect((await orderRow(failing.reference)).status).toBe('pending_payment');
	});

	it('goes with its order when the owner deletes an expired one', async () => {
		const order = await directOrder(undefined, ip('190.12.34.56'));
		await ctx.db.withTenant(tenant.id, (tx) => tx.update(s.orders).set({ status: 'expired' }).where(eq(s.orders.id, order.id)));
		const deleted = await ctx.app.inject({ method: 'DELETE', url: `/admin/orders/${order.id}`, headers: await adminHeaders(ctx, tenant) });
		expect(deleted.statusCode, deleted.body).toBe(200);
		expect(await contextRow(order.id)).toBeNull();
	});
});

describe('the return from Mercado Pago (S2)', () => {
	const recordReturn = (payload: Record<string, unknown>) => ctx.app.inject({ method: 'POST', url: '/checkout/orders/return', headers: headers(tenant), payload });

	it('needs the receipt: a reference alone or a wrong code changes nothing', async () => {
		const order = await directOrder();
		const before = await contextRow(order.id);
		expect((await recordReturn({ reference: order.reference })).statusCode).toBe(400);
		const wrong = await recordReturn({ reference: order.reference, accessCode: 'ZZZZZZZZZZ', status: 'approved' });
		expect(wrong.statusCode).toBe(404);
		expect(wrong.json().error).toMatchObject({ code: 'order_not_found' });
		expect(await contextRow(order.id)).toEqual(before);
	});

	it('keeps the first return time, the last status Mercado Pago reported and how many returns', async () => {
		const order = await directOrder();
		const first = await recordReturn({ reference: order.reference, accessCode: order.accessCode, status: 'approved' });
		expect(first.statusCode).toBe(204);
		expect(await contextRow(order.id)).toMatchObject({ returnedAt: start, returnStatus: 'approved', returnCount: 1 });

		ctx.clock.now = new Date(start.getTime() + 60_000);
		expect((await recordReturn({ reference: order.reference, accessCode: order.accessCode, status: 'pending' })).statusCode).toBe(204);
		expect(await contextRow(order.id)).toMatchObject({ returnedAt: start, returnStatus: 'pending', returnCount: 2 });
		// A reload without a status (or with one that is not a status) keeps the last one.
		expect((await recordReturn({ reference: order.reference, accessCode: order.accessCode, status: '<b>' })).statusCode).toBe(204);
		expect(await contextRow(order.id)).toMatchObject({ returnedAt: start, returnStatus: 'pending', returnCount: 3 });
	});

	it('an order without context (placed before it was recorded) answers the same and gets none', async () => {
		const order = await directOrder();
		await ctx.db.withTenant(tenant.id, (tx) => tx.delete(s.orderCheckoutContexts).where(eq(s.orderCheckoutContexts.orderId, order.id)));
		expect((await recordReturn({ reference: order.reference, accessCode: order.accessCode, status: 'approved' })).statusCode).toBe(204);
		expect(await contextRow(order.id)).toBeNull();
	});
});

describe('who sees the context (S2)', () => {
	it('only platform admins get it in the order detail; the owner and other roles get none', async () => {
		const order = await cartOrder({ page: 'checkout', referrerHost: 'm.facebook.com', secondsOnPage: 30, userAgent: windowsChrome }, ip('190.12.34.56'));
		await ctx.app.inject({ method: 'POST', url: '/checkout/orders/return', headers: headers(tenant), payload: { reference: order.reference, accessCode: order.accessCode, status: 'rejected' } });

		const staff = await ctx.app.inject({ method: 'GET', url: `/admin/orders/${order.id}`, headers: await adminHeaders(ctx, tenant, platformAdmin) });
		expect(staff.statusCode).toBe(200);
		expect(staff.json().checkoutContext).toEqual({
			page: 'checkout',
			referrerHost: 'm.facebook.com',
			userAgent: windowsChrome,
			inApp: null,
			browser: 'Chrome',
			device: 'desktop',
			os: 'Windows',
			ipAddress: '190.12.34.56',
			country: 'AR',
			region: 'Córdoba',
			city: 'Río Cuarto',
			secondsOnPage: 30,
			returnedAt: start.toISOString(),
			returnStatus: 'rejected',
			returnCount: 1,
			pickerReturns: 0,
			createdAt: start.toISOString()
		});

		for (const userId of [tenant.ownerId, tenant.operatorId]) {
			const detail = await ctx.app.inject({ method: 'GET', url: `/admin/orders/${order.id}`, headers: await adminHeaders(ctx, tenant, userId) });
			expect(detail.statusCode).toBe(200);
			expect(detail.json().checkoutContext).toBeNull();
			expect(detail.body).not.toContain('190.12.34.56');
		}
	});
});

// SECURITY.md (purchase context): a failed context insert is logged without the address or the user agent.
describe('a context that cannot be stored (S2)', () => {
	it('logs only the reason code, never the address or the user agent, and the transaction goes on', async () => {
		const logged: unknown[] = [];
		const log = { warn: (...args: unknown[]) => logged.push(args) } as unknown as import('fastify').FastifyBaseLogger;
		const { recordCheckoutContext } = await import('../src/lib/checkout-context');
		const placed = await placeOrder(ctx, tenant);
		const reference = await ctx.db.withTenant(tenant.id, async (tx) => {
			const [order] = await tx.select({ id: s.orders.id }).from(s.orders).where(eq(s.orders.reference, placed.reference));
			await recordCheckoutContext(tx, tenant.id, order!.id, {
				values: { page: 'checkout', userAgent: 'UA-SECRET-MARKER', ipAddress: '190.12.34.56', secondsOnPage: 999_999, createdAt: start },
				log
			});
			// The savepoint rolled back alone: the transaction still works.
			const [again] = await tx.select({ id: s.orders.id }).from(s.orders).where(eq(s.orders.id, order!.id));
			return again!.id;
		});
		expect(reference).toBeTruthy();
		expect(logged).toHaveLength(1);
		const text = JSON.stringify(logged);
		expect(text).not.toContain('190.12.34.56');
		expect(text).not.toContain('UA-SECRET-MARKER');
		expect(text).toContain('23514');
	});
});

// Found in production (L9): the first order after a deploy had no location because its lookup started the
// database download. Once the database is ready, the contexts recorded meanwhile get their location.
describe('locations filled once the database is ready (S2)', () => {
	it('fills recent contexts with an address and no location, and touches nothing else', async () => {
		const { fillMissingLocations } = await import('../src/lib/checkout-context');
		const orders = await Promise.all([1, 2, 3, 4].map(() => placeOrder(ctx, tenant)));
		const ids = await ctx.db.withPlatform(async (db) => {
			const rows = await db.select({ id: s.orders.id, reference: s.orders.reference }).from(s.orders);
			return orders.map((placed) => rows.find((row) => row.reference === placed.reference)!.id);
		});
		const [waiting, located, noAddress, old] = ids as [string, string, string, string];
		const set = (orderId: string, values: Partial<typeof s.orderCheckoutContexts.$inferInsert>) =>
			ctx.db.withPlatform((db) => db.update(s.orderCheckoutContexts).set(values).where(eq(s.orderCheckoutContexts.orderId, orderId)));
		await set(waiting, { ipAddress: '190.12.34.56', country: null, region: null, city: null, createdAt: start });
		await set(located, { ipAddress: '190.12.34.56', country: 'UY', region: 'Montevideo', city: 'Montevideo', createdAt: start });
		await set(noAddress, { ipAddress: null, country: null, region: null, city: null, createdAt: start });
		await set(old, { ipAddress: '190.12.34.56', country: null, region: null, city: null, createdAt: new Date(start.getTime() - 8 * 86_400_000) });

		const filled = await fillMissingLocations(ctx.db, ctx.app.deps.geo, start);
		expect(filled).toBeGreaterThanOrEqual(1);
		const read = (orderId: string) =>
			ctx.db.withPlatform(async (db) => (await db.select({ country: s.orderCheckoutContexts.country, region: s.orderCheckoutContexts.region, city: s.orderCheckoutContexts.city }).from(s.orderCheckoutContexts).where(eq(s.orderCheckoutContexts.orderId, orderId)))[0]);
		expect(await read(waiting)).toEqual({ country: 'AR', region: 'Córdoba', city: 'Río Cuarto' });
		expect(await read(located)).toEqual({ country: 'UY', region: 'Montevideo', city: 'Montevideo' });
		expect(await read(noAddress)).toEqual({ country: null, region: null, city: null });
		expect(await read(old)).toEqual({ country: null, region: null, city: null });
		// A second pass finds nothing more to fill.
		expect(await fillMissingLocations(ctx.db, ctx.app.deps.geo, start)).toBe(0);
	});

	it('fills nothing while the database is not ready', async () => {
		const { fillMissingLocations } = await import('../src/lib/checkout-context');
		const placed = await placeOrder(ctx, tenant);
		await ctx.db.withPlatform(async (db) => {
			const [order] = await db.select({ id: s.orders.id }).from(s.orders).where(eq(s.orders.reference, placed.reference));
			await db.update(s.orderCheckoutContexts).set({ ipAddress: '190.12.34.56', country: null, region: null, city: null, createdAt: start }).where(eq(s.orderCheckoutContexts.orderId, order!.id));
		});
		ctx.geo.ready = false;
		expect(await fillMissingLocations(ctx.db, ctx.app.deps.geo, start)).toBe(0);
	});
});
