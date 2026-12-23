import { and, asc, count, eq, or, schema as s } from '@sortea/db';
import { openSecret } from '@sortea/domain/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProviderPayer } from '../src/payments/provider';
import { adminHeaders, checkoutBody, checkoutIdOf, createTenant, createTestContext, headers, openCampaign, orderByReference, placeOrder, webhookRequest, type TenantFixture, type TestContext } from './helpers';

/**
 * One identity per person (odd/tasks/buyer-identity-dni.md S1, S2): a person is found by the 8 digits of
 * their DNI whether the document comes as DNI, CUIL or CUIT, at checkout, from Mercado Pago's payer, in
 * Consultar and in the back-office search. A company's CUIT (30, 33, 34) stays a CUIT and matches only itself.
 */
let ctx: TestContext;
let tenant: TenantFixture;

/** Built here, never written down: a valid CUIT literal would be someone's (scripts/publish-public.mjs). */
function cuit(body: string): string {
	const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
	const remainder = 11 - (weights.reduce((sum, weight, index) => sum + weight * Number(body[index]), 0) % 11);
	return body + (remainder === 11 ? 0 : remainder === 10 ? 9 : remainder);
}
const dashed = (digits: string) => `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`;

const buyer = (documentType: string, documentNumber: string, firstName: string) => ({
	...(checkoutBody(tenant).buyer as Record<string, unknown>),
	documentType,
	documentNumber,
	firstName,
	lastName: 'Identidad',
	email: `${firstName.toLowerCase()}@example.com`
});

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'identity-dni');
	await openCampaign(ctx, tenant);
	const auth = await adminHeaders(ctx, tenant);
	const saved = await ctx.app.inject({ method: 'PUT', url: '/admin/cms/blocks/links', headers: auth, payload: { content: { raffleCheckout: { mode: 'direct', variantId: tenant.manualVariantId } } } });
	expect(saved.statusCode, saved.body).toBe(200);
	expect((await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: auth })).statusCode).toBe(200);
});
afterAll(() => ctx.close());

async function cartOrder(documentType: string, documentNumber: string, firstName: string) {
	ctx.clock.now = new Date(ctx.clock.now.getTime() + 60_000);
	const order = await placeOrder(ctx, tenant, { buyer: buyer(documentType, documentNumber, firstName) });
	expect((await ctx.app.inject(webhookRequest(tenant, ctx.simulator.pay(order.checkoutId, 'approved').id))).statusCode).toBe(200);
	return (await orderByReference(ctx, tenant, order.reference)) as { id: string; reference: string; contactId: string | null };
}

/** A /sorteo order Mercado Pago approves with this payer document. */
async function directOrder(type: string, number: string, email: string) {
	ctx.clock.now = new Date(ctx.clock.now.getTime() + 60_000);
	const created = await ctx.app.inject({ method: 'POST', url: '/checkout/direct-orders', headers: headers(tenant) });
	expect(created.statusCode, created.body).toBe(201);
	const body = created.json() as { reference: string; redirectUrl: string };
	const payer: ProviderPayer = { id: '555000111', email, firstName: 'Pago', lastName: 'Directo', nameSource: 'payer', phone: null, identification: { type, number } };
	const payment = ctx.simulator.pay(checkoutIdOf(body.redirectUrl), 'approved', payer);
	expect((await ctx.app.inject(webhookRequest(tenant, payment.id))).statusCode).toBe(200);
	const [row] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.reference, body.reference)));
	expect(row!.status).toBe('paid');
	return row!;
}

async function identifiersOf(contactId: string) {
	const rows = await ctx.db.withTenant(tenant.id, (tx) =>
		tx.select({ type: s.contactIdentifiers.documentType, number: s.contactIdentifiers.documentNumber }).from(s.contactIdentifiers).where(eq(s.contactIdentifiers.contactId, contactId))
	);
	return rows.map((row) => [row.type, row.number]);
}

async function contacts() {
	return ctx.db.withTenant(tenant.id, async (tx) => (await tx.select({ value: count() }).from(s.contacts))[0]!.value);
}

describe('the same person at checkout and from Mercado Pago (S2)', () => {
	it('buys in the cart with DNI, then pays through /sorteo where Mercado Pago says CUIL or CUIT: one contact', async () => {
		const cart = await cartOrder('DNI', '33.444.555', 'Dora');
		const before = await contacts();
		const byCuil = await directOrder('CUIL', dashed(cuit('2733444555')), 'dora.mp@example.com');
		const byCuit = await directOrder('CUIT', cuit('2033444555'), 'dora.mp@example.com');
		expect([byCuil.contactId, byCuit.contactId]).toEqual([cart.contactId, cart.contactId]);
		expect(await contacts()).toBe(before);
		expect(await identifiersOf(cart.contactId!)).toEqual([['DNI', '33444555']]);
	});

	it('pays through /sorteo with CUIL first, stored as the DNI, then buys in the cart with CUIT/CUIL or DNI: one contact', async () => {
		const direct = await directOrder('CUIL', cuit('2334555666'), 'elena.mp@example.com');
		expect(await identifiersOf(direct.contactId!)).toEqual([['DNI', '34555666']]);
		const byForm = await cartOrder('CUIT', dashed(cuit('2734555666')), 'Elena');
		const byDni = await cartOrder('DNI', '34555666', 'Elena');
		expect([byForm.contactId, byDni.contactId]).toEqual([direct.contactId, direct.contactId]);
		expect(await identifiersOf(direct.contactId!)).toEqual([['DNI', '34555666']]);
	});

	it("a company's CUIT stays a CUIT and is not the person whose DNI is in its middle digits", async () => {
		const company = cuit('3071234567');
		const person = await cartOrder('DNI', '71.234.567', 'Flor');
		const firm = await cartOrder('CUIT', company, 'Firma');
		expect(firm.contactId).not.toBe(person.contactId);
		expect(await identifiersOf(firm.contactId!)).toEqual([['CUIT', company]]);
		expect(await identifiersOf(person.contactId!)).toEqual([['DNI', '71234567']]);
		// Mercado Pago saying that company's CUIT finds the company.
		expect((await directOrder('CUIT', company, 'firma.mp@example.com')).contactId).toBe(firm.contactId);
	});

	it('a passport is stored as it was', async () => {
		const order = await cartOrder('PASSPORT', 'aab 123456', 'Gala');
		expect(await identifiersOf(order.contactId!)).toEqual([['PASSPORT', 'AAB123456']]);
	});
});

describe('Consultar finds the person by any of the three (S1, S2)', () => {
	let direct: { reference: string; contactId: string | null };

	beforeAll(async () => {
		// Stored from Mercado Pago's CUIL.
		direct = await directOrder('CUIL', cuit('2035666777'), 'hugo@example.com');
	});

	async function start(documentType: string, documentNumber: string) {
		const response = await ctx.app.inject({ method: 'POST', url: '/lookup/start', headers: headers(tenant), payload: { documentType, documentNumber } });
		expect(response.statusCode, response.body).toBe(200);
		return response.json() as { challengeId: string; message: string };
	}

	/** The codes the request sent, read from the sealed outbox payloads of its challenges. */
	async function codesFor(challengeId: string): Promise<string[]> {
		return ctx.db.withTenant(tenant.id, async (tx) => {
			const rows = await tx
				.select({ id: s.lookupChallenges.id })
				.from(s.lookupChallenges)
				.where(and(or(eq(s.lookupChallenges.groupId, challengeId), eq(s.lookupChallenges.id, challengeId))))
				.orderBy(asc(s.lookupChallenges.createdAt));
			const codes: string[] = [];
			for (const row of rows) {
				const [event] = await tx.select().from(s.outboxEvents).where(eq(s.outboxEvents.dedupeKey, `lookup.otp:${row.id}`));
				if (event) codes.push(openSecret(ctx.deps.keyRing, String(event.payload.sealedCode), `otp:${row.id}`));
			}
			return codes;
		});
	}

	async function purchases(challengeId: string): Promise<string[]> {
		const [code] = await codesFor(challengeId);
		expect(code).toBeDefined();
		const verified = await ctx.app.inject({ method: 'POST', url: '/lookup/verify', headers: headers(tenant), payload: { challengeId, code } });
		expect(verified.statusCode, verified.body).toBe(200);
		const me = await ctx.app.inject({ method: 'GET', url: '/lookup/me', headers: headers(tenant, { 'x-lookup-token': verified.json().token }) });
		return (me.json().orders as { reference: string }[]).map((order) => order.reference);
	}

	it('typing the DNI finds the purchases of a contact stored from Mercado Pago', async () => {
		expect(await purchases((await start('DNI', '35.666.777')).challengeId)).toEqual([direct.reference]);
	});

	it('typing a CUIT/CUIL of the person finds them too', async () => {
		expect(await purchases((await start('CUIT', dashed(cuit('2735666777')))).challengeId)).toEqual([direct.reference]);
	});

	it('an unknown document still gets the same answer and no code', async () => {
		const known = await start('DNI', '35666777');
		const unknown = await start('CUIT', cuit('2036999888'));
		expect(unknown.message).toBe(known.message);
		expect(await codesFor(unknown.challengeId)).toEqual([]);
	});
});

describe('the back-office search by document (S2)', () => {
	async function search(q: string) {
		const response = await ctx.app.inject({ method: 'GET', url: `/admin/orders?${new URLSearchParams({ q, page: '1' })}`, headers: await adminHeaders(ctx, tenant) });
		expect(response.statusCode).toBe(200);
		return (response.json().orders as { reference: string }[]).map((order) => order.reference).sort();
	}

	it("an 11-digit CUIL finds the DNI contact's orders, from the cart and from /sorteo", async () => {
		const cart = await cartOrder('DNI', '36.777.888', 'Ines');
		const direct = await directOrder('CUIT', cuit('2736777888'), 'ines.mp@example.com');
		const expected = [cart.reference, direct.reference].sort();
		expect(await search(dashed(cuit('2736777888')))).toEqual(expected);
		expect(await search(cuit('2036777888'))).toEqual(expected);
		expect(await search('36.777.888')).toEqual(expected);
	});

	it("a company's CUIT matches only itself", async () => {
		const company = cuit('3372345678');
		const firm = await cartOrder('CUIT', company, 'Empresa');
		const person = await cartOrder('DNI', '72345678', 'Juli');
		expect(await search(dashed(company))).toEqual([firm.reference]);
		expect(await search('72.345.678')).toEqual([person.reference]);
	});

	it('still finds a buyer by name and by email', async () => {
		const order = await cartOrder('DNI', '37888999', 'Karina');
		expect(await search('karina@example.com')).toEqual([order.reference]);
		expect(await search('Karina Identidad')).toEqual([order.reference]);
	});
});
