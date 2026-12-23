import { and, eq, schema as s, sql, type Tx } from '@sortea/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProviderPayer } from '../src/payments/provider';
import { adminHeaders, checkoutBody, checkoutIdOf, createTenant, createTestContext, headers, openCampaign, orderByReference, webhookRequest, type TenantFixture, type TestContext } from './helpers';

/**
 * A checkout never pins superseded bases (odd/tasks/cleanup-2026-11-28.md S4): an order takes the bases in force
 * when it holds the campaign lock, not the ones it read before waiting for it. New bases are announced under that
 * same lock (admin `PUT /admin/campaigns/:id/rules`, `client:load --announce-rules`), so here a transaction holds
 * the lock, a checkout starts and waits for it, and the holder announces a new version before releasing it.
 */
let ctx: TestContext;
let cart: TenantFixture;
let direct: TenantFixture;

beforeAll(async () => {
	ctx = await createTestContext();
	cart = await createTenant(ctx, 'rule-lock-cart');
	direct = await createTenant(ctx, 'rule-lock-direct');
	for (const tenant of [cart, direct]) await openCampaign(ctx, tenant);
	const auth = await adminHeaders(ctx, direct);
	const saved = await ctx.app.inject({ method: 'PUT', url: '/admin/cms/blocks/links', headers: auth, payload: { content: { raffleCheckout: { mode: 'direct', variantId: direct.manualVariantId } } } });
	expect(saved.statusCode, saved.body).toBe(200);
	expect((await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: auth })).statusCode).toBe(200);
});
afterAll(() => ctx.close());

/** Announces version 2 (three chances per manual) the way the bases routes do: the locked version is superseded. */
async function announce(tx: Tx, tenant: TenantFixture) {
	const [current] = await tx
		.update(s.campaignRuleVersions)
		.set({ status: 'superseded' })
		.where(and(eq(s.campaignRuleVersions.campaignId, tenant.campaignId), eq(s.campaignRuleVersions.status, 'locked')))
		.returning();
	const [next] = await tx
		.insert(s.campaignRuleVersions)
		.values({
			organizationId: tenant.id,
			campaignId: tenant.campaignId,
			version: current!.version + 1,
			status: 'locked',
			bodyMarkdown: current!.bodyMarkdown,
			eligibility: current!.eligibility,
			entryRule: { mode: 'per_unit', entriesPerUnit: { [tenant.manualVariantId]: 3 }, maxEntriesPerIdentity: null },
			contentHash: current!.contentHash,
			lockedAt: new Date(),
			announcement: 'Cada manual suma tres chances.'
		})
		.returning();
	return { superseded: current!.id, announced: next!.id };
}

/**
 * Holds the campaign row lock, starts `checkout`, waits until it is blocked on that lock, announces new bases and
 * releases the lock; returns the checkout's response and the rule versions.
 */
async function checkoutWhileAnnouncing<T>(tenant: TenantFixture, checkout: () => Promise<T>) {
	let started: Promise<T> | undefined;
	const versions = await ctx.db.withTenant(tenant.id, async (tx) => {
		await tx.select({ id: s.campaigns.id }).from(s.campaigns).where(eq(s.campaigns.id, tenant.campaignId)).for('update');
		const [{ pid }] = (await tx.execute(sql`select pg_backend_pid() as pid`)) as unknown as [{ pid: number }];
		started = checkout();
		const deadline = Date.now() + 10_000;
		for (;;) {
			const waiting = await ctx.db.withPlatform((db) => db.execute(sql`select 1 from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))`));
			if ((waiting as unknown as unknown[]).length > 0) break;
			if (Date.now() > deadline) throw new Error('the checkout never waited for the campaign lock');
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
		return announce(tx, tenant);
	});
	return { response: await started!, ...versions };
}

const payer = (dni: string): ProviderPayer => ({ id: null, email: 'pagador@example.com', firstName: 'Pa', lastName: 'Gador', nameSource: null, phone: null, identification: { type: 'DNI', number: dni } });

describe('a checkout waiting for the campaign lock while new bases are announced (S4)', () => {
	it('a cart order pins the announced bases, reserves their chances and gets them when paid', async () => {
		const { response, announced } = await checkoutWhileAnnouncing(cart, () => ctx.app.inject({ method: 'POST', url: '/checkout/orders', headers: headers(cart), payload: checkoutBody(cart) }));
		expect(response.statusCode, response.body).toBe(201);
		const body = response.json() as { reference: string; accessCode: string; redirectUrl: string };
		const order = await orderByReference(ctx, cart, body.reference);
		expect({ ruleVersionId: order.ruleVersionId, reservedEntries: order.reservedEntries }).toEqual({ ruleVersionId: announced, reservedEntries: 6 });

		const payment = ctx.simulator.pay(checkoutIdOf(body.redirectUrl), 'approved');
		expect((await ctx.app.inject(webhookRequest(cart, payment.id))).statusCode).toBe(200);
		const status = (await ctx.app.inject({ method: 'POST', url: '/checkout/orders/status', headers: headers(cart), payload: { reference: body.reference, accessCode: body.accessCode } })).json();
		expect([status.status, status.entries.length]).toEqual(['paid', 6]);
	});

	it('a direct-link order does too', async () => {
		const { response, announced } = await checkoutWhileAnnouncing(direct, () => ctx.app.inject({ method: 'POST', url: '/checkout/direct-orders', headers: headers(direct) }));
		expect(response.statusCode, response.body).toBe(201);
		const body = response.json() as { reference: string; accessCode: string; redirectUrl: string };
		const [order] = await ctx.db.withTenant(direct.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.reference, body.reference)));
		expect({ ruleVersionId: order!.ruleVersionId, reservedEntries: order!.reservedEntries }).toEqual({ ruleVersionId: announced, reservedEntries: 3 });

		const payment = ctx.simulator.pay(checkoutIdOf(body.redirectUrl), 'approved', payer('36444555'));
		expect((await ctx.app.inject(webhookRequest(direct, payment.id))).statusCode).toBe(200);
		const status = (await ctx.app.inject({ method: 'POST', url: '/checkout/orders/status', headers: headers(direct), payload: { reference: body.reference, accessCode: body.accessCode } })).json();
		expect([status.status, status.entries.length]).toEqual(['paid', 3]);
	});
});
