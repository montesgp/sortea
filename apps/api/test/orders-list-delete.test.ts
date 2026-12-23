import { randomUUID } from 'node:crypto';
import { eq, orgRoles, schema as s } from '@sortea/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { adminHeaders, createTenant, createTestContext, headers, placeOrder, openCampaign, type TenantFixture, type TestContext } from './helpers';

/**
 * The orders list tells the owner which rows can be deleted (odd/tasks/owner-feedback-2026-11-27.md S1):
 * with `orders.manage` each row carries `deletable`, and an expired one that stays says why
 * (`deletionReason`, the same `deletionBlocker` rules as DELETE). Mercado Pago is asked only when deleting.
 */
let ctx: TestContext;
let tenant: TenantFixture;

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'orders-list-delete');
	await openCampaign(ctx, tenant);
	const auth = await adminHeaders(ctx, tenant);
	await ctx.app.inject({ method: 'PUT', url: '/admin/cms/blocks/links', headers: auth, payload: { content: { raffleCheckout: { mode: 'direct', variantId: tenant.manualVariantId } } } });
	const published = await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: auth });
	expect(published.statusCode, published.body).toBe(200);
});
afterAll(() => ctx.close());

async function orderId(reference: string) {
	const [order] = await ctx.db.withTenant(tenant.id, (tx) => tx.select({ id: s.orders.id }).from(s.orders).where(eq(s.orders.reference, reference)));
	return order!.id;
}

async function expire(id: string) {
	await ctx.db.withTenant(tenant.id, (tx) => tx.update(s.orders).set({ status: 'expired' }).where(eq(s.orders.id, id)));
}

async function directOrder() {
	const response = await ctx.app.inject({ method: 'POST', url: '/checkout/direct-orders', headers: headers(tenant) });
	expect(response.statusCode, response.body).toBe(201);
	const { reference } = response.json() as { reference: string };
	return { reference, id: await orderId(reference) };
}

type Row = { id: string; reference: string; status: string; deletable?: boolean; deletionReason?: string };

async function list(auth?: Record<string, string>, search = '') {
	return ctx.app.inject({ method: 'GET', url: `/admin/orders${search}`, headers: auth ?? (await adminHeaders(ctx, tenant)) });
}

async function addMember(role: (typeof orgRoles)[number]) {
	const userId = randomUUID();
	await ctx.db.withPlatform((db) => db.insert(s.organizationMembers).values({ organizationId: tenant.id, userId, email: `${role}-${userId.slice(0, 4)}@${tenant.host}`, role }));
	return adminHeaders(ctx, tenant, userId);
}

describe('deletable rows in the orders list (S1)', () => {
	let free: { id: string; reference: string };
	let withConsents: { id: string; reference: string };
	let pending: { id: string; reference: string };

	beforeAll(async () => {
		free = await directOrder();
		await expire(free.id);
		const cart = await placeOrder(ctx, tenant);
		withConsents = { reference: cart.reference, id: await orderId(cart.reference) };
		await expire(withConsents.id);
		pending = await directOrder();
	});

	it('the owner reads, per row, whether it can be deleted, and why an expired one stays', async () => {
		const response = await list();
		expect(response.statusCode, response.body).toBe(200);
		const rows = new Map((response.json().orders as Row[]).map((row) => [row.id, row]));
		expect(rows.get(free.id)).toMatchObject({ status: 'expired', deletable: true });
		expect(rows.get(free.id)).not.toHaveProperty('deletionReason');
		// Signed consents no longer keep an expired, never-paid cart order (odd/tasks/hotfix-2026-11-28.md S1).
		expect(rows.get(withConsents.id)).toMatchObject({ status: 'expired', deletable: true });
		expect(rows.get(withConsents.id)).not.toHaveProperty('deletionReason');
		// A row that is not expired is simply not deletable: no reason to read in the list.
		expect(rows.get(pending.id)).toMatchObject({ status: 'pending_payment', deletable: false });
		expect(rows.get(pending.id)).not.toHaveProperty('deletionReason');
	});

	it('keeps the same answer under a status filter', async () => {
		const response = await list(undefined, '?status=expired');
		const rows = response.json().orders as Row[];
		expect(rows.map((row) => [row.reference, row.deletable]).sort()).toEqual(
			[
				[free.reference, true],
				[withConsents.reference, true]
			].sort()
		);
	});

	it('admins without orders.manage get neither field', async () => {
		for (const role of orgRoles.filter((candidate) => candidate !== 'org_owner')) {
			const response = await list(await addMember(role));
			if (response.statusCode === 403) continue;
			expect(response.statusCode, role).toBe(200);
			for (const row of response.json().orders as Row[]) {
				expect(row, role).not.toHaveProperty('deletable');
				expect(row, role).not.toHaveProperty('deletionReason');
			}
		}
	});

	it('lists without asking Mercado Pago', async () => {
		const getOrder = vi.spyOn(ctx.simulator, 'getOrder');
		expect((await list()).statusCode).toBe(200);
		expect(getOrder).not.toHaveBeenCalled();
		getOrder.mockRestore();
	});
});
