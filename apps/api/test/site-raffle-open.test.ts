import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant, createTestContext, headers, openCampaign, type TenantFixture, type TestContext } from './helpers';

// odd/tasks/enlaces-via-sorteo.md S4: the public site says whether a campaign takes participations now,
// whatever the announcement bar shows, so /enlaces hides the raffle button and its badge without one.

let ctx: TestContext;
let tenant: TenantFixture;

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'raffle-open');
});
afterAll(() => ctx.close());

async function site() {
	const response = await ctx.app.inject({ method: 'GET', url: '/public/site', headers: headers(tenant) });
	expect(response.statusCode).toBe(200);
	return response.json() as { raffleOpen: unknown; closingCampaign: unknown };
}

describe('raffleOpen on the public site (S4)', () => {
	it('is false without a campaign taking participations, and names no campaign', async () => {
		expect(await site()).toMatchObject({ raffleOpen: false, closingCampaign: null });
	});

	it('is true while one takes participations, even with the announcement bar off', async () => {
		await openCampaign(ctx, tenant);
		expect(await site()).toMatchObject({ raffleOpen: true, closingCampaign: null });
	});

	it('is false again once it closes', async () => {
		const now = ctx.clock.now;
		ctx.clock.now = new Date('2027-01-01T00:00:00Z');
		try {
			expect((await site()).raffleOpen).toBe(false);
		} finally {
			ctx.clock.now = now;
		}
	});
});
