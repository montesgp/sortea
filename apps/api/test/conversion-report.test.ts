import { randomUUID } from 'node:crypto';
import { eq, schema as s } from '@sortea/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProviderPayer } from '../src/payments/provider';
import { adminHeaders, checkoutBody, checkoutIdOf, createTenant, createTestContext, headers, openCampaign, webhookRequest, type TenantFixture, type TestContext } from './helpers';

/**
 * The conversion report of the platform console (odd/tasks/checkout-insights.md S3, ADR 0028): per
 * organization and range of its local days, the orders created, returned from Mercado Pago, paid and
 * abandoned, broken down by origin, app or browser, device, province, hour and page, and the time to
 * pay. Platform admins only, aggregates only, one organization's orders only.
 */
let ctx: TestContext;
let tenant: TenantFixture;
let other: TenantFixture;
let staff: Record<string, string>;
const platformAdmin = randomUUID();
const trip = randomUUID();
const summer = randomUUID();
const draft = randomUUID();
const iphoneInstagram =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 334.0.4.32.98 (iPhone14,5; iOS 17_5; es_AR; es; scale=3.00; 1170x2532; 606160637)';
const windowsChrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const androidChrome = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const cordoba = '190.12.34.56';
const laPlata = '181.20.30.40';

const payer = (fields: Partial<ProviderPayer> = {}): ProviderPayer => ({ id: null, email: null, firstName: null, lastName: null, nameSource: null, phone: null, identification: null, ...fields });
const at = (iso: string) => new Date(iso);

async function enableDirectPayment(target: TenantFixture) {
	const auth = await adminHeaders(ctx, target);
	await ctx.app.inject({ method: 'PUT', url: '/admin/cms/blocks/links', headers: auth, payload: { content: { raffleCheckout: { mode: 'direct', variantId: target.manualVariantId } } } });
	const published = await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: auth });
	expect(published.statusCode, published.body).toBe(200);
}

interface Placed {
	id: string;
	reference: string;
	accessCode: string;
	checkoutId: string;
}

/** An order placed through the checkout at `createdAt`, as the buyer's browser and address tell. */
async function place(target: TenantFixture, kind: 'cart' | 'direct' | 'picker', createdAt: Date, browser: { ip: string; userAgent: string | null; page?: string }): Promise<Placed> {
	ctx.clock.now = createdAt;
	const context = { page: browser.page ?? (kind === 'cart' ? 'checkout' : kind === 'picker' ? 'sorteo' : 'enlaces'), userAgent: browser.userAgent };
	const response =
		kind === 'cart'
			? await ctx.app.inject({ method: 'POST', url: '/checkout/orders', headers: headers(target, { 'x-client-ip': browser.ip }), payload: { ...checkoutBody(target), context } })
			: await ctx.app.inject({
					method: 'POST',
					url: '/checkout/direct-orders',
					headers: headers(target, { 'x-client-ip': browser.ip }),
					payload: { ...(kind === 'picker' ? { variantId: target.manualVariantId } : {}), context }
				});
	expect(response.statusCode, response.body).toBe(201);
	const body = response.json() as { reference: string; accessCode: string; redirectUrl: string };
	const [order] = await ctx.db.withTenant(target.id, (tx) => tx.update(s.orders).set({ createdAt }).where(eq(s.orders.reference, body.reference)).returning({ id: s.orders.id }));
	return { id: order!.id, reference: body.reference, accessCode: body.accessCode, checkoutId: checkoutIdOf(body.redirectUrl) };
}

async function pay(target: TenantFixture, order: Placed, approvedAt: Date) {
	ctx.clock.now = approvedAt;
	const paid = ctx.simulator.pay(order.checkoutId, 'approved', payer({ id: randomUUID().slice(0, 6), email: `${order.reference.toLowerCase()}@example.com`, firstName: 'Lía', lastName: 'Sosa' }));
	const confirmed = await ctx.app.inject(webhookRequest(target, paid.id));
	expect(confirmed.statusCode, confirmed.body).toBe(200);
}

async function returned(target: TenantFixture, order: Placed, status: string) {
	const response = await ctx.app.inject({ method: 'POST', url: '/checkout/orders/return', headers: headers(target), payload: { reference: order.reference, accessCode: order.accessCode, status } });
	expect(response.statusCode, response.body).toBe(204);
}

const expire = (target: TenantFixture, order: Placed) => ctx.db.withTenant(target.id, (tx) => tx.update(s.orders).set({ status: 'expired' }).where(eq(s.orders.id, order.id)));

const report = (organizationId: string, query = '', as: Record<string, string> = staff) => ctx.app.inject({ method: 'GET', url: `/platform/organizations/${organizationId}/conversion${query}`, headers: as });

beforeAll(async () => {
	ctx = await createTestContext();
	ctx.clock.now = at('2026-11-27T12:00:00Z');
	tenant = await createTenant(ctx, 'conversion');
	other = await createTenant(ctx, 'conversion-other');
	for (const target of [tenant, other]) {
		await openCampaign(ctx, target);
		await enableDirectPayment(target);
	}
	await ctx.db.withPlatform((db) => db.insert(s.platformAdmins).values({ userId: platformAdmin, email: 'conversion-platform@test' }).onConflictDoNothing());
	staff = { 'x-internal-token': ctx.deps.config.INTERNAL_API_TOKEN, authorization: `Bearer ${await ctx.signAdmin(platformAdmin, 'conversion-platform@test')}` };
	ctx.geo.ready = true;
	ctx.geo.failing = false;
	ctx.geo.places.set(cordoba, { country: 'AR', region: 'Córdoba', city: 'Río Cuarto' });
	ctx.geo.places.set(laPlata, { country: 'AR', region: 'Buenos Aires', city: 'La Plata' });

	// 10 h in Buenos Aires (UTC-3): a cart order paid two minutes later after coming back from Mercado Pago.
	const cartPaid = await place(tenant, 'cart', at('2026-11-27T13:10:00Z'), { ip: cordoba, userAgent: iphoneInstagram });
	await returned(tenant, cartPaid, 'approved');
	await pay(tenant, cartPaid, at('2026-11-27T13:12:00Z'));
	// 10 h: a direct-link order that expired without any payment.
	const directAbandoned = await place(tenant, 'direct', at('2026-11-27T13:30:00Z'), { ip: laPlata, userAgent: windowsChrome });
	await expire(tenant, directAbandoned);
	// 10 h: an order placed before the purchase context existed, still waiting for its payment.
	const before = await place(tenant, 'cart', at('2026-11-27T13:50:00Z'), { ip: cordoba, userAgent: iphoneInstagram });
	await ctx.db.withTenant(tenant.id, (tx) => tx.delete(s.orderCheckoutContexts).where(eq(s.orderCheckoutContexts.orderId, before.id)));
	// 20 h: a chance selection paid ten minutes later.
	const pickerPaid = await place(tenant, 'picker', at('2026-11-27T23:40:00Z'), { ip: cordoba, userAgent: androidChrome });
	await pay(tenant, pickerPaid, at('2026-11-27T23:50:00Z'));
	// 20 h: a direct-link order that came back from Mercado Pago with a rejected payment and expired.
	const returnedUnpaid = await place(tenant, 'direct', at('2026-11-27T23:55:00Z'), { ip: laPlata, userAgent: iphoneInstagram });
	await returned(tenant, returnedUnpaid, 'rejected');
	await ctx.db.withTenant(tenant.id, (tx) =>
		tx.insert(s.payments).values({ organizationId: tenant.id, orderId: returnedUnpaid.id, provider: 'mercadopago', providerPaymentId: `rejected-${randomUUID()}`, status: 'rejected', amountMinor: 550_000, currency: 'ARS' })
	);
	await expire(tenant, returnedUnpaid);
	// 23:59 of 19 November in Buenos Aires: outside a range that starts on the 20th.
	const dayBefore = await place(tenant, 'direct', at('2026-11-20T02:59:00Z'), { ip: laPlata, userAgent: windowsChrome });
	await expire(tenant, dayBefore);
	// Another organization's paid order, at the same hour.
	const foreign = await place(other, 'cart', at('2026-11-27T13:20:00Z'), { ip: cordoba, userAgent: iphoneInstagram });
	await pay(other, foreign, at('2026-11-27T13:21:00Z'));

	// S6: the organization's other campaigns. «Viaje» ran from 10 to 24 November (local days) and took the order of
	// the 19th; «Verano» opened on the 26th and closes in December; «Borrador» has no dates yet. The order placed
	// before the context existed counts for no campaign; the rest stay with «Moto 0 km» (open, taking participations).
	await ctx.db.withTenant(tenant.id, async (tx) => {
		await tx.insert(s.campaigns).values([
			{ id: trip, organizationId: tenant.id, slug: 'viaje', title: 'Viaje', summary: 'Campaña cerrada', status: 'closed', timezone: 'America/Argentina/Buenos_Aires', opensAt: at('2026-11-10T03:00:00Z'), closesAt: at('2026-11-25T02:00:00Z'), createdAt: at('2026-11-01T12:00:00Z') },
			{ id: summer, organizationId: tenant.id, slug: 'verano', title: 'Verano', summary: 'Campaña publicada', status: 'published', timezone: 'America/Argentina/Buenos_Aires', opensAt: at('2026-11-26T03:00:00Z'), closesAt: at('2026-12-31T03:00:00Z'), createdAt: at('2026-11-02T12:00:00Z') },
			{ id: draft, organizationId: tenant.id, slug: 'borrador', title: 'Borrador', summary: 'Sin fechas', status: 'draft', timezone: 'America/Argentina/Buenos_Aires', createdAt: at('2026-11-27T12:00:00Z') }
		]);
		await tx.update(s.orders).set({ campaignId: tenant.campaignId }).where(eq(s.orders.organizationId, tenant.id));
		await tx.update(s.orders).set({ campaignId: trip }).where(eq(s.orders.id, dayBefore.id));
		await tx.update(s.orders).set({ campaignId: null }).where(eq(s.orders.id, before.id));
	});

	ctx.clock.now = at('2026-11-28T15:00:00Z');
});
afterAll(() => ctx.close());

const row = (key: string, label: string, created: number, returnedCount: number, paid: number, abandoned: number, conversion: number | null) => ({
	key,
	label,
	created,
	returned: returnedCount,
	paid,
	abandoned,
	conversion
});

describe('the conversion report (S3)', () => {
	it('sums up the organization’s orders of the range and breaks them down by what their context says', async () => {
		const response = await report(tenant.id, '?from=2026-11-20&to=2026-11-28');
		expect(response.statusCode, response.body).toBe(200);
		const body = response.json();
		expect(body.organization).toEqual({ id: tenant.id, name: 'conversion', timezone: 'America/Argentina/Buenos_Aires' });
		expect(body.range).toEqual({ from: '2026-11-20', to: '2026-11-28' });
		expect(body.totals).toEqual({ created: 5, returned: 2, paid: 2, abandoned: 1, failed: 1, pending: 1, withoutContext: 1, conversion: 40 });
		// 120 and 600 seconds: the median and the 90th percentile between them.
		expect(body.timeToPay).toEqual({ orders: 2, medianSeconds: 360, p90Seconds: 552 });
		expect(body.breakdowns.origin).toEqual([
			row('cart', 'Carrito', 2, 1, 1, 0, 50),
			row('direct_link', 'Enlace directo', 2, 1, 0, 1, 0),
			row('raffle_picker', 'Selección de chances', 1, 0, 1, 0, 100)
		]);
		expect(body.breakdowns.client).toEqual([
			row('browser:Chrome', 'Chrome', 2, 0, 1, 1, 50),
			row('app:instagram', 'Instagram (navegador de la app)', 2, 2, 1, 0, 50),
			row('none', 'Sin datos', 1, 0, 0, 0, 0)
		]);
		expect(body.breakdowns.device).toEqual([row('mobile', 'Celular', 3, 2, 2, 0, 66.7), row('desktop', 'Computadora', 1, 0, 0, 1, 0), row('none', 'Sin datos', 1, 0, 0, 0, 0)]);
		expect(body.breakdowns.province).toEqual([
			row('AR|Buenos Aires', 'Buenos Aires', 2, 1, 0, 1, 0),
			row('AR|Córdoba', 'Córdoba', 2, 1, 2, 0, 100),
			row('none', 'Sin datos', 1, 0, 0, 0, 0)
		]);
		expect(body.breakdowns.page).toEqual([
			row('enlaces', '/enlaces', 2, 1, 0, 1, 0),
			row('sorteo', '/sorteo', 1, 0, 1, 0, 100),
			row('checkout', 'Checkout del carrito', 1, 1, 1, 0, 100),
			row('none', 'Sin datos', 1, 0, 0, 0, 0)
		]);
		// Every hour of the day in the organization's time zone, the empty ones with no conversion.
		expect(body.breakdowns.hour).toHaveLength(24);
		expect(body.breakdowns.hour.map((hour: { key: string }) => hour.key)).toEqual(Array.from({ length: 24 }, (_, index) => String(index)));
		expect(body.breakdowns.hour[10]).toEqual(row('10', '10 h', 3, 1, 1, 1, 33.3));
		expect(body.breakdowns.hour[20]).toEqual(row('20', '20 h', 2, 1, 1, 0, 50));
		expect(body.breakdowns.hour[13]).toEqual(row('13', '13 h', 0, 0, 0, 0, null));
		expect(body.breakdowns.hour.reduce((total: number, hour: { created: number }) => total + hour.created, 0)).toBe(5);
	});

	it('carries no personal data: no address, city, user agent or buyer', async () => {
		const text = (await report(tenant.id, '?from=2026-11-20&to=2026-11-28')).body;
		for (const personal of [cordoba, laPlata, 'Río Cuarto', 'La Plata', 'Mozilla', 'Instagram 334', 'Juana', 'Pérez', 'juana@example.com', 'Lía', '30.123.456']) expect(text).not.toContain(personal);
	});

	it('counts whole local days: the order of 23:59 of the day before is out, and the default is the last 30 days', async () => {
		const day = await report(tenant.id, '?from=2026-11-19&to=2026-11-19');
		expect(day.json().totals).toEqual({ created: 1, returned: 0, paid: 0, abandoned: 1, failed: 0, pending: 0, withoutContext: 0, conversion: 0 });
		expect(day.json().breakdowns.hour[23]).toEqual(row('23', '23 h', 1, 0, 0, 1, 0));
		expect(day.json().timeToPay).toEqual({ orders: 0, medianSeconds: null, p90Seconds: null });

		const byDefault = await report(tenant.id);
		expect(byDefault.statusCode).toBe(200);
		expect(byDefault.json().range).toEqual({ from: '2026-10-30', to: '2026-11-28' });
		expect(byDefault.json().totals).toMatchObject({ created: 6, paid: 2, abandoned: 2 });
	});

	it('a range without orders answers zeros, every breakdown empty but the hours', async () => {
		const empty = await report(tenant.id, '?from=2026-01-01&to=2026-01-31');
		expect(empty.statusCode).toBe(200);
		expect(empty.json().totals).toEqual({ created: 0, returned: 0, paid: 0, abandoned: 0, failed: 0, pending: 0, withoutContext: 0, conversion: null });
		expect(empty.json().breakdowns).toMatchObject({ origin: [], client: [], device: [], province: [], page: [] });
		expect(empty.json().breakdowns.hour.every((hour: { created: number; conversion: number | null }) => hour.created === 0 && hour.conversion === null)).toBe(true);
	});

	it('never counts another organization’s orders', async () => {
		const foreign = await report(other.id, '?from=2026-11-20&to=2026-11-28');
		expect(foreign.json().totals).toEqual({ created: 1, returned: 0, paid: 1, abandoned: 0, failed: 0, pending: 0, withoutContext: 0, conversion: 100 });
		expect(foreign.json().timeToPay).toEqual({ orders: 1, medianSeconds: 60, p90Seconds: 60 });
		expect(foreign.json().breakdowns.origin).toEqual([row('cart', 'Carrito', 1, 0, 1, 0, 100)]);
	});

	it('refuses days that do not exist, a reversed range and more than 366 days', async () => {
		const invalid = await report(tenant.id, '?from=2026-02-30');
		expect(invalid.statusCode).toBe(400);
		expect(invalid.json().error).toMatchObject({ code: 'invalid_date', message: 'Ingresá fechas válidas (día, mes y año)' });
		const reversed = await report(tenant.id, '?from=2026-11-28&to=2026-11-27');
		expect(reversed.statusCode).toBe(400);
		expect(reversed.json().error).toMatchObject({ code: 'invalid_date_range', message: 'La fecha "Desde" no puede ser posterior a la fecha "Hasta"' });
		const long = await report(tenant.id, '?from=2025-11-27&to=2026-11-28');
		expect(long.statusCode).toBe(400);
		expect(long.json().error).toMatchObject({ code: 'range_too_long', message: 'El período puede tener hasta 366 días' });
		expect((await report(tenant.id, '?from=2025-11-28&to=2026-11-28')).statusCode).toBe(200);
	});

	it('is for platform admins only: the organization’s owner gets 403, no session 401', async () => {
		const owner = await report(tenant.id, '', await adminHeaders(ctx, tenant));
		expect(owner.statusCode).toBe(403);
		expect(owner.json().error).toMatchObject({ code: 'forbidden', message: 'Solo el equipo de plataforma puede hacer esto' });
		expect(owner.body).not.toContain('created');
		expect((await report(tenant.id, '', { 'x-internal-token': ctx.deps.config.INTERNAL_API_TOKEN })).statusCode).toBe(401);
	});

	it('without a campaign counts every order of the range, applies none and still lists the campaigns', async () => {
		const body = (await report(tenant.id, '?from=2026-11-20&to=2026-11-28')).json();
		expect(body.campaign).toBeNull();
		expect(body.totals).toMatchObject({ created: 5, paid: 2 });
		expect(body.campaigns.map((campaign: { title: string }) => campaign.title)).toEqual(['Verano', 'Viaje', 'Moto 0 km', 'Borrador']);
	});

	it('answers 404 for an unknown organization and 400 for an id that is not one', async () => {
		const unknown = await report(randomUUID());
		expect(unknown.statusCode).toBe(404);
		expect(unknown.json().error).toMatchObject({ code: 'not_found', message: 'Organización no encontrado' });
		expect((await report('not-an-id')).statusCode).toBe(400);
	});
});

// odd/tasks/checkout-insights.md S6: "No crees que la conversion deba ser una herramienta independiente con seleccion
// de campania? [...] Tener la posibilidad de elegir fechas desde y hasta inicio y fin de campania". With a campaign the
// report counts only that campaign's orders and, without dates, runs from its opening to its closing (capped at today).
describe('the conversion report by campaign (S6)', () => {
	const moto = () => ({ id: tenant.campaignId, title: 'Moto 0 km', status: 'open', opensAt: '2026-10-20T00:00:00.000Z', closesAt: '2026-11-28T23:00:00.000Z' });
	const viaje = { id: trip, title: 'Viaje', status: 'closed', opensAt: '2026-11-10T03:00:00.000Z', closesAt: '2026-11-25T02:00:00.000Z' };
	const verano = { id: summer, title: 'Verano', status: 'published', opensAt: '2026-11-26T03:00:00.000Z', closesAt: '2026-12-31T03:00:00.000Z' };
	const borrador = { id: draft, title: 'Borrador', status: 'draft', opensAt: null, closesAt: null };

	it('lists the organization’s campaigns newest first, those without dates last, and suggests the one taking participations', async () => {
		const body = (await report(tenant.id)).json();
		expect(body.campaigns).toEqual([verano, viaje, moto(), borrador]);
		expect(body.defaultCampaignId).toBe(tenant.campaignId);
		expect(body.today).toBe('2026-11-28');
		// Another organization's campaigns are never listed.
		expect(body.campaigns.map((campaign: { id: string }) => campaign.id)).not.toContain(other.campaignId);
		expect((await report(other.id)).json().campaigns.map((campaign: { id: string }) => campaign.id)).toEqual([other.campaignId]);
	});

	it('suggests the latest campaign when none takes participations', async () => {
		ctx.clock.now = at('2026-11-29T12:00:00Z');
		try {
			const body = (await report(tenant.id)).json();
			expect(body.defaultCampaignId).toBe(summer);
			expect(body.today).toBe('2026-11-29');
		} finally {
			ctx.clock.now = at('2026-11-28T15:00:00Z');
		}
	});

	it('counts only the campaign’s orders, from its opening to its closing when no dates are given', async () => {
		const response = await report(tenant.id, `?campaignId=${tenant.campaignId}`);
		expect(response.statusCode, response.body).toBe(200);
		const body = response.json();
		expect(body.campaign).toEqual(moto());
		// Opened at 21:00 of 19 October and closes at 20:00 of 28 November in Buenos Aires.
		expect(body.range).toEqual({ from: '2026-10-19', to: '2026-11-28' });
		// The order of the 19th is «Viaje»'s, and the one placed before the context belongs to no campaign.
		expect(body.totals).toEqual({ created: 4, returned: 2, paid: 2, abandoned: 1, failed: 1, pending: 0, withoutContext: 0, conversion: 50 });
		expect(body.timeToPay).toEqual({ orders: 2, medianSeconds: 360, p90Seconds: 552 });
		expect(body.breakdowns.origin).toEqual([
			row('direct_link', 'Enlace directo', 2, 1, 0, 1, 0),
			row('cart', 'Carrito', 1, 1, 1, 0, 100),
			row('raffle_picker', 'Selección de chances', 1, 0, 1, 0, 100)
		]);
		expect(body.breakdowns.hour[10]).toEqual(row('10', '10 h', 2, 1, 1, 1, 50));
		expect(body.campaigns).toEqual([verano, viaje, moto(), borrador]);

		const closed = (await report(tenant.id, `?campaignId=${trip}`)).json();
		expect(closed.campaign).toEqual(viaje);
		expect(closed.range).toEqual({ from: '2026-11-10', to: '2026-11-24' });
		expect(closed.totals).toEqual({ created: 1, returned: 0, paid: 0, abandoned: 1, failed: 0, pending: 0, withoutContext: 0, conversion: 0 });
	});

	it('caps the closing at today, and a campaign without dates takes the last 30 days', async () => {
		const running = (await report(tenant.id, `?campaignId=${summer}`)).json();
		expect(running.range).toEqual({ from: '2026-11-26', to: '2026-11-28' });
		// «Moto 0 km»'s orders of the 27th are in the range but not in the campaign.
		expect(running.totals).toEqual({ created: 0, returned: 0, paid: 0, abandoned: 0, failed: 0, pending: 0, withoutContext: 0, conversion: null });
		const undated = (await report(tenant.id, `?campaignId=${draft}`)).json();
		expect(undated.campaign).toEqual(borrador);
		expect(undated.range).toEqual({ from: '2026-10-30', to: '2026-11-28' });
		expect(undated.totals.created).toBe(0);
	});

	it('takes the dates given over the campaign’s, still counting only its orders', async () => {
		const day = (await report(tenant.id, `?campaignId=${tenant.campaignId}&from=2026-11-27&to=2026-11-27`)).json();
		expect(day.range).toEqual({ from: '2026-11-27', to: '2026-11-27' });
		expect(day.totals).toEqual({ created: 4, returned: 2, paid: 2, abandoned: 1, failed: 1, pending: 0, withoutContext: 0, conversion: 50 });
		const outside = (await report(tenant.id, `?campaignId=${trip}&from=2026-11-20&to=2026-11-28`)).json();
		expect(outside.range).toEqual({ from: '2026-11-20', to: '2026-11-28' });
		expect(outside.totals.created).toBe(0);
		const reversed = await report(tenant.id, `?campaignId=${trip}&from=2026-11-28&to=2026-11-27`);
		expect(reversed.statusCode).toBe(400);
		expect(reversed.json().error).toMatchObject({ code: 'invalid_date_range' });
	});

	it('answers 404 for another organization’s campaign or an unknown one, and 400 for an id that is not one', async () => {
		for (const campaignId of [other.campaignId, randomUUID()]) {
			const response = await report(tenant.id, `?campaignId=${campaignId}`);
			expect(response.statusCode).toBe(404);
			expect(response.json().error).toMatchObject({ code: 'not_found', message: 'Campaña no encontrado' });
			expect(response.body).not.toContain('totals');
		}
		const invalid = await report(tenant.id, '?campaignId=moto');
		expect(invalid.statusCode).toBe(400);
		expect(invalid.json().error).toMatchObject({ code: 'invalid_request' });
	});

	it('is for platform admins only, a campaign or not', async () => {
		const owner = await report(tenant.id, `?campaignId=${tenant.campaignId}`, await adminHeaders(ctx, tenant));
		expect(owner.statusCode).toBe(403);
		expect(owner.body).not.toContain('Moto');
	});
});
