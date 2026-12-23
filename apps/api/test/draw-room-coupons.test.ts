import { randomUUID } from 'node:crypto';
import { count, eq, schema as s } from '@sortea/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminHeaders, createTenant, createTestContext, headers, openCampaign, placeOrder, webhookRequest, type TenantFixture, type TestContext } from './helpers';

/**
 * odd/tasks/raffle-upgrade-2026-12-23.md T4 (S5), ADR 0026 §7 (amendment 2026-12-23): the
 * draw room's "Mezclar" shows the coupons in play passing through an urn. Its data is read
 * only: every eligible coupon of the campaign that holds no award, with the abbreviated
 * name the reel and the bases show ("Ju*** P."), once the round's manifest is published.
 * Never a full name, document, email or phone; never another organization's coupons.
 */
let ctx: TestContext;

interface CouponsView {
	campaign: { id: string; round: number; entryDigits: number };
	candidateCount: number;
	names: string[];
	coupons: [number, number][];
}

/** Three buyers, two coupons each: 0000-0001, 0002-0003, 0004-0005. */
const buyers = [
	{ documentNumber: '30.111.222', firstName: 'Juana', lastName: 'Pérez', email: 'juana.perez@example.com', phone: '+54 9 11 5555-0001' },
	{ documentNumber: '30.333.444', firstName: 'Martín', lastName: 'Gómez', email: 'martin.gomez@example.com', phone: '+54 9 11 5555-0002' },
	{ documentNumber: '30.555.666', firstName: 'Lucía', lastName: 'Ñáñez', email: 'lucia.nanez@example.com', phone: '+54 9 11 5555-0003' }
];

function expectNoPersonalData(body: string) {
	for (const buyer of buyers) {
		for (const value of [buyer.documentNumber, buyer.email, buyer.phone, buyer.lastName, buyer.firstName, 'Cafayate']) expect(body, value).not.toContain(value);
	}
}

async function setPrize(target: TenantFixture, kind: string, patch: Record<string, unknown>) {
	const auth = await adminHeaders(ctx, target);
	const { prizes } = (await ctx.app.inject({ method: 'GET', url: `/admin/campaigns/${target.campaignId}/prizes`, headers: auth })).json() as { prizes: { id: string; kind: string }[] };
	const response = await ctx.app.inject({ method: 'PATCH', url: `/admin/prizes/${prizes.find((prize) => prize.kind === kind)!.id}`, headers: auth, payload: patch });
	expect(response.statusCode, response.body).toBe(200);
	return prizes.find((prize) => prize.kind === kind)!.id;
}

/** The moto drawn in the app; open with the three buyers' coupons, not closed yet. */
async function urnTenant(label: string) {
	const target = await createTenant(ctx, label);
	ctx.clock.now = new Date('2026-10-25T15:00:00Z');
	const moto = await setPrize(target, 'vehicle', { alternatesCount: 0, position: 1, mechanism: 'app' });
	await setPrize(target, 'cash', { quantity: 1, alternatesCount: 0, position: 2, mechanism: 'app' });
	await openCampaign(ctx, target);
	for (const [index, buyer] of buyers.entries()) {
		ctx.clock.now = new Date(ctx.clock.now.getTime() + 60_000);
		const order = await placeOrder(ctx, target, {
			buyer: { documentType: 'DNI', ...buyer, province: 'Salta', city: index === 0 ? 'Cafayate' : 'Salta' },
			consents: { terms: true, privacy: true, marketingEmail: false, adultDeclaration: true }
		});
		const payment = ctx.simulator.pay(order.checkoutId, 'approved');
		expect((await ctx.app.inject(webhookRequest(target, payment.id))).statusCode).toBe(200);
	}
	return { target, moto };
}

async function as(target: TenantFixture, userId: string, method: 'GET' | 'POST', url: string) {
	return ctx.app.inject({ method, url, headers: await adminHeaders(ctx, target, userId) });
}

async function member(target: TenantFixture, role: 'draw_host' | 'auditor' | 'support_agent') {
	const userId = randomUUID();
	await ctx.db.withPlatform((db) => db.insert(s.organizationMembers).values({ organizationId: target.id, userId, email: `${role}-${userId.slice(0, 6)}@${target.host}`, role }));
	return userId;
}

/** Everything the urn must leave alone: it reads, never writes. */
async function footprint(target: TenantFixture) {
	return ctx.db.withTenant(target.id, async (tx) => {
		const [[awards], [commits], [events], [audits], [entries]] = await Promise.all([
			tx.select({ value: count() }).from(s.prizeAwards),
			tx.select({ value: count() }).from(s.appPrizeDraws),
			tx.select({ value: count() }).from(s.drawEvents),
			tx.select({ value: count() }).from(s.auditEvents),
			tx.select({ value: count() }).from(s.participationEntries)
		]);
		return { awards: awards!.value, commits: commits!.value, events: events!.value, audits: audits!.value, entries: entries!.value };
	});
}

const couponsUrl = (target: TenantFixture) => `/admin/campaigns/${target.campaignId}/app-draw/coupons`;

beforeAll(async () => {
	ctx = await createTestContext();
});
afterAll(() => ctx.close());

describe('the coupons in play for the urn (S5)', () => {
	let tenant: TenantFixture;
	let other: TenantFixture;
	let moto: string;
	let hostId: string;

	beforeAll(async () => {
		({ target: other } = await urnTenant('urn-other'));
		({ target: tenant, moto } = await urnTenant('urn'));
		hostId = await member(tenant, 'draw_host');
	});

	it('gives nothing before the round manifest is published, writing nothing', async () => {
		const before = await footprint(tenant);
		const response = await as(tenant, hostId, 'GET', couponsUrl(tenant));
		expect(response.statusCode, response.body).toBe(409);
		expect(response.json().error).toEqual({ code: 'manifest_required', message: 'Falta el manifiesto publicado' });
		expect(await footprint(tenant)).toEqual(before);
	});

	it('lists every eligible coupon with its abbreviated name once the manifest is published, compactly and with no personal data', async () => {
		ctx.clock.now = new Date('2026-11-29T01:00:00Z');
		expect((await as(tenant, tenant.ownerId, 'POST', `/admin/campaigns/${tenant.campaignId}/close`)).statusCode).toBe(200);
		const before = await footprint(tenant);
		const response = await as(tenant, hostId, 'GET', couponsUrl(tenant));
		expect(response.statusCode, response.body).toBe(200);
		expect(response.json()).toEqual({
			campaign: { id: tenant.campaignId, round: 1, entryDigits: 4 },
			candidateCount: 6,
			names: ['Ju*** P.', 'Ma*** G.', 'Lu*** Ñ.'],
			coupons: [
				[0, 0],
				[1, 0],
				[2, 1],
				[3, 1],
				[4, 2],
				[5, 2]
			]
		} satisfies CouponsView);
		expectNoPersonalData(response.body);
		expect(await footprint(tenant)).toEqual(before);
	});

	it('leaves out void coupons and coupons that already won', async () => {
		const moved = await ctx.app.inject({ method: 'POST', url: `/admin/campaigns/${tenant.campaignId}/transition`, headers: await adminHeaders(ctx, tenant, tenant.ownerId), payload: { to: 'awarding' } });
		expect(moved.statusCode, moved.body).toBe(200);
		ctx.clock.now = new Date('2026-11-30T12:00:00.500Z');
		// A refund after the close voids coupon 0005.
		await ctx.db.withTenant(tenant.id, (tx) => tx.update(s.participationEntries).set({ status: 'void' }).where(eq(s.participationEntries.entryNumber, 5)));
		const drawn = await as(tenant, hostId, 'POST', `/admin/campaigns/${tenant.campaignId}/app-draw/prizes/${moto}`);
		expect(drawn.statusCode, drawn.body).toBe(201);
		const winner = Number((drawn.json() as { picks: { entryNumber: string }[] }).picks[0]!.entryNumber);

		const response = await as(tenant, hostId, 'GET', couponsUrl(tenant));
		expect(response.statusCode, response.body).toBe(200);
		const view = response.json() as CouponsView;
		const numbers = view.coupons.map(([entryNumber]) => entryNumber);
		expect(numbers).toEqual([0, 1, 2, 3, 4].filter((entryNumber) => entryNumber !== winner));
		expect(view.candidateCount).toBe(4);
		for (const [, name] of view.coupons) expect(view.names[name]).toMatch(/^\S\S\*\*\* \S\.$/);
	});

	it('is read with the draw room permission: operators and draw hosts, never an auditor or support agent', async () => {
		expect((await as(tenant, tenant.operatorId, 'GET', couponsUrl(tenant))).statusCode).toBe(200);
		expect((await as(tenant, tenant.ownerId, 'GET', couponsUrl(tenant))).statusCode).toBe(200);
		for (const role of ['auditor', 'support_agent'] as const) {
			const response = await as(tenant, await member(tenant, role), 'GET', couponsUrl(tenant));
			expect(response.statusCode, role).toBe(403);
			expectNoPersonalData(response.body);
		}
		const anonymous = await ctx.app.inject({ method: 'GET', url: couponsUrl(tenant), headers: headers(tenant) });
		expect(anonymous.statusCode).toBe(401);
	});

	it("never reaches another organization's campaign", async () => {
		const response = await as(tenant, hostId, 'GET', couponsUrl(other));
		expect(response.statusCode).toBe(404);
		expect(response.json().error.code).toBe('not_found');
		// The other organization's own draw host cannot read this one either.
		const otherHost = await member(other, 'draw_host');
		const foreign = await ctx.app.inject({ method: 'GET', url: couponsUrl(tenant), headers: await adminHeaders(ctx, other, otherHost) });
		expect(foreign.statusCode).toBe(404);
		expectNoPersonalData(foreign.body);
	});
});
