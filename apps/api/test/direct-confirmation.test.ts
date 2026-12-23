import { randomUUID } from 'node:crypto';
import { and, count, eq, inArray, schema as s } from '@sortea/db';
import { openSecret } from '@sortea/domain/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProviderPayer } from '../src/payments/provider';
import { adminHeaders, checkoutBody, checkoutIdOf, createTenant, createTestContext, headers, openCampaign, orderByReference, placeOrder, webhookRequest, type TenantFixture, type TestContext } from './helpers';

/**
 * Confirmation of a direct-link order (odd/tasks/direct-raffle-checkout.md T3, S1, S5, S6, S9, L6): the
 * buyer is whoever Mercado Pago says paid. Its document (DNI, CUIT, CUIL), else its Mercado Pago payer
 * id, finds or creates the contact the chances go to, so a repeat payer adds coupons to the same
 * person. A payer without email is recorded as such; a payer Mercado Pago could not tell is retried.
 */
let ctx: TestContext;
let tenant: TenantFixture;
const start = new Date('2026-10-25T15:00:00Z');

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'direct-confirm');
	await openCampaign(ctx, tenant);
	await publishDirectLink(tenant);
});
beforeEach(() => {
	ctx.clock.now = start;
});
afterAll(() => ctx.close());

async function publishDirectLink(target: TenantFixture) {
	const auth = await adminHeaders(ctx, target);
	const saved = await ctx.app.inject({ method: 'PUT', url: '/admin/cms/blocks/links', headers: auth, payload: { content: { raffleCheckout: { mode: 'direct', variantId: target.manualVariantId } } } });
	expect(saved.statusCode, saved.body).toBe(200);
	const published = await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: auth });
	expect(published.statusCode, published.body).toBe(200);
}

async function directOrder(target = tenant) {
	const response = await ctx.app.inject({ method: 'POST', url: '/checkout/direct-orders', headers: headers(target) });
	expect(response.statusCode, response.body).toBe(201);
	const body = response.json() as { reference: string; accessCode: string; redirectUrl: string };
	return { ...body, checkoutId: checkoutIdOf(body.redirectUrl) };
}

const payer = (fields: Partial<ProviderPayer> = {}): ProviderPayer => ({ id: null, email: null, firstName: null, lastName: null, nameSource: null, phone: null, identification: null, ...fields });

/** Mercado Pago approves the payment with this payer (null: its payment read failed) and notifies it. */
async function pay(order: { checkoutId: string }, who: ProviderPayer | null, target = tenant) {
	const payment = ctx.simulator.pay(order.checkoutId, 'approved', who);
	return ctx.app.inject(webhookRequest(target, payment.id));
}

async function status(order: { reference: string; accessCode: string }, target = tenant) {
	const response = await ctx.app.inject({ method: 'POST', url: '/checkout/orders/status', headers: headers(target), payload: { reference: order.reference, accessCode: order.accessCode } });
	expect(response.statusCode).toBe(200);
	return response.json() as { status: string; email: string | null; entries: number[]; chances: { count: number } | null };
}

async function orderRow(reference: string, target = tenant) {
	const [order] = await ctx.db.withTenant(target.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.reference, reference)));
	return order!;
}

async function contactOf(contactId: string, target = tenant) {
	return ctx.db.withTenant(target.id, async (tx) => {
		const [contact] = await tx.select().from(s.contacts).where(eq(s.contacts.id, contactId));
		const identifiers = await tx
			.select({ type: s.contactIdentifiers.documentType, number: s.contactIdentifiers.documentNumber })
			.from(s.contactIdentifiers)
			.where(eq(s.contactIdentifiers.contactId, contactId));
		const entries = await tx
			.select({ orderId: s.participationEntries.orderId, entryNumber: s.participationEntries.entryNumber })
			.from(s.participationEntries)
			.where(and(eq(s.participationEntries.contactId, contactId), eq(s.participationEntries.status, 'eligible')));
		return { contact: contact!, identifiers: identifiers.map((row) => [row.type, row.number]), entries };
	});
}

async function counts(target = tenant) {
	return ctx.db.withTenant(target.id, async (tx) => ({
		contacts: (await tx.select({ value: count() }).from(s.contacts))[0]!.value,
		identifiers: (await tx.select({ value: count() }).from(s.contactIdentifiers))[0]!.value,
		payments: (await tx.select({ value: count() }).from(s.payments))[0]!.value,
		entries: (await tx.select({ value: count() }).from(s.participationEntries))[0]!.value,
		paidEvents: (await tx.select({ value: count() }).from(s.outboxEvents).where(eq(s.outboxEvents.topic, 'order.paid')))[0]!.value
	}));
}

describe('the payer becomes the buyer (S1, S5, L6)', () => {
	it('a first payment with a DNI creates the contact, its identifier and the chances, with the payer as buyer', async () => {
		const order = await directOrder();
		const before = await counts();
		const response = await pay(order, payer({ id: '111222333', email: ' Comprador@Example.com ', firstName: 'Juana', lastName: 'Gómez', identification: { type: 'DNI', number: '30.555.666' } }));
		expect(response.statusCode, response.body).toBe(200);

		const row = await orderRow(order.reference);
		expect(row).toMatchObject({ status: 'paid', origin: 'direct_link', buyerEmailMissing: false, buyer: { firstName: 'Juana', lastName: 'Gómez', email: 'comprador@example.com', phone: null } });
		const held = await contactOf(row.contactId!);
		expect(held.contact).toMatchObject({ firstName: 'Juana', lastName: 'Gómez', email: 'comprador@example.com', phone: null });
		// The document only: the payer id is the fallback when there is none (L4).
		expect(held.identifiers).toEqual([['DNI', '30555666']]);
		expect(held.entries.map((entry) => entry.orderId)).toEqual([row.id]);
		expect(await counts()).toEqual({ ...before, contacts: before.contacts + 1, identifiers: before.identifiers + 1, payments: before.payments + 1, entries: before.entries + 1, paidEvents: before.paidEvents + 1 });

		// S4: the return page shows the purchase and its coupon, and where the email went.
		expect(await status(order)).toMatchObject({ status: 'paid', email: 'co***@example.com', entries: held.entries.map((entry) => entry.entryNumber), chances: { count: 1 } });
	});

	it('a second payment with the same DNI adds its coupons to the same person, who keeps the first email (S5)', async () => {
		const first = await directOrder();
		await pay(first, payer({ id: '444', email: 'ana@example.com', firstName: 'Ana', lastName: 'Ruiz', identification: { type: 'DNI', number: '31444555' } }));
		const second = await directOrder();
		const response = await pay(second, payer({ id: '444', email: 'ana.nueva@example.com', firstName: 'Ana María', lastName: 'Ruiz', identification: { type: 'DNI', number: '31.444.555' } }));
		expect(response.statusCode).toBe(200);

		const [one, two] = [await orderRow(first.reference), await orderRow(second.reference)];
		expect(two.contactId).toBe(one.contactId);
		// The order keeps what this payment said; the contact keeps its email, like the cart's (upsertContact).
		expect(two.buyer).toMatchObject({ firstName: 'Ana María', email: 'ana.nueva@example.com' });
		const held = await contactOf(one.contactId!);
		expect(held.contact).toMatchObject({ firstName: 'Ana', email: 'ana@example.com' });
		expect(held.identifiers).toEqual([['DNI', '31444555']]);
		expect(held.entries.map((entry) => entry.orderId).sort()).toEqual([one.id, two.id].sort());
		expect(new Set(held.entries.map((entry) => entry.entryNumber)).size).toBe(2);
		expect((await status(second)).entries).toHaveLength(1);
	});

	it('a payer whose DNI bought through the shop joins that contact (S5)', async () => {
		const cart = await placeOrder(ctx, tenant, { buyer: { ...checkoutBody(tenant).buyer, documentNumber: '32111222' } });
		const cartContact = (await orderByReference(ctx, tenant, cart.reference)).contactId;
		const order = await directOrder();
		await pay(order, payer({ email: 'juana.mp@example.com', firstName: 'Juana', lastName: 'Pérez', identification: { type: 'DNI', number: '32111222' } }));
		expect((await orderRow(order.reference)).contactId).toBe(cartContact);
		expect((await contactOf(cartContact)).contact.email).toBe('juana@example.com');
	});

	it("a CUIL or a CUIT identifies the payer too, normalized: a person's is their DNI", async () => {
		// The made-up CUIT the identity tests share (scripts/publish-public.mjs `allowedCuits`). A person's CUIL
		// and CUIT are their DNI (odd/tasks/buyer-identity-dni.md S2), so both payments are one contact.
		const contacts: string[] = [];
		for (const [type, number] of [
			['CUIL', '20-12345678-6'],
			['CUIT', '20 12345678 6']
		] as const) {
			const order = await directOrder();
			expect((await pay(order, payer({ id: '777', email: `${type.toLowerCase()}@example.com`, firstName: 'Pago', lastName: type, identification: { type, number } }))).statusCode).toBe(200);
			const row = await orderRow(order.reference);
			expect([type, row.status, (await contactOf(row.contactId!)).identifiers]).toEqual([type, 'paid', [['DNI', '12345678']]]);
			contacts.push(row.contactId!);
		}
		expect(new Set(contacts).size).toBe(1);
	});

	it('without a usable document, the Mercado Pago payer id identifies the payer, and finds them again', async () => {
		const ids: string[] = [];
		// No document, an invalid one, and a type Mercado Pago gives that is not an identity here: all fall back to the payer id.
		for (const identification of [null, { type: 'DNI', number: '12' }, { type: 'CI', number: '30555999' }]) {
			const order = await directOrder();
			await pay(order, payer({ id: '987654321', email: 'sin.dni@example.com', firstName: 'Sin', lastName: 'Documento', identification }));
			const row = await orderRow(order.reference);
			expect(row.status).toBe('paid');
			ids.push(row.contactId!);
		}
		expect(new Set(ids).size).toBe(1);
		const held = await contactOf(ids[0]!);
		expect(held.identifiers).toEqual([['MP_PAYER', '987654321']]);
		expect(held.entries).toHaveLength(3);
	});

	it('a payer Mercado Pago tells nothing about still participates, as a contact without identifier, and it is audited', async () => {
		const order = await directOrder();
		const before = await counts();
		expect((await pay(order, payer())).statusCode).toBe(200);
		const row = await orderRow(order.reference);
		expect(row).toMatchObject({ status: 'paid', buyerEmailMissing: true, buyer: { firstName: '', lastName: '', email: null, phone: null } });
		const held = await contactOf(row.contactId!);
		expect(held.contact).toMatchObject({ firstName: '', lastName: '', email: null });
		expect(held.identifiers).toEqual([]);
		expect(held.entries).toHaveLength(1);
		expect(await counts()).toMatchObject({ contacts: before.contacts + 1, identifiers: before.identifiers, entries: before.entries + 1 });
		const audits = await ctx.db.withTenant(tenant.id, (tx) =>
			tx.select({ action: s.auditEvents.action, metadata: s.auditEvents.metadata }).from(s.auditEvents).where(and(eq(s.auditEvents.targetId, row.id), eq(s.auditEvents.action, 'order.payer_unidentified')))
		);
		expect(audits).toEqual([{ action: 'order.payer_unidentified', metadata: { contactId: row.contactId } }]);
	});
});

describe('the local simulator (fake provider)', () => {
	it('pays a direct-link order from /pago-simulado with a plausible test buyer, identified by DNI', async () => {
		const order = await directOrder();
		const paid = await ctx.app.inject({ method: 'POST', url: '/dev/simulator/pay', headers: headers(tenant), payload: { orderId: order.checkoutId, outcome: 'approved' } });
		expect(paid.json()).toMatchObject({ webhookStatus: 200 });
		const row = await orderRow(order.reference);
		expect(row).toMatchObject({ status: 'paid', buyerEmailMissing: false, buyer: { firstName: 'Comprador', lastName: 'De Prueba', email: expect.stringMatching(/^test_user_\d{10}@testuser\.com$/) } });
		const [identifier] = (await contactOf(row.contactId!)).identifiers;
		expect(identifier).toEqual(['DNI', expect.stringMatching(/^3\d{7}$/)]);
	});
});

describe('a payer without email (S6)', () => {
	it('records that the email is missing; the order participates and the return page shows no email', async () => {
		const order = await directOrder();
		expect((await pay(order, payer({ id: '5550001', firstName: 'Pedro', lastName: 'Sosa', identification: { type: 'DNI', number: '33666777' } }))).statusCode).toBe(200);
		const row = await orderRow(order.reference);
		expect(row).toMatchObject({ status: 'paid', buyerEmailMissing: true, buyer: { firstName: 'Pedro', lastName: 'Sosa', email: null, phone: null } });
		expect((await contactOf(row.contactId!)).contact.email).toBeNull();
		expect(await status(order)).toMatchObject({ status: 'paid', email: null, chances: { count: 1 } });
	});

	it('a later payment that brings an email fills the contact’s missing one, and Consultar reaches it (L7)', async () => {
		const lookup = () => ctx.app.inject({ method: 'POST', url: '/lookup/start', headers: headers(tenant), payload: { documentType: 'DNI', documentNumber: '38123456' } });
		const deliveredCode = async (challengeId: string) => {
			const [event] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.outboxEvents).where(eq(s.outboxEvents.dedupeKey, `lookup.otp:${challengeId}`)));
			return event ? openSecret(ctx.deps.keyRing, String(event.payload.sealedCode), `otp:${challengeId}`) : null;
		};
		const first = await directOrder();
		await pay(first, payer({ firstName: 'Luz', lastName: 'Paz', identification: { type: 'DNI', number: '38123456' } }));
		const contactId = (await orderRow(first.reference)).contactId!;
		expect((await contactOf(contactId)).contact.email).toBeNull();
		// Without an email there is nowhere to send a code.
		expect(await deliveredCode((await lookup()).json().challengeId)).toBeNull();

		const second = await directOrder();
		await pay(second, payer({ email: 'Luz@Example.com', firstName: 'Luz', lastName: 'Paz', identification: { type: 'DNI', number: '38123456' } }));
		const row = await orderRow(second.reference);
		expect(row).toMatchObject({ contactId, buyerEmailMissing: false, buyer: { email: 'luz@example.com' } });
		expect((await contactOf(contactId)).contact.email).toBe('luz@example.com');

		const challengeId = (await lookup()).json().challengeId as string;
		const code = await deliveredCode(challengeId);
		expect(code).not.toBeNull();
		const verified = await ctx.app.inject({ method: 'POST', url: '/lookup/verify', headers: headers(tenant), payload: { challengeId, code } });
		expect(verified.statusCode, verified.body).toBe(200);
		const me = await ctx.app.inject({ method: 'GET', url: '/lookup/me', headers: headers(tenant, { 'x-lookup-token': verified.json().token }) });
		const references = (me.json().orders as { reference: string }[]).map((order) => order.reference);
		expect(references).toEqual(expect.arrayContaining([first.reference, second.reference]));
	});
});

describe('when Mercado Pago cannot tell who paid (L6)', () => {
	it('answers non-2xx so the notification is retried, writes nothing, and the retry confirms', async () => {
		const order = await directOrder();
		const before = await counts();
		const failed = await pay(order, null);
		expect(failed.statusCode).toBe(503);
		const row = await orderRow(order.reference);
		expect(row).toMatchObject({ status: 'pending_payment', contactId: null, buyer: null, buyerEmailMissing: false, paidAt: null });
		expect(await counts()).toEqual(before);
		const events = await ctx.db.withTenant(tenant.id, (tx) => tx.select({ outcome: s.paymentEvents.outcome, detail: s.paymentEvents.detail }).from(s.paymentEvents).where(eq(s.paymentEvents.providerPaymentId, order.checkoutId)));
		expect(events).toEqual([{ outcome: 'provider_error', detail: 'payer_unavailable' }]);

		// Mercado Pago retries once the payment can be read.
		ctx.simulator.tamper(order.checkoutId, { payer: payer({ email: 'reintento@example.com', firstName: 'Re', lastName: 'Intento', identification: { type: 'DNI', number: '34777888' } }) });
		expect((await ctx.app.inject(webhookRequest(tenant, order.checkoutId))).statusCode).toBe(200);
		expect(await orderRow(order.reference)).toMatchObject({ status: 'paid', buyer: { email: 'reintento@example.com' } });
	});
});

describe('applying the provider state from reconciliation (L6)', () => {
	it('answers 503 payer_unavailable while the payer cannot be read, and writes nothing', async () => {
		const financeId = randomUUID();
		await ctx.db.withPlatform((db) => db.insert(s.organizationMembers).values({ organizationId: tenant.id, userId: financeId, email: `finance@${tenant.host}`, role: 'finance_manager' }));
		const finance = await adminHeaders(ctx, tenant, financeId);
		const order = await directOrder();
		// Paid at Mercado Pago, the notification lost, and the payment read failing.
		ctx.simulator.pay(order.checkoutId, 'approved', null);
		ctx.clock.now = new Date(start.getTime() + 60_000);
		const run = await ctx.app.inject({ method: 'POST', url: '/admin/reconciliation/runs', headers: finance, payload: {} });
		expect(run.statusCode, run.body).toBe(200);
		const [item] = await ctx.db.withTenant(tenant.id, (tx) =>
			tx.select().from(s.reconciliationItems).where(and(eq(s.reconciliationItems.providerPaymentId, order.checkoutId), eq(s.reconciliationItems.status, 'open')))
		);
		expect(item).toMatchObject({ kind: 'payment_missing_in_system', orderReference: order.reference });
		const before = await counts();

		const applied = await ctx.app.inject({ method: 'POST', url: `/admin/reconciliation/items/${item!.id}/resolve`, headers: finance, payload: { action: 'apply_provider_state' } });
		expect(applied.statusCode).toBe(503);
		expect(applied.json().error).toMatchObject({ code: 'payer_unavailable' });
		expect(await orderRow(order.reference)).toMatchObject({ status: 'pending_payment', contactId: null, buyer: null, buyerEmailMissing: false, paidAt: null });
		expect(await counts()).toEqual(before);
		const [still] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.reconciliationItems).where(eq(s.reconciliationItems.id, item!.id)));
		expect(still!.status).toBe('open');
	});
});

describe('idempotency (AC-01)', () => {
	it('repeated notifications confirm the order once: one contact, one identifier, one coupon', async () => {
		const order = await directOrder();
		const before = await counts();
		const payment = ctx.simulator.pay(order.checkoutId, 'approved', payer({ id: '9001', email: 'repetido@example.com', firstName: 'Re', lastName: 'Petido', identification: { type: 'DNI', number: '35888999' } }));
		const responses = await Promise.all(Array.from({ length: 6 }, () => ctx.app.inject(webhookRequest(tenant, payment.id))));
		expect(responses.map((response) => response.statusCode)).toEqual(Array(6).fill(200));
		expect(await counts()).toEqual({ contacts: before.contacts + 1, identifiers: before.identifiers + 1, payments: before.payments + 1, entries: before.entries + 1, paidEvents: before.paidEvents + 1 });
	});

	// odd/tasks/cleanup-2026-11-28.md S3: two direct-link orders paid at the same time by the same DNI.
	it('two direct-link orders paid at the same time with the same DNI share one contact and one identifier, each with its own coupon', async () => {
		const orders = [await directOrder(), await directOrder()];
		const before = await counts();
		const payments = orders.map((order, index) =>
			ctx.simulator.pay(order.checkoutId, 'approved', payer({ id: '9002', email: `mismo${index}@example.com`, firstName: 'Mismo', lastName: 'Documento', identification: { type: 'DNI', number: index ? '36.222.333' : '36222333' } }))
		);
		const responses = await Promise.all(payments.map((payment) => ctx.app.inject(webhookRequest(tenant, payment.id))));
		expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);

		const rows = [await orderRow(orders[0]!.reference), await orderRow(orders[1]!.reference)];
		expect(rows.map((row) => row.status)).toEqual(['paid', 'paid']);
		expect(rows[1]!.contactId).toBe(rows[0]!.contactId);
		const held = await contactOf(rows[0]!.contactId!);
		expect(held.identifiers).toEqual([['DNI', '36222333']]);
		expect(held.entries.map((entry) => entry.orderId).sort()).toEqual(rows.map((row) => row.id).sort());
		expect(new Set(held.entries.map((entry) => entry.entryNumber)).size).toBe(2);
		expect(await counts()).toEqual({ contacts: before.contacts + 1, identifiers: before.identifiers + 1, payments: before.payments + 2, entries: before.entries + 2, paidEvents: before.paidEvents + 2 });
	});
});

describe('the per-identity limit applies to the payer (S9)', () => {
	it('a repeat payer past maxEntriesPerIdentity pays but gets no more coupons', async () => {
		const limited = await createTenant(ctx, 'direct-limit-identity');
		const rules = await ctx.app.inject({
			method: 'PUT',
			url: `/admin/campaigns/${limited.campaignId}/rules`,
			headers: await adminHeaders(ctx, limited),
			payload: { entriesPerUnit: { [limited.manualVariantId]: 1 }, maxEntriesPerIdentity: 1 }
		});
		expect(rules.statusCode, rules.body).toBe(200);
		await openCampaign(ctx, limited);
		await publishDirectLink(limited);

		const who = payer({ email: 'tope@example.com', firstName: 'To', lastName: 'Pe', identification: { type: 'DNI', number: '36111222' } });
		const first = await directOrder(limited);
		await pay(first, who, limited);
		const second = await directOrder(limited);
		expect((await pay(second, who, limited)).statusCode).toBe(200);

		const [one, two] = [await orderRow(first.reference, limited), await orderRow(second.reference, limited)];
		expect([one.status, two.status, two.contactId]).toEqual(['paid', 'paid', one.contactId]);
		expect((await contactOf(one.contactId!, limited)).entries.map((entry) => entry.orderId)).toEqual([one.id]);
		expect((await status(second, limited)).entries).toEqual([]);
	});
});

describe('a cart order is confirmed as before (S2)', () => {
	it('keeps its buyer and contact whatever Mercado Pago says about the payer, and confirms even if the payer cannot be read', async () => {
		for (const who of [payer({ id: '1', email: 'otra@example.com', firstName: 'Otra', lastName: 'Persona', identification: { type: 'DNI', number: '37000111' } }), null]) {
			const cart = await placeOrder(ctx, tenant, { buyer: { ...checkoutBody(tenant).buyer, documentNumber: who ? '37222333' : '37444555' } });
			const placed = await orderByReference(ctx, tenant, cart.reference);
			expect((await pay(cart, who)).statusCode).toBe(200);
			const row = await orderRow(cart.reference);
			expect(row).toMatchObject({ status: 'paid', origin: 'cart', contactId: placed.contactId, buyer: placed.buyer, buyerEmailMissing: false });
			const held = await contactOf(placed.contactId);
			expect(held.contact.email).toBe('juana@example.com');
			expect(held.identifiers).toEqual([['DNI', who ? '37222333' : '37444555']]);
			expect(held.entries).toHaveLength(2);
		}
		const strangers = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.contactIdentifiers).where(inArray(s.contactIdentifiers.documentNumber, ['37000111', '1'])));
		expect(strangers).toEqual([]);
	});
});
