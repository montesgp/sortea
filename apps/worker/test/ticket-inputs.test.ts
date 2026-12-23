import { randomBytes, randomUUID } from 'node:crypto';
import { createDatabase, schema as s, type DatabaseHandle } from '@sortea/db';
import { parseKeyRing } from '@sortea/domain/server';
import { orderTicketCampaigns, renderTicket, ticketBrand, ticketView, loadTicketSite } from '@sortea/ticket';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { OutgoingEmail } from '../src/notifications';
import { processEvent, type WorkerDeps } from '../src/processor';

// odd/tasks/raffle-upgrade-2026-12-23.md S3: the ticket of a purchase shows every eligible coupon the same
// person (the order's contact, one per normalized document) holds in the campaign up to that purchase.

let db: DatabaseHandle;
const org = randomUUID();
const ana = randomUUID();
const beto = randomUUID();
const moto = randomUUID();
const casco = randomUUID();
const orders = { first: randomUUID(), other: randomUUID(), refunded: randomUUID(), second: randomUUID(), third: randomUUID(), helmet: randomUUID(), empty: randomUUID(), late: randomUUID() };
const at = (day: number) => new Date(`2026-12-${String(day).padStart(2, '0')}T15:00:00Z`);

async function order(id: string, contactId: string, reference: string, paidAt: Date, status: 'paid' | 'refunded' = 'paid') {
	await db.withPlatform((database) =>
		database.insert(s.orders).values({
			id,
			organizationId: org,
			reference,
			accessCodeHash: 'x',
			contactId,
			buyer: { firstName: 'Ana', lastName: 'Gómez', email: 'ana@example.com', phone: null },
			status,
			currency: 'ARS',
			subtotalMinor: 100,
			deliveryFeeMinor: 0,
			totalMinor: 100,
			deliveryMethod: 'digital',
			pricingSnapshot: { lines: [], subtotalMinor: 100, deliveryFeeMinor: 0, totalMinor: 100, currency: 'ARS', pricedAt: '' },
			paymentProvider: 'mercadopago',
			paidAt,
			expiresAt: paidAt
		})
	);
}

async function coupons(orderId: string, contactId: string, campaignId: string, numbers: number[], status: 'eligible' | 'void' = 'eligible') {
	await db.withPlatform((database) =>
		database.insert(s.participationEntries).values(numbers.map((entryNumber) => ({ organizationId: org, campaignId, entryNumber, contactId, orderId, holderPseudonym: `p-${contactId}`, status })))
	);
}

const ticketOf = (orderId: string) => db.withTenant(org, (tx) => orderTicketCampaigns(tx, orderId));

beforeAll(async () => {
	db = createDatabase(inject('databaseUrl'), { max: 4 });
	await db.withPlatform(async (database) => {
		await database.insert(s.organizations).values({
			id: org,
			slug: `t-${org.slice(0, 6)}`,
			name: 'Taller Demo',
			orderPrefix: 'TD',
			settings: { contact: {}, social: {}, delivery: { pickupEnabled: true, shippingEnabled: false, shippingFeeMinor: 0 }, legal: { termsVersion: 't', privacyVersion: 'p' } }
		});
		await database.insert(s.contacts).values([
			{ id: ana, organizationId: org, firstName: 'Ana', lastName: 'Gómez', email: 'ana@example.com' },
			{ id: beto, organizationId: org, firstName: 'Ana', lastName: 'Ruiz', email: 'ana.ruiz@example.com' }
		]);
		for (const [id, slug, title] of [
			[moto, 'moto', 'Moto 0 km'],
			[casco, 'casco', 'Casco']
		] as const) {
			await database.insert(s.campaigns).values({
				id,
				organizationId: org,
				slug,
				title,
				summary: 'Sorteo de prueba',
				status: 'open',
				timezone: 'America/Argentina/Buenos_Aires',
				opensAt: new Date('2026-12-01T00:00:00Z'),
				closesAt: new Date('2027-01-08T00:00:00Z'),
				drawAt: new Date('2027-01-10T00:00:00Z'),
				entryDigits: 4
			});
		}
	});
	// Ana buys three times; another person (same first name) and a refunded purchase sit between them.
	await order(orders.first, ana, 'TD-FIRST001', at(1));
	await coupons(orders.first, ana, moto, [10, 11, 12]);
	await order(orders.other, beto, 'TD-OTHER001', at(2));
	await coupons(orders.other, beto, moto, [13, 14]);
	await order(orders.refunded, ana, 'TD-REFUND01', at(3), 'refunded');
	await coupons(orders.refunded, ana, moto, [15, 16], 'void');
	await order(orders.helmet, ana, 'TD-HELMET01', at(4));
	await coupons(orders.helmet, ana, casco, [1, 2]);
	await order(orders.second, ana, 'TD-SECOND01', at(5));
	await coupons(orders.second, ana, moto, [17, 18, 19, 20]);
	await order(orders.third, ana, 'TD-THIRD001', at(6));
	await coupons(orders.third, ana, moto, [21]);
	await order(orders.empty, ana, 'TD-EMPTY001', at(7));
	// Paid on the same day as the second purchase but confirmed last, so its coupons came after the third's.
	await order(orders.late, ana, 'TD-LATE0001', at(5));
	await coupons(orders.late, ana, moto, [30, 31]);
});

afterAll(() => db.close());

describe('the inputs of an accumulated ticket (raffle upgrade S3)', () => {
	it("a second purchase's ticket holds both purchases, without another person's or a refunded purchase's coupons", async () => {
		const [campaign, ...rest] = await ticketOf(orders.second);
		expect(rest).toEqual([]);
		expect(campaign).toMatchObject({ title: 'Moto 0 km', numbers: [17, 18, 19, 20], held: { numbers: [10, 11, 12, 17, 18, 19, 20], orders: 2 } });
	});

	it('an older purchase downloaded later holds only what was bought up to it', async () => {
		expect(await ticketOf(orders.first)).toMatchObject([{ numbers: [10, 11, 12], held: { numbers: [10, 11, 12], orders: 1 } }]);
		expect(await ticketOf(orders.third)).toMatchObject([{ numbers: [21], held: { numbers: [10, 11, 12, 17, 18, 19, 20, 21], orders: 3 } }]);
	});

	it('purchases count in the order they were confirmed, which their coupons follow, not by payment time', async () => {
		expect(await ticketOf(orders.second)).toMatchObject([{ held: { numbers: [10, 11, 12, 17, 18, 19, 20], orders: 2 } }]);
		expect(await ticketOf(orders.late)).toMatchObject([{ numbers: [30, 31], held: { numbers: [10, 11, 12, 17, 18, 19, 20, 21, 30, 31], orders: 4 } }]);
	});

	it("another person's ticket never includes this person's coupons, and other campaigns stay apart", async () => {
		expect(await ticketOf(orders.other)).toMatchObject([{ numbers: [13, 14], held: { numbers: [13, 14], orders: 1 } }]);
		expect(await ticketOf(orders.helmet)).toMatchObject([{ title: 'Casco', numbers: [1, 2], held: { numbers: [1, 2], orders: 1 } }]);
	});

	it("the purchase email of a second purchase lists its coupons, adds the total line and attaches the accumulated ticket", async () => {
		const sent: OutgoingEmail[] = [];
		const now = new Date('2026-12-23T15:00:00Z');
		const deps: WorkerDeps = {
			db,
			keyRing: parseKeyRing(`v1:${randomBytes(32).toString('base64')}`),
			email: { name: 'memory', send: async (message) => (sent.push(message), { messageId: `m-${sent.length}` }) },
			lookupPepper: 'pepper-for-ticket-tests',
			webFallbackOrigin: 'http://localhost:5173',
			fromDomain: 'sortea.test',
			workerId: 'ticket-test',
			now: () => now,
			loadImage: async () => null
		};
		// Handed to the processor already claimed, so another test file's worker pass never picks it up.
		const [event] = await db.withPlatform((database) =>
			database
				.insert(s.outboxEvents)
				.values({ organizationId: org, topic: 'order.paid', dedupeKey: `order.paid:${randomUUID()}`, payload: { orderId: orders.second }, availableAt: now, status: 'processing', lockedAt: now, lockedBy: 'ticket-test', attempts: 1 })
				.returning()
		);
		expect(await processEvent(deps, event!)).toBe('done');
		expect(sent).toHaveLength(1);
		const email = sent[0]!;
		expect(email.text).toContain('Tus chances para Moto 0 km (4): N.º 0017, N.º 0018, N.º 0019, N.º 0020\nEn total tenés 7 chances para Moto 0 km en 2 compras.');
		expect(email.html).toContain('En total tenés 7 chances para Moto 0 km en 2 compras.');
		const accumulated = await db.withTenant(org, async (tx) => {
			const [campaign] = await orderTicketCampaigns(tx, orders.second);
			const brand = await ticketBrand(await loadTicketSite(tx, org, 'http://localhost:5173'), async () => null);
			return renderTicket(ticketView({ brand, campaign: campaign!, order: { reference: 'TD-SECOND01', buyer: { firstName: 'Ana' } }, numbers: campaign!.numbers }));
		});
		expect(Buffer.from(email.attachments![0]!.content).equals(Buffer.from(accumulated))).toBe(true);
	});

	it('a refunded purchase or one without coupons has no ticket, as before', async () => {
		expect(await ticketOf(orders.refunded)).toEqual([]);
		expect(await ticketOf(orders.empty)).toEqual([]);
	});
});
