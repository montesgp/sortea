import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createDatabase, eq, schema as s, type DatabaseHandle } from '@sortea/db';
import { downloadTokenHash, parseKeyRing, sealSecret } from '@sortea/domain/server';
import { loadTicketSite, orderTicketCampaigns, renderTicket, ticketBrand, ticketView } from '@sortea/ticket';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PermanentDeliveryError, type NotificationProvider, type OutgoingEmail } from '../src/notifications';
import { claimBatch, expireOrders, MAX_ATTEMPTS, processEvent, pruneOpsEvents, type WorkerDeps } from '../src/processor';

let db: DatabaseHandle;
const keyRing = parseKeyRing(`v1:${randomBytes(32).toString('base64')}`);
const sent: OutgoingEmail[] = [];
let failing = false;
let rejection: Error | null = null;
const tried: OutgoingEmail[] = [];
const clock = { now: new Date('2026-10-25T15:00:00Z') };
const org = randomUUID();
const ids = { contact: randomUUID(), order: randomUUID(), product: randomUUID(), variant: randomUUID(), asset: randomUUID(), challenge: randomUUID() };

const email: NotificationProvider = {
	name: 'memory',
	async send(message) {
		tried.push(message);
		if (rejection) throw rejection;
		if (failing) throw new Error('smtp down');
		sent.push(message);
		return { messageId: `m-${sent.length}` };
	}
};

function deps(): WorkerDeps {
	return { db, keyRing, email, lookupPepper: 'pepper-for-worker-tests', webFallbackOrigin: 'http://localhost:5173', fromDomain: 'sortea.test', workerId: 'test', now: () => clock.now };
}

async function enqueue(topic: string, payload: Record<string, unknown>, availableAt = clock.now) {
	// Available on the test clock, not the database's now(): with the column default, events stayed in
	// the future of the fixed clock once real time passed it (2026-10-25 15:00 UTC) and none was picked.
	const [event] = await db.withPlatform((database) =>
		database.insert(s.outboxEvents).values({ organizationId: org, topic, dedupeKey: `${topic}:${randomUUID()}`, payload, availableAt }).returning()
	);
	return event!;
}

/** One worker pass, at the shared clock or at `now`. */
async function runOnce(now?: Date, extra: Partial<WorkerDeps> = {}) {
	const at: WorkerDeps = { ...deps(), ...(now ? { now: () => now } : {}), ...extra };
	const results = [];
	for (const event of await claimBatch(at)) results.push(await processEvent(at, event));
	return results;
}

beforeAll(async () => {
	db = createDatabase(inject('databaseUrl'), { max: 6 });
	await db.withPlatform(async (database) => {
		await database.insert(s.organizations).values({
			id: org,
			slug: `w-${org.slice(0, 6)}`,
			name: 'Taller Demo',
			orderPrefix: 'MG',
			settings: {
				contact: {},
				social: {},
				delivery: { pickupEnabled: true, shippingEnabled: false, shippingFeeMinor: 0 },
				legal: { termsVersion: 't', privacyVersion: 'p' }
			}
		});
		await database.insert(s.organizationDomains).values({ organizationId: org, hostname: 'tallerdemo.example', isPrimary: true });
		await database.insert(s.contacts).values({ id: ids.contact, organizationId: org, firstName: 'Juana', lastName: 'Pérez', email: 'juana@example.com' });
		await database.insert(s.products).values({ id: ids.product, organizationId: org, slug: 'manual', name: 'Manual', description: 'PDF', kind: 'digital', status: 'active' });
		await database.insert(s.productVariants).values({ id: ids.variant, organizationId: org, productId: ids.product, sku: 'M', name: 'Manual', priceMinor: 1_200_000 });
		await database.insert(s.productAssets).values({ id: ids.asset, organizationId: org, productId: ids.product, storagePath: 'x/manual.pdf', filename: 'manual.pdf', contentType: 'application/pdf', sizeBytes: 1 });
		await database.insert(s.orders).values({
			id: ids.order,
			organizationId: org,
			reference: 'MG-TEST0001',
			accessCodeHash: 'x',
			contactId: ids.contact,
			buyer: { firstName: 'Juana', lastName: 'Pérez', email: 'juana@example.com', phone: null },
			status: 'paid',
			currency: 'ARS',
			subtotalMinor: 1_200_000,
			deliveryFeeMinor: 0,
			totalMinor: 1_200_000,
			deliveryMethod: 'digital',
			pricingSnapshot: { lines: [], subtotalMinor: 1_200_000, deliveryFeeMinor: 0, totalMinor: 1_200_000, currency: 'ARS', pricedAt: '' },
			paymentProvider: 'mercadopago',
			expiresAt: clock.now
		});
		await database.insert(s.orderItems).values({
			organizationId: org,
			orderId: ids.order,
			productId: ids.product,
			variantId: ids.variant,
			name: 'Manual',
			kind: 'digital',
			quantity: 1,
			unitPriceMinor: 1_200_000,
			lineTotalMinor: 1_200_000
		});
		await database.insert(s.lookupChallenges).values({
			id: ids.challenge,
			organizationId: org,
			contactId: ids.contact,
			codeHash: 'h',
			expiresAt: new Date(clock.now.getTime() + 10 * 60_000)
		});
	});
});

afterAll(() => db.close());

describe('outbox processing', () => {
	it('emails the lookup code to the contact, opening the sealed payload', async () => {
		sent.length = 0;
		const event = await enqueue('lookup.otp', { challengeId: ids.challenge, contactId: ids.contact, sealedCode: sealSecret(keyRing, '482913', `otp:${ids.challenge}`) });
		expect(await runOnce()).toEqual(['done']);
		expect(sent).toHaveLength(1);
		expect(sent[0]!.idempotencyKey).toBe(`outbox:${event.id}`);
		expect(sent[0]!.to).toBe('juana@example.com');
		expect(sent[0]!.subject).toContain('482913');
		expect(sent[0]!.from).toBe('Taller Demo <no-reply@sortea.test>');
	});

	// Owner feedback 2026-11-15b S4: a code for another email of the contact goes to that email.
	it('emails a code bound to another email of the contact to that email', async () => {
		sent.length = 0;
		const other = randomUUID();
		await db.withPlatform((database) =>
			database.insert(s.lookupChallenges).values({
				id: other,
				organizationId: org,
				contactId: ids.contact,
				groupId: ids.challenge,
				email: 'juana.otra@example.com',
				codeHash: 'h',
				expiresAt: new Date(clock.now.getTime() + 10 * 60_000)
			})
		);
		await enqueue('lookup.otp', { challengeId: other, contactId: ids.contact, sealedCode: sealSecret(keyRing, '715204', `otp:${other}`) });
		expect(await runOnce()).toEqual(['done']);
		expect(sent.map((email) => [email.to, email.subject.includes('715204')])).toEqual([['juana.otra@example.com', true]]);
	});

	it('sends the purchase email with working download links on the tenant domain', async () => {
		sent.length = 0;
		await enqueue('order.paid', { orderId: ids.order });
		expect(await runOnce()).toEqual(['done']);
		const link = /https:\/\/tallerdemo\.example\/descargas\/([A-Za-z0-9_-]+)/.exec(sent[0]!.html);
		expect(link).not.toBeNull();
		const grants = await db.withTenant(org, (tx) => tx.select().from(s.downloadGrants).where(eq(s.downloadGrants.orderId, ids.order)));
		expect(grants.map((grant) => grant.tokenHash)).toContain(downloadTokenHash('pepper-for-worker-tests', link![1]!));
	});

	// Owner feedback 2026-11-11b, S2: a product with several files gets one link per file, in its order.
	it('gives each file of a product its own download link, in the order of the product', async () => {
		const product = randomUUID();
		const variant = randomUUID();
		const order = randomUUID();
		await db.withPlatform(async (database) => {
			await database.insert(s.products).values({ id: product, organizationId: org, slug: 'calcomania-digital', name: 'Calcomanía digital', description: 'PNG', kind: 'digital', status: 'active' });
			await database.insert(s.productVariants).values({ id: variant, organizationId: org, productId: product, sku: 'CD', name: 'Calcomanía digital', priceMinor: 100_000 });
			// Inserted out of order: the position decides, not the insertion.
			await database.insert(s.productAssets).values({ organizationId: org, productId: product, storagePath: 'x/b.png', filename: 'Fondo-celular.png', contentType: 'image/png', sizeBytes: 1, position: 1 });
			await database.insert(s.productAssets).values({ organizationId: org, productId: product, storagePath: 'x/a.png', filename: 'Calcomania.png', contentType: 'image/png', sizeBytes: 1, position: 0 });
			await database.insert(s.orders).values({
				id: order,
				organizationId: org,
				reference: 'MG-FILES0001',
				accessCodeHash: 'x',
				contactId: ids.contact,
				buyer: { firstName: 'Juana', lastName: 'Pérez', email: 'juana@example.com', phone: null },
				status: 'paid',
				currency: 'ARS',
				subtotalMinor: 100_000,
				deliveryFeeMinor: 0,
				totalMinor: 100_000,
				deliveryMethod: 'digital',
				pricingSnapshot: { lines: [], subtotalMinor: 100_000, deliveryFeeMinor: 0, totalMinor: 100_000, currency: 'ARS', pricedAt: '' },
				paymentProvider: 'mercadopago',
				expiresAt: clock.now
			});
			await database.insert(s.orderItems).values({ organizationId: org, orderId: order, productId: product, variantId: variant, name: 'Calcomanía digital', kind: 'digital', quantity: 1, unitPriceMinor: 100_000, lineTotalMinor: 100_000 });
		});
		sent.length = 0;
		await enqueue('order.paid', { orderId: order });
		expect(await runOnce()).toEqual(['done']);

		const html = sent[0]!.html;
		expect(html.indexOf('Descargar Calcomania.png')).toBeGreaterThan(-1);
		expect(html.indexOf('Descargar Calcomania.png')).toBeLessThan(html.indexOf('Descargar Fondo-celular.png'));
		const links = [...html.matchAll(/https:\/\/tallerdemo\.example\/descargas\/([A-Za-z0-9_-]+)/g)].map((match) => match[1]!);
		expect(new Set(links).size).toBe(2);
		const grants = await db.withTenant(org, (tx) => tx.select().from(s.downloadGrants).where(eq(s.downloadGrants.orderId, order)));
		const assets = await db.withTenant(org, (tx) => tx.select().from(s.productAssets).where(eq(s.productAssets.productId, product)));
		const byName = (name: string) => assets.find((asset) => asset.filename === name)!.id;
		const grantOf = (token: string) => grants.find((grant) => grant.tokenHash === downloadTokenHash('pepper-for-worker-tests', token))!;
		expect(links.map((token) => grantOf(token).productAssetId)).toEqual([byName('Calcomania.png'), byName('Fondo-celular.png')]);
		// Each link has its own five downloads.
		expect(grants.map((grant) => grant.maxDownloads)).toEqual([5, 5]);
		expect(sent[0]!.text).toMatch(/Descargar Calcomania\.png: https:\S+\nDescargar Fondo-celular\.png: https:\S+/);
	});

	// Owner feedback 2026-11-10 S9: the purchase email carries a ticket in the organization's style.
	it('emails a paid order with chances once, with its ticket attached and shown in the body', async () => {
		sent.length = 0;
		const campaignId = randomUUID();
		const orderId = randomUUID();
		const logoPath = `${org}/${'a'.repeat(64)}.png`;
		await db.withPlatform(async (database) => {
			await database.insert(s.campaigns).values({
				id: campaignId,
				organizationId: org,
				slug: 'moto',
				title: 'Moto 0 km',
				summary: 'Sorteo de prueba',
				status: 'open',
				timezone: 'America/Argentina/Buenos_Aires',
				opensAt: new Date('2026-10-01T00:00:00Z'),
				closesAt: new Date('2026-12-01T00:00:00Z'),
				drawAt: new Date('2026-12-13T00:00:00Z'),
				entryDigits: 4
			});
			await database.insert(s.orders).values({
				id: orderId,
				organizationId: org,
				reference: 'MG-TEST0003',
				accessCodeHash: 'x',
				contactId: ids.contact,
				buyer: { firstName: 'Juana', lastName: 'Pérez', email: 'juana@example.com', phone: '+54 9 11 2345-6789' },
				status: 'paid',
				campaignId,
				currency: 'ARS',
				subtotalMinor: 1_200_000,
				deliveryFeeMinor: 0,
				totalMinor: 1_200_000,
				deliveryMethod: 'digital',
				pricingSnapshot: { lines: [], subtotalMinor: 1_200_000, deliveryFeeMinor: 0, totalMinor: 1_200_000, currency: 'ARS', pricedAt: '' },
				paymentProvider: 'mercadopago',
				expiresAt: clock.now
			});
			await database.insert(s.orderItems).values({ organizationId: org, orderId, productId: ids.product, variantId: ids.variant, name: 'Manual', kind: 'digital', quantity: 1, unitPriceMinor: 1_200_000, lineTotalMinor: 1_200_000 });
			for (const entryNumber of [7, 8]) {
				await database.insert(s.participationEntries).values({ organizationId: org, campaignId, entryNumber, contactId: ids.contact, orderId, holderPseudonym: `p-${entryNumber}` });
			}
			// The published brand has an uploaded logo; the draft is never used.
			await database.insert(s.cmsBlocks).values({
				organizationId: org,
				key: 'brand',
				content: { logo: `media:${logoPath}`, logoAlt: 'Taller Demo', tagline: 'Taller' },
				draft: { logo: 'https://elsewhere.example/logo.png', logoAlt: 'x', tagline: 'x' },
				publishedAt: clock.now
			});
		});
		const logo = new Uint8Array(readFileSync(new URL('../../web/static/tenants/taller-demo/logo.png', import.meta.url)));
		const requested: string[] = [];
		const loadImage = async (url: string) => {
			requested.push(url);
			return { contentType: 'image/png' as const, bytes: logo };
		};

		const event = await enqueue('order.paid', { orderId });
		expect(await runOnce(undefined, { loadImage })).toEqual(['done']);
		expect(sent).toHaveLength(1);
		const email = sent[0]!;
		expect(email.idempotencyKey).toBe(`outbox:${event.id}`);
		expect(requested).toEqual([`https://tallerdemo.example/media/${logoPath}`]);
		// Once, inline (owner feedback 2026-11-15 S6).
		expect(email.attachments?.map((attachment) => [attachment.filename, attachment.contentType, attachment.inlineId ?? null])).toEqual([
			['chances-MG-TEST0003.png', 'image/png', 'ticket-MG-TEST0003-1@sortea']
		]);
		const ticket = email.attachments![0]!.content;
		expect([...ticket.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
		expect(ticket.byteLength).toBeLessThan(300_000);
		expect(email.html).toContain('src="cid:ticket-MG-TEST0003-1@sortea"');
		// The published logo heads the email, from the organization's site (S7).
		expect(email.html).toContain(`<img src="https://tallerdemo.example/media/${logoPath}" alt="Taller Demo"`);
		expect(email.html).toContain('<strong>N.º 0007</strong>, <strong>N.º 0008</strong>');
		expect(email.text).toContain('Tus chances para Moto 0 km (2): N.º 0007, N.º 0008');

		// Processed once: the event is done and a second pass sends nothing.
		expect(await runOnce(undefined, { loadImage })).toEqual([]);
		expect(sent).toHaveLength(1);
		const notifications = await db.withTenant(org, (tx) => tx.select().from(s.notifications).where(eq(s.notifications.outboxEventId, event.id)));
		expect(notifications.map((row) => row.status)).toEqual(['sent']);

		// The return page's download draws it from @sortea/ticket with the same inputs: the same bytes (hotfix 2026-12-20 S3).
		const shared = await db.withTenant(org, async (tx) => {
			const site = await loadTicketSite(tx, org, 'http://localhost:5173');
			const [campaign] = await orderTicketCampaigns(tx, orderId);
			return renderTicket(ticketView({ brand: await ticketBrand(site, loadImage), campaign: campaign!, order: { reference: 'MG-TEST0003', buyer: { firstName: 'Juana' } }, numbers: campaign!.numbers }));
		});
		expect(Buffer.from(ticket).equals(Buffer.from(shared))).toBe(true);
	});

	it('a ticket without a reachable logo shows the organization name, and an outside logo is never fetched', async () => {
		sent.length = 0;
		const requested: string[] = [];
		const failing = async (url: string) => {
			requested.push(url);
			return null;
		};
		const [order] = await db.withPlatform((database) => database.select({ id: s.orders.id }).from(s.orders).where(eq(s.orders.reference, 'MG-TEST0003')));
		await enqueue('order.paid', { orderId: order!.id });
		expect(await runOnce(undefined, { loadImage: failing })).toEqual(['done']);
		expect(sent[0]!.attachments).toHaveLength(1);
		expect(requested).toHaveLength(1);

		sent.length = 0;
		requested.length = 0;
		await db.withPlatform((database) => database.update(s.cmsBlocks).set({ content: { logo: 'https://elsewhere.example/logo.png', logoAlt: 'x', tagline: 'x' } }).where(eq(s.cmsBlocks.organizationId, org)));
		await enqueue('order.paid', { orderId: order!.id });
		expect(await runOnce(undefined, { loadImage: failing })).toEqual(['done']);
		expect(sent[0]!.attachments).toHaveLength(1);
		expect(requested).toEqual([]);
		// A logo on another host is never used, in the ticket or in the header.
		expect(sent[0]!.html).not.toContain('elsewhere.example');
	});

	it('a paid order without chances carries no ticket', async () => {
		sent.length = 0;
		await enqueue('order.paid', { orderId: ids.order });
		expect(await runOnce()).toEqual(['done']);
		expect(sent[0]!.attachments ?? []).toEqual([]);
		expect(sent[0]!.html).not.toContain('cid:');
	});

	// odd/tasks/direct-raffle-checkout.md S6: a direct-link order whose Mercado Pago payer gave no email has
	// nowhere to send the purchase, so nothing is sent; the shop's orders keep their email (tests above).
	it('sends nothing for a paid direct-link order without an email, and issues no download links', async () => {
		const orderId = randomUUID();
		await db.withPlatform(async (database) => {
			await database.insert(s.orders).values({
				id: orderId,
				organizationId: org,
				reference: 'MG-DIRECT01',
				accessCodeHash: 'x',
				origin: 'direct_link',
				contactId: ids.contact,
				buyer: { firstName: 'Juana', lastName: 'Pérez', email: null, phone: null },
				status: 'paid',
				currency: 'ARS',
				subtotalMinor: 1_200_000,
				deliveryFeeMinor: 0,
				totalMinor: 1_200_000,
				deliveryMethod: 'digital',
				pricingSnapshot: { lines: [], subtotalMinor: 1_200_000, deliveryFeeMinor: 0, totalMinor: 1_200_000, currency: 'ARS', pricedAt: '' },
				paymentProvider: 'mercadopago',
				expiresAt: clock.now
			});
			await database.insert(s.orderItems).values({
				organizationId: org,
				orderId,
				productId: ids.product,
				variantId: ids.variant,
				name: 'Manual',
				kind: 'digital',
				quantity: 1,
				unitPriceMinor: 1_200_000,
				lineTotalMinor: 1_200_000
			});
		});
		sent.length = 0;
		tried.length = 0;
		const event = await enqueue('order.paid', { orderId });
		expect(await runOnce()).toEqual(['done']);
		expect(tried).toEqual([]);
		const [notifications, grants] = await db.withPlatform((database) =>
			Promise.all([
				database.select().from(s.notifications).where(eq(s.notifications.outboxEventId, event.id)),
				database.select().from(s.downloadGrants).where(eq(s.downloadGrants.orderId, orderId))
			])
		);
		expect(notifications).toEqual([]);
		expect(grants).toEqual([]);
	});

	// odd/tasks/checkout-two-steps.md S5: the panel corrects the order's email and enqueues the purchase
	// email again (`order.paid:resend:<order>:<request>`); the same handler sends it to the new address.
	it('a resend after an email correction sends the same receipt and coupons to the new address, with working links', async () => {
		const [order] = await db.withPlatform((database) => database.select().from(s.orders).where(eq(s.orders.reference, 'MG-TEST0003')));
		await db.withPlatform((database) => database.update(s.orders).set({ buyer: { ...order!.buyer!, email: 'juana.bien@example.com' } }).where(eq(s.orders.id, order!.id)));
		try {
			sent.length = 0;
			const [event] = await db.withPlatform((database) =>
				database
					.insert(s.outboxEvents)
					.values({ organizationId: org, topic: 'order.paid', dedupeKey: `order.paid:resend:${order!.id}:${randomUUID()}`, payload: { orderId: order!.id, resend: true }, availableAt: clock.now })
					.returning()
			);
			expect(await runOnce(undefined, { loadImage: async () => null })).toEqual(['done']);
			expect(sent).toHaveLength(1);
			const email = sent[0]!;
			expect(email.to).toBe('juana.bien@example.com');
			expect(email.idempotencyKey).toBe(`outbox:${event!.id}`);
			expect(email.subject).toBe('Compra confirmada MG-TEST0003');
			expect(email.text).toContain('Tus chances para Moto 0 km (2): N.º 0007, N.º 0008');
			expect(email.attachments?.map((attachment) => attachment.filename)).toEqual(['chances-MG-TEST0003.png']);
			const [token] = [...email.html.matchAll(/https:\/\/tallerdemo\.example\/descargas\/([A-Za-z0-9_-]+)/g)].map((match) => match[1]!);
			const grants = await db.withTenant(org, (tx) => tx.select().from(s.downloadGrants).where(eq(s.downloadGrants.tokenHash, downloadTokenHash('pepper-for-worker-tests', token!))));
			expect(grants.map((grant) => [grant.orderId, grant.productAssetId, grant.downloadCount])).toEqual([[order!.id, ids.asset, 0]]);
			const [notification] = await db.withTenant(org, (tx) => tx.select().from(s.notifications).where(eq(s.notifications.outboxEventId, event!.id)));
			expect(notification).toMatchObject({ toAddress: 'juana.bien@example.com', template: 'order.paid', status: 'sent' });
		} finally {
			await db.withPlatform((database) => database.update(s.orders).set({ buyer: order!.buyer }).where(eq(s.orders.id, order!.id)));
		}
	});

	it('leaves an event alone until its available time, then processes it', async () => {
		sent.length = 0;
		// Its own times, so the clock the other tests share is never moved or rewound.
		const later = new Date(clock.now.getTime() + 3_600_000);
		await enqueue('order.paid', { orderId: ids.order }, later);
		expect(await runOnce(new Date(later.getTime() - 1))).toEqual([]);
		expect(sent).toHaveLength(0);
		expect(await runOnce(later)).toEqual(['done']);
		expect(sent).toHaveLength(1);
	});

	it('retries with backoff, records attempts and ends in dead letter', async () => {
		sent.length = 0;
		failing = true;
		const event = await enqueue('order.revoked', { orderId: ids.order });
		await db.withPlatform((database) => database.update(s.orders).set({ status: 'refunded' }).where(eq(s.orders.id, ids.order)));

		expect(await runOnce()).toEqual(['retry']);
		const [afterFirst] = await db.withPlatform((database) => database.select().from(s.outboxEvents).where(eq(s.outboxEvents.id, event.id)));
		expect(afterFirst!.status).toBe('pending');
		expect(afterFirst!.availableAt.getTime()).toBeGreaterThan(clock.now.getTime());
		expect(await runOnce()).toEqual([]);

		for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
			clock.now = new Date(clock.now.getTime() + 2 * 3_600_000);
			await runOnce();
		}
		const [final] = await db.withPlatform((database) => database.select().from(s.outboxEvents).where(eq(s.outboxEvents.id, event.id)));
		expect(final!.status).toBe('dead');
		expect(final!.lastError).toBe('smtp down');
		const attempts = await db.withTenant(org, (tx) => tx.select().from(s.notificationAttempts));
		expect(attempts.filter((attempt) => !attempt.ok)).toHaveLength(MAX_ATTEMPTS);
		failing = false;
	});

	it('every retry of one email carries the same idempotency key, so the provider sends it once', async () => {
		tried.length = 0;
		failing = true;
		const event = await enqueue('order.revoked', { orderId: ids.order });
		expect(await runOnce()).toEqual(['retry']);
		failing = false;
		clock.now = new Date(clock.now.getTime() + 2 * 3_600_000);
		expect(await runOnce()).toEqual(['done']);
		expect(tried.map((message) => message.idempotencyKey)).toEqual([`outbox:${event.id}`, `outbox:${event.id}`]);
	});

	it('an email the provider refuses for good goes to dead letter at once, without retries', async () => {
		tried.length = 0;
		rejection = new PermanentDeliveryError('Resend rejected the email (422): Invalid `to` field.');
		const event = await enqueue('order.revoked', { orderId: ids.order });
		expect(await runOnce()).toEqual(['dead']);
		const [final] = await db.withPlatform((database) => database.select().from(s.outboxEvents).where(eq(s.outboxEvents.id, event.id)));
		expect(final!.status).toBe('dead');
		expect(final!.attempts).toBe(1);
		expect(final!.lastError).toBe('Resend rejected the email (422): Invalid `to` field.');
		clock.now = new Date(clock.now.getTime() + 2 * 3_600_000);
		expect(await runOnce()).toEqual([]);
		expect(tried).toHaveLength(1);
		rejection = null;
	});

	// Owner feedback 2026-11-11b S9 (T2): the service log tells what the email provider answered.
	describe('email logs (S9)', () => {
		const logged: { level: 'info' | 'warn' | 'error'; line: string }[] = [];
		const log: NonNullable<WorkerDeps['log']> = {
			info: (line) => void logged.push({ level: 'info', line }),
			warn: (line) => void logged.push({ level: 'warn', line }),
			error: (line) => void logged.push({ level: 'error', line })
		};
		const notificationOf = async (eventId: string) => {
			const [row] = await db.withTenant(org, (tx) => tx.select().from(s.notifications).where(eq(s.notifications.outboxEventId, eventId)));
			return row!;
		};

		it('a sent email is logged at info with template, notification, outbox event and provider message id', async () => {
			logged.length = 0;
			const event = await enqueue('order.revoked', { orderId: ids.order });
			expect(await runOnce(undefined, { log })).toEqual(['done']);
			const notification = await notificationOf(event.id);
			expect(logged).toEqual([
				{
					level: 'info',
					line: `email order.revoked sent notification=${notification.id} outbox=${event.id} provider=memory message=${notification.providerMessageId}`
				}
			]);
			expect(logged.map((entry) => entry.line).join('\n')).not.toMatch(/juana|example\.com/);
		});

		it('a failed send is logged at warn with template, attempt and the provider error, without the address', async () => {
			logged.length = 0;
			failing = true;
			const event = await enqueue('order.revoked', { orderId: ids.order });
			expect(await runOnce(undefined, { log })).toEqual(['retry']);
			failing = false;
			const notification = await notificationOf(event.id);
			expect(logged).toEqual([{ level: 'warn', line: `email order.revoked failed notification=${notification.id} outbox=${event.id} provider=memory attempt=1: smtp down` }]);
		});

		it('a permanent refusal is logged at error, with any address in the provider message masked', async () => {
			logged.length = 0;
			rejection = new PermanentDeliveryError('Resend rejected the email (422): juana@example.com is not a valid address');
			const event = await enqueue('order.revoked', { orderId: ids.order });
			expect(await runOnce(undefined, { log })).toEqual(['dead']);
			rejection = null;
			const notification = await notificationOf(event.id);
			expect(logged).toEqual([
				{
					level: 'error',
					line: `email order.revoked failed notification=${notification.id} outbox=${event.id} provider=memory attempt=1: Resend rejected the email (422): ju***@*** is not a valid address`
				}
			]);
		});
	});

	it('expires unpaid orders past their window', async () => {
		const pending = randomUUID();
		await db.withPlatform((database) =>
			database.insert(s.orders).values({
				id: pending,
				organizationId: org,
				reference: 'MG-TEST0002',
				accessCodeHash: 'x',
				contactId: ids.contact,
				buyer: { firstName: 'J', lastName: 'P', email: 'j@example.com', phone: null },
				currency: 'ARS',
				subtotalMinor: 1,
				deliveryFeeMinor: 0,
				totalMinor: 1,
				deliveryMethod: 'digital',
				pricingSnapshot: { lines: [], subtotalMinor: 1, deliveryFeeMinor: 0, totalMinor: 1, currency: 'ARS', pricedAt: '' },
				paymentProvider: 'mercadopago',
				expiresAt: new Date(clock.now.getTime() - 1000)
			})
		);
		expect(await expireOrders(deps())).toBeGreaterThanOrEqual(1);
		const [row] = await db.withPlatform((database) => database.select().from(s.orders).where(eq(s.orders.id, pending)));
		expect(row!.status).toBe('expired');
		// Open dashboards hear about it (FR-OPS-02).
		const notices = await db.withTenant(org, (tx) => tx.select().from(s.opsEvents).where(eq(s.opsEvents.kind, 'order.updated')));
		expect(notices.length).toBeGreaterThanOrEqual(1);
	});

	it('drops dashboard notices older than the retention window', async () => {
		await db.withPlatform((database) =>
			database.insert(s.opsEvents).values({ organizationId: org, sequence: 1_000_000, kind: 'order.updated', createdAt: new Date(clock.now.getTime() - 8 * 86_400_000) })
		);
		// Notices written with the database clock may also fall outside the test clock's window.
		expect(await pruneOpsEvents(deps())).toBeGreaterThanOrEqual(1);
		const left = await db.withTenant(org, (tx) => tx.select().from(s.opsEvents).where(eq(s.opsEvents.sequence, 1_000_000)));
		expect(left).toEqual([]);
	});
});
