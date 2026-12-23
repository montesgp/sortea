import { randomUUID } from 'node:crypto';
import { eq, schema as s } from '@sortea/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { adminHeaders, createTenant, createTestContext, placeOrder, type TenantFixture, type TestContext } from './helpers';

/**
 * Setting the buyer name needs `orders.pii` besides `orders.manage` (odd/tasks/order-buyer-data.md S3):
 * whoever writes a name sees it. Only the owner holds `orders.manage` today, and the owner holds
 * `orders.pii`, so this file gives the auditor (who has no `orders.pii`) `orders.manage` to prove it.
 */
vi.mock('../src/lib/rbac', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/lib/rbac')>();
	const extra = (role: string) => role === 'auditor';
	return {
		...actual,
		can: (role: Parameters<typeof actual.can>[0], permission: Parameters<typeof actual.can>[1]) => actual.can(role, permission) || (extra(role) && permission === 'orders.manage'),
		permissionsFor: (role: Parameters<typeof actual.permissionsFor>[0]) => (extra(role) ? [...actual.permissionsFor(role), 'orders.manage'] : actual.permissionsFor(role))
	};
});

let ctx: TestContext;
let tenant: TenantFixture;

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'order-manage-pii');
});
afterAll(() => ctx.close());

describe('setting the buyer name without orders.pii', () => {
	it('is refused with 403 and changes nothing', async () => {
		const placed = await placeOrder(ctx, tenant);
		const [order] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.reference, placed.reference)));
		const userId = randomUUID();
		await ctx.db.withPlatform((db) => db.insert(s.organizationMembers).values({ organizationId: tenant.id, userId, email: `auditor-${userId.slice(0, 4)}@${tenant.host}`, role: 'auditor' }));
		const response = await ctx.app.inject({
			method: 'PATCH',
			url: `/admin/orders/${order!.id}/buyer-name`,
			headers: await adminHeaders(ctx, tenant, userId),
			payload: { firstName: 'Otra', lastName: 'Persona' }
		});
		expect(response.statusCode).toBe(403);
		// The same user does hold orders.manage here: deleting goes past the permission to the order's own rules.
		const deletion = await ctx.app.inject({ method: 'DELETE', url: `/admin/orders/${order!.id}`, headers: await adminHeaders(ctx, tenant, userId) });
		expect(deletion.statusCode).toBe(409);
		const [after] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.id, order!.id)));
		expect(after!.buyer).toEqual(order!.buyer);
	});
});
