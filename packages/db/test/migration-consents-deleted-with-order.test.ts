import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDatabase, eq, schema as s, sql, type DatabaseHandle, type Tx } from '../src';

/**
 * Consents stay append-only except inside one order's deletion (odd/tasks/hotfix-2026-11-28.md T1, S1):
 * a transaction-local marker `app.deleting_order` names the order, and only that order's consents may be
 * deleted, only while it exists, is expired and has no payment row. Updates are always refused.
 */
let handle: DatabaseHandle;
const org = randomUUID();
const contact = randomUUID();
const orders = { expired: randomUUID(), otherExpired: randomUUID(), paid: randomUUID(), expiredWithPayment: randomUUID(), pending: randomUUID() };

const settings = {
	contact: {},
	social: {},
	delivery: { pickupEnabled: false, shippingEnabled: false, shippingFeeMinor: 0 },
	legal: { termsVersion: 't', privacyVersion: 'p' }
};

beforeAll(async () => {
	handle = createDatabase(inject('databaseUrl'), { max: 3 });
	await handle.withPlatform(async (db) => {
		await db.insert(s.organizations).values({ id: org, slug: `consents-${org.slice(0, 8)}`, name: 'Consents', orderPrefix: 'CC', settings });
		await db.insert(s.contacts).values({ id: contact, organizationId: org, firstName: 'Ana', lastName: 'A', email: 'ana@example.com' });
		const status = { expired: 'expired', otherExpired: 'expired', paid: 'paid', expiredWithPayment: 'expired', pending: 'pending_payment' } as const;
		for (const [key, id] of Object.entries(orders) as [keyof typeof orders, string][]) {
			await db.insert(s.orders).values({
				id,
				organizationId: org,
				reference: `CC-${key}`,
				accessCodeHash: 'x',
				contactId: contact,
				buyer: { firstName: 'Ana', lastName: 'A', email: 'ana@example.com', phone: null },
				status: status[key],
				currency: 'ARS',
				subtotalMinor: 100,
				deliveryFeeMinor: 0,
				totalMinor: 100,
				deliveryMethod: 'digital',
				pricingSnapshot: { lines: [], subtotalMinor: 100, deliveryFeeMinor: 0, totalMinor: 100, currency: 'ARS', pricedAt: '' },
				paymentProvider: 'mercadopago',
				expiresAt: new Date()
			});
			await db.insert(s.contactConsents).values({ organizationId: org, contactId: contact, purpose: 'terms', granted: true, policyVersion: 't', source: 'checkout', orderId: id });
		}
		for (const orderId of [orders.paid, orders.expiredWithPayment]) {
			await db.insert(s.payments).values({ organizationId: org, orderId, provider: 'mercadopago', providerPaymentId: `p-${orderId}`, status: 'rejected', amountMinor: 100, currency: 'ARS' });
		}
		await db.insert(s.contactConsents).values({ organizationId: org, contactId: contact, purpose: 'winner_publicity', granted: false, policyVersion: 't', source: 'support', orderId: null });
		await db.insert(s.auditEvents).values({ organizationId: org, actorType: 'system', action: 'test.recorded', targetType: 'order', targetId: orders.otherExpired });
	});
});

afterAll(async () => {
	await handle.close();
});

/** Drizzle wraps Postgres errors; the database message lives in `cause`. */
async function expectDbError(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
	const error = await promise.then(
		() => null,
		(caught: unknown) => caught
	);
	expect(error, 'expected the database to reject the statement').toBeInstanceOf(Error);
	const cause = (error as Error & { cause?: Error }).cause;
	expect(`${(error as Error).message} ${cause?.message ?? ''}`).toMatch(pattern);
}

const mark = (tx: Tx, orderId: string) => tx.execute(sql`select set_config('app.deleting_order', ${orderId}, true)`);

async function consentsOf(orderId: string | null) {
	const rows = await handle.withTenant(org, (tx) => tx.select({ id: s.contactConsents.id, orderId: s.contactConsents.orderId }).from(s.contactConsents));
	return rows.filter((row) => row.orderId === orderId).length;
}

describe('contact_consents deleted with their order (migration 0037)', () => {
	it('refuses deleting and updating consents without the marker', async () => {
		await expectDbError(handle.withTenant(org, (tx) => tx.delete(s.contactConsents).where(eq(s.contactConsents.orderId, orders.expired))), /append-only/);
		await expectDbError(handle.withTenant(org, (tx) => tx.update(s.contactConsents).set({ granted: false }).where(eq(s.contactConsents.orderId, orders.expired))), /append-only/);
		expect(await consentsOf(orders.expired)).toBe(1);
	});

	it('refuses another order\'s consents, even an expired unpaid one, under a marker naming a different order', async () => {
		await expectDbError(
			handle.withTenant(org, async (tx) => {
				await mark(tx, orders.expired);
				await tx.delete(s.contactConsents).where(eq(s.contactConsents.orderId, orders.otherExpired));
			}),
			/append-only/
		);
		expect(await consentsOf(orders.otherExpired)).toBe(1);
	});

	for (const key of ['paid', 'expiredWithPayment', 'pending'] as const) {
		it(`refuses the consents of a ${key} order even with its own marker`, async () => {
			await expectDbError(
				handle.withTenant(org, async (tx) => {
					await mark(tx, orders[key]);
					await tx.delete(s.contactConsents).where(eq(s.contactConsents.orderId, orders[key]));
				}),
				/append-only/
			);
			expect(await consentsOf(orders[key])).toBe(1);
		});
	}

	it('never deletes a consent with no order, whatever the marker says', async () => {
		await expectDbError(
			handle.withTenant(org, async (tx) => {
				await mark(tx, orders.expired);
				await tx.delete(s.contactConsents).where(sql`${s.contactConsents.orderId} is null`);
			}),
			/append-only/
		);
		expect(await consentsOf(null)).toBe(1);
	});

	it('refuses updating consents even with the marker', async () => {
		await expectDbError(
			handle.withTenant(org, async (tx) => {
				await mark(tx, orders.expired);
				await tx.update(s.contactConsents).set({ granted: false }).where(eq(s.contactConsents.orderId, orders.expired));
			}),
			/append-only/
		);
		expect(await consentsOf(orders.expired)).toBe(1);
	});

	it('the marker lasts only for its transaction', async () => {
		await handle.withTenant(org, (tx) => mark(tx, orders.expired));
		await expectDbError(handle.withTenant(org, (tx) => tx.delete(s.contactConsents).where(eq(s.contactConsents.orderId, orders.expired))), /append-only/);
		expect(await consentsOf(orders.expired)).toBe(1);
	});

	it('deletes the consents of the expired, unpaid order the marker names', async () => {
		const deleted = await handle.withTenant(org, async (tx) => {
			await mark(tx, orders.expired);
			return tx.delete(s.contactConsents).where(eq(s.contactConsents.orderId, orders.expired)).returning({ id: s.contactConsents.id });
		});
		expect(deleted).toHaveLength(1);
		expect(await consentsOf(orders.expired)).toBe(0);
		expect([await consentsOf(orders.otherExpired), await consentsOf(orders.paid), await consentsOf(null)]).toEqual([1, 1, 1]);
	});

	it('keeps the other append-only tables refusing deletes', async () => {
		await expectDbError(
			handle.withTenant(org, async (tx) => {
				await mark(tx, orders.otherExpired);
				await tx.delete(s.auditEvents);
			}),
			/append-only/
		);
	});
});
