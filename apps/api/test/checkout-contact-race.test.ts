import { and, count, eq, schema as s, sql } from '@sortea/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProviderPayer } from '../src/payments/provider';
import { adminHeaders, checkoutBody, checkoutIdOf, createTenant, createTestContext, headers, openCampaign, orderByReference, webhookRequest, type TenantFixture, type TestContext } from './helpers';

/**
 * Two cart checkouts with the same document at the same time (odd/tasks/cleanup-2026-11-28.md S3, cart side): the
 * identifier insert of the one that loses is `ON CONFLICT DO NOTHING`, so it joins the winner's contact, and the
 * contact it had just created goes, so no buyer data is kept without a purchase. The winner's contact keeps its email.
 */
let ctx: TestContext;
let tenant: TenantFixture;
let direct: TenantFixture;

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'contact-race');
	direct = await createTenant(ctx, 'contact-race-direct');
	await openCampaign(ctx, direct);
	const auth = await adminHeaders(ctx, direct);
	const saved = await ctx.app.inject({ method: 'PUT', url: '/admin/cms/blocks/links', headers: auth, payload: { content: { raffleCheckout: { mode: 'direct', variantId: direct.manualVariantId } } } });
	expect(saved.statusCode, saved.body).toBe(200);
	expect((await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: auth })).statusCode).toBe(200);
});
afterAll(() => ctx.close());

async function counts(dni: string, target = tenant) {
	return ctx.db.withTenant(target.id, async (tx) => ({
		contacts: (await tx.select({ value: count() }).from(s.contacts))[0]!.value,
		identifiers: (await tx.select({ value: count() }).from(s.contactIdentifiers).where(and(eq(s.contactIdentifiers.documentType, 'DNI'), eq(s.contactIdentifiers.documentNumber, dni))))[0]!.value
	}));
}

/**
 * Holds a transaction that registered a contact with this DNI without committing, runs `request` until it waits
 * on that identifier (pg_blocking_pids), then commits; returns the request's response and the held contact.
 */
async function whileHeld<T>(target: TenantFixture, dni: string, email: string, request: () => Promise<T>) {
	let started: Promise<T> | undefined;
	const held = await ctx.db.withTenant(target.id, async (tx) => {
		const [contact] = await tx.insert(s.contacts).values({ organizationId: target.id, firstName: 'Primera', lastName: 'Compra', email, phone: null }).returning({ id: s.contacts.id });
		await tx.insert(s.contactIdentifiers).values({ organizationId: target.id, contactId: contact!.id, documentType: 'DNI', documentNumber: dni });
		const [{ pid }] = (await tx.execute(sql`select pg_backend_pid() as pid`)) as unknown as [{ pid: number }];
		started = request();
		const deadline = Date.now() + 10_000;
		for (;;) {
			const waiting = await ctx.db.withPlatform((db) => db.execute(sql`select 1 from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))`));
			if ((waiting as unknown as unknown[]).length > 0) break;
			if (Date.now() > deadline) throw new Error('the request never waited for the identifier');
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
		return contact!.id;
	});
	return { response: await started!, held };
}

const checkout = (dni: string, email: string) =>
	ctx.app.inject({ method: 'POST', url: '/checkout/orders', headers: headers(tenant), payload: checkoutBody(tenant, { buyer: { ...checkoutBody(tenant).buyer, documentNumber: dni, email } }) });

describe('two cart checkouts with the same document at the same time', () => {
	it('the one that loses the identifier joins the winner, leaving one contact and one identifier', async () => {
		const dni = '36555666';
		const before = await counts(dni);
		// The winning checkout has inserted its contact and identifier and not committed yet; the other one starts,
		// finds no identifier, creates its contact and waits on the identifier's unique index until the winner commits.
		const { response, held: winner } = await whileHeld(tenant, dni, 'primera@example.com', () => checkout(dni, 'segunda@example.com'));
		expect(response.statusCode, response.body).toBe(201);
		expect((await orderByReference(ctx, tenant, response.json().reference)).contactId).toBe(winner);
		expect(await counts(dni)).toEqual({ contacts: before.contacts + 1, identifiers: 1 });
		const [contact] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.contacts).where(eq(s.contacts.id, winner)));
		expect(contact!.email).toBe('primera@example.com');
	});

	it('two checkouts sent in parallel end on one contact with one identifier', async () => {
		const dni = '36777888';
		const before = await counts(dni);
		const responses = await Promise.all([checkout(dni, 'a@example.com'), checkout(dni, 'b@example.com')]);
		expect(responses.map((response) => response.statusCode)).toEqual([201, 201]);
		const orders = await Promise.all(responses.map((response) => orderByReference(ctx, tenant, response.json().reference)));
		expect(orders[1]!.contactId).toBe(orders[0]!.contactId);
		expect(await counts(dni)).toEqual({ contacts: before.contacts + 1, identifiers: 1 });
	});
});

describe('a direct-link payment and a checkout with the same document at the same time', () => {
	it('the payment that loses the identifier joins the winner, which keeps its email, and leaves no extra contact', async () => {
		const dni = '36999000';
		const created = await ctx.app.inject({ method: 'POST', url: '/checkout/direct-orders', headers: headers(direct) });
		expect(created.statusCode, created.body).toBe(201);
		const order = created.json() as { reference: string; redirectUrl: string };
		const who: ProviderPayer = { id: null, email: 'pagador@example.com', firstName: 'Pa', lastName: 'Gador', nameSource: null, phone: null, identification: { type: 'DNI', number: dni } };
		const payment = ctx.simulator.pay(checkoutIdOf(order.redirectUrl), 'approved', who);
		const before = await counts(dni, direct);

		const { response, held } = await whileHeld(direct, dni, 'primera@example.com', () => ctx.app.inject(webhookRequest(direct, payment.id)));
		expect(response.statusCode, response.body).toBe(200);
		const [row] = await ctx.db.withTenant(direct.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.reference, order.reference)));
		expect([row!.status, row!.contactId]).toEqual(['paid', held]);
		expect(await counts(dni, direct)).toEqual({ contacts: before.contacts + 1, identifiers: 1 });
		const [contact] = await ctx.db.withTenant(direct.id, (tx) => tx.select().from(s.contacts).where(eq(s.contacts.id, held)));
		expect(contact!.email).toBe('primera@example.com');
	});
});
