import { randomBytes, randomUUID } from 'node:crypto';
import { createDatabase, eq, schema as s, type DatabaseHandle } from '@sortea/db';
import { parseKeyRing } from '@sortea/domain/server';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { CONTEXT_PERSONAL_DATA_DAYS, erasePurchaseContextPersonalData, type WorkerDeps } from '../src/processor';

/**
 * Retention of the purchase context (odd/tasks/checkout-insights.md S4): the IP address and the city
 * are erased 90 days after the order was created; the rest of the context (page, browser, device,
 * country, province, timing, return) stays with the order.
 */
let db: DatabaseHandle;
const org = randomUUID();
const now = new Date('2026-11-28T03:00:00Z');
const day = 86_400_000;

function deps(): WorkerDeps {
	return {
		db,
		keyRing: parseKeyRing(`v1:${randomBytes(32).toString('base64')}`),
		email: { name: 'memory', send: async () => ({ messageId: 'm' }) },
		lookupPepper: 'pepper-for-worker-tests',
		webFallbackOrigin: 'http://localhost:5173',
		fromDomain: 'sortea.test',
		workerId: 'test',
		now: () => now
	};
}

async function orderWithContext(createdAt: Date) {
	const id = randomUUID();
	await db.withPlatform(async (database) => {
		await database.insert(s.orders).values({
			id,
			organizationId: org,
			reference: `RT-${id.slice(0, 8).toUpperCase()}`,
			accessCodeHash: 'hash',
			origin: 'direct_link',
			currency: 'ARS',
			subtotalMinor: 550_000,
			deliveryFeeMinor: 0,
			totalMinor: 550_000,
			deliveryMethod: 'digital',
			pricingSnapshot: { lines: [], subtotalMinor: 550_000, deliveryFeeMinor: 0, totalMinor: 550_000, currency: 'ARS', pricedAt: createdAt.toISOString() },
			paymentProvider: 'mercadopago',
			expiresAt: createdAt,
			createdAt
		});
		await database.insert(s.orderCheckoutContexts).values({
			orderId: id,
			organizationId: org,
			page: 'sorteo',
			referrerHost: 'l.instagram.com',
			userAgent: 'Mozilla/5.0',
			inApp: 'instagram',
			browser: 'WebView',
			device: 'mobile',
			os: 'iOS',
			ipAddress: '190.12.34.56',
			country: 'AR',
			region: 'Córdoba',
			city: 'Río Cuarto',
			secondsOnPage: 40,
			returnedAt: createdAt,
			returnStatus: 'approved',
			returnCount: 1,
			createdAt
		});
	});
	return id;
}

async function contextOf(orderId: string) {
	const [row] = await db.withTenant(org, (tx) => tx.select().from(s.orderCheckoutContexts).where(eq(s.orderCheckoutContexts.orderId, orderId)));
	return row!;
}

beforeAll(async () => {
	db = createDatabase(inject('databaseUrl'), { max: 4 });
	await db.withPlatform((database) =>
		database.insert(s.organizations).values({
			id: org,
			slug: `rt-${org.slice(0, 6)}`,
			name: 'Taller Demo',
			orderPrefix: 'RT',
			settings: {
				contact: {},
				social: {},
				delivery: { pickupEnabled: true, shippingEnabled: false, shippingFeeMinor: 0 },
				legal: { termsVersion: 't', privacyVersion: 'p' }
			}
		})
	);
});
afterAll(() => db.close());

describe('purchase context retention (S4)', () => {
	it('erases the address and the city of contexts older than 90 days, keeps everything else, and the younger ones whole', async () => {
		expect(CONTEXT_PERSONAL_DATA_DAYS).toBe(90);
		const old = await orderWithContext(new Date(now.getTime() - 90 * day - 60_000));
		const young = await orderWithContext(new Date(now.getTime() - 90 * day + 60_000));
		const youngBefore = await contextOf(young);
		const oldBefore = await contextOf(old);

		expect(await erasePurchaseContextPersonalData(deps())).toBeGreaterThanOrEqual(1);
		expect(await contextOf(old)).toEqual({ ...oldBefore, ipAddress: null, city: null });
		expect(await contextOf(young)).toEqual(youngBefore);

		// Again: nothing left to erase among these.
		const again = await erasePurchaseContextPersonalData(deps());
		expect(await contextOf(old)).toEqual({ ...oldBefore, ipAddress: null, city: null });
		expect(again).toBe(0);
	});
});
