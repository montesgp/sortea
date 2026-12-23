import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MAX_CHANCES_PER_UNIT } from '@sortea/domain';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDatabase, schema as s, type DatabaseHandle } from '../src';
import { ClientPackRefusedError, loadClientPack, validateClientPack, type ClientPack, type ClientPackServices } from '../src/client-pack';

/**
 * `client:load --update --announce-rules --with-chances` (odd/tasks/raffle-upgrade-2026-12-23.md S2): the new
 * version of the bases of the open campaign takes the pack's chances per unit, mapped by product slug to the
 * organization's variants. Without `--with-chances` the chances in force stay exactly as they are.
 */
let handle: DatabaseHandle;
let client: postgres.Sql;

const services: ClientPackServices = {
	async ensureUser() {
		return { id: randomUUID(), created: true };
	},
	async uploadProductFile() {}
};

const announcement = 'Sumamos opciones de hasta 150 chances. Los premios, las fechas y las condiciones para participar no cambian.';

function samplePack(): ClientPack {
	const tag = randomUUID().slice(0, 8);
	return {
		slug: `chances-${tag}`,
		name: 'Taller de Prueba',
		orderPrefix: 'TP',
		hosts: [`chances-${tag}.test`],
		settings: {
			contact: { city: 'Rosario, Santa Fe' },
			social: {},
			delivery: { pickupEnabled: true, shippingEnabled: false, shippingFeeMinor: 0 },
			legal: { termsVersion: 'v1', privacyVersion: 'v1' }
		},
		theme: { defaultMode: 'light' },
		members: [],
		blocks: [],
		products: [
			{ slug: 'manual', name: 'Manual de prueba', description: 'Manual en PDF.', kind: 'digital', priceMinor: 550_000, sku: 'TP-MANUAL', asset: true },
			{
				slug: 'remera',
				name: 'Remera',
				description: 'Remera de algodón.',
				kind: 'physical',
				priceMinor: 1_500_000,
				sku: 'TP-REMERA-S',
				variants: [
					{ sku: 'TP-REMERA-S', name: 'Talle S', stock: 3 },
					{ sku: 'TP-REMERA-M', name: 'Talle M', stock: 3 }
				]
			}
		],
		campaign: {
			slug: 'demo',
			title: 'Campaña de prueba',
			subtitle: 'Campaña de prueba',
			summary: 'Una campaña para probar el cargador.',
			timezone: 'America/Argentina/Buenos_Aires',
			opensAt: '2026-10-20T12:00:00-03:00',
			closesAt: '2027-01-09T20:00:00-03:00',
			drawAt: '2027-01-09T21:00:00-03:00',
			isDemo: false,
			seo: { title: 'Campaña de prueba', description: 'Campaña de prueba.' },
			rulesMarkdown: '# Bases de prueba\n\nEl manual da 1 chance y la remera 3 chances.',
			rulesAnnouncement: announcement,
			eligibility: { minAge: 18, residency: 'República Argentina', excluded: [] },
			chancesPerUnit: { manual: 1, remera: 3 },
			prizes: [{ kind: 'product', title: 'Un service', declaredValueMinor: 5_000_000, quantity: 1, alternatesCount: 0, mechanism: 'app' }],
			faqs: []
		}
	};
}

/** The pack with new bases and new chances, and a product added to the catalog first. */
function nextPack(pack: ClientPack, chancesPerUnit: Record<string, number> = { manual: 2, remera: 6, pack: 150 }): ClientPack {
	return {
		...pack,
		products: [...pack.products, { slug: 'pack', name: 'Pack', description: 'Incluye: Manual de prueba y Remera.', kind: 'digital', priceMinor: 9_000_000, sku: 'TP-PACK', asset: true }],
		campaign: { ...pack.campaign!, rulesMarkdown: '# Bases de prueba\n\nEl manual da 2 chances, la remera 6 y el pack 150.', chancesPerUnit }
	};
}

const tables = ['products', 'product_variants', 'campaigns', 'campaign_rule_versions', 'draw_events', 'orders', 'audit_events'] as const;

async function snapshot(organizationId: string) {
	const result: Record<string, unknown[]> = {};
	for (const table of tables) result[table] = await client.unsafe(`select * from app.${table} t where organization_id = $1 order by t::text`, [organizationId]);
	return result;
}

async function refusal(promise: Promise<unknown>): Promise<string> {
	const error = await promise.then(
		() => null,
		(caught: unknown) => caught
	);
	expect(error).toBeInstanceOf(ClientPackRefusedError);
	return (error as Error).message;
}

/** Opens the pack campaign with a cap per identity, and adds the pack's new product to the catalog. */
async function openWithCatalog(pack: ClientPack): Promise<{ organizationId: string; campaignId: string; variants: Record<string, string> }> {
	const { organizationId } = await loadClientPack(handle, pack, services);
	const [campaign] = await client<{ id: string }[]>`update app.campaigns set status = 'open' where organization_id = ${organizationId} and slug = 'demo' returning id`;
	await client`update app.campaign_rule_versions set status = 'locked', locked_at = now(), entry_rule = jsonb_set(entry_rule, '{maxEntriesPerIdentity}', '40') where campaign_id = ${campaign!.id}`;
	await loadClientPack(handle, nextPack(pack), services, { update: true, catalog: true });
	const rows = await client<{ sku: string; id: string }[]>`select sku, id from app.product_variants where organization_id = ${organizationId}`;
	return { organizationId, campaignId: campaign!.id, variants: Object.fromEntries(rows.map((row) => [row.sku, row.id])) };
}

const ruleVersions = (campaignId: string) =>
	client`select version, status, body_markdown, eligibility, entry_rule, announcement, approved_by from app.campaign_rule_versions where campaign_id = ${campaignId} order by version`;

beforeAll(() => {
	handle = createDatabase(inject('databaseUrl'), { max: 2 });
	client = postgres(inject('databaseUrl'), { max: 1, onnotice: () => {} });
});

afterAll(async () => {
	await client.end();
	await handle.close();
});

describe('loadClientPack with announceRules and withChances', () => {
	const now = new Date('2026-12-23T18:00:00.000Z');

	it('locks the new bases with the pack chances on every variant of each product, keeping the cap per identity, and announces them', async () => {
		const pack = samplePack();
		const { organizationId, campaignId, variants } = await openWithCatalog(pack);
		const [v1] = await ruleVersions(campaignId);
		const next = nextPack(pack);

		const result = await loadClientPack(handle, next, services, { update: true, announceRules: true, withChances: true, now: () => now });

		expect(result).toMatchObject({ outcome: 'updated', changes: ['bases demo version 2'], rules: { campaign: 'demo', outcome: 'announced', version: 2 } });
		expect(await ruleVersions(campaignId)).toEqual([
			{ ...v1, status: 'superseded' },
			{
				version: 2,
				status: 'locked',
				body_markdown: next.campaign!.rulesMarkdown,
				eligibility: v1!.eligibility,
				entry_rule: { mode: 'per_unit', entriesPerUnit: { [variants['TP-MANUAL']!]: 2, [variants['TP-REMERA-S']!]: 6, [variants['TP-REMERA-M']!]: 6, [variants['TP-PACK']!]: 150 }, maxEntriesPerIdentity: 40 },
				announcement,
				approved_by: null
			}
		]);
		expect(await client`select kind, title, detail from app.draw_events where campaign_id = ${campaignId}`).toEqual([{ kind: 'rules_updated', title: 'Nueva versión 2 de las bases', detail: announcement }]);
		expect(await client`select actor_type, action, target_id, metadata from app.audit_events where organization_id = ${organizationId} and action like 'campaign.%'`).toEqual([
			{ actor_type: 'system', action: 'campaign.rules_new_version', target_id: campaignId, metadata: { pack: pack.slug, version: 2, previousVersion: 1 } }
		]);
	});

	it('keeps the chances in force of a variant the pack does not list, so the other products do not change', async () => {
		const pack = samplePack();
		const { campaignId, variants } = await openWithCatalog(pack);

		await loadClientPack(handle, nextPack(pack, { manual: 2, pack: 150 }), services, { update: true, announceRules: true, withChances: true, now: () => now });

		const [, v2] = await ruleVersions(campaignId);
		expect(v2!.entry_rule).toEqual({
			mode: 'per_unit',
			entriesPerUnit: { [variants['TP-MANUAL']!]: 2, [variants['TP-REMERA-S']!]: 3, [variants['TP-REMERA-M']!]: 3, [variants['TP-PACK']!]: 150 },
			maxEntriesPerIdentity: 40
		});
	});

	it('without withChances keeps the chances in force exactly, whatever the pack says', async () => {
		const pack = samplePack();
		const { campaignId } = await openWithCatalog(pack);
		const [v1] = await ruleVersions(campaignId);

		const result = await loadClientPack(handle, nextPack(pack), services, { update: true, announceRules: true, now: () => now });

		expect(result.rules).toEqual({ campaign: 'demo', outcome: 'announced', version: 2 });
		const [, v2] = await ruleVersions(campaignId);
		expect(JSON.stringify(v2!.entry_rule)).toBe(JSON.stringify(v1!.entry_rule));
		expect(Object.values((v2!.entry_rule as { entriesPerUnit: Record<string, number> }).entriesPerUnit).sort()).toEqual([1, 3, 3]);
	});

	it('announces new chances under the same text, and says nothing changed when the text and the chances are the ones in force', async () => {
		const pack = samplePack();
		const { organizationId, campaignId } = await openWithCatalog(pack);
		const sameText = { ...nextPack(pack), campaign: { ...nextPack(pack).campaign!, rulesMarkdown: pack.campaign!.rulesMarkdown } };

		expect((await loadClientPack(handle, sameText, services, { update: true, announceRules: true, now: () => now })).rules).toEqual({ campaign: 'demo', outcome: 'unchanged', version: 1 });
		expect((await loadClientPack(handle, sameText, services, { update: true, announceRules: true, withChances: true, now: () => now })).rules).toEqual({ campaign: 'demo', outcome: 'announced', version: 2 });
		const before = await snapshot(organizationId);
		const again = await loadClientPack(handle, sameText, services, { update: true, announceRules: true, withChances: true, now: () => now });
		expect(again).toMatchObject({ changes: [], rules: { campaign: 'demo', outcome: 'unchanged', version: 2 } });
		expect(await snapshot(organizationId)).toEqual(before);
		expect(await ruleVersions(campaignId)).toHaveLength(2);
	});

	it(`refuses a product the organization does not have, or chances outside 1 to ${MAX_CHANCES_PER_UNIT}, changing nothing`, async () => {
		const pack = samplePack();
		const { organizationId } = await openWithCatalog(pack);
		const before = await snapshot(organizationId);
		const load = (chancesPerUnit: Record<string, number>, extra: Partial<ClientPack> = {}) =>
			loadClientPack(handle, { ...nextPack(pack, chancesPerUnit), ...extra }, services, { update: true, announceRules: true, withChances: true, now: () => now });

		// A product of the pack that was never loaded into the catalog.
		const withCourse = { products: [...nextPack(pack).products, { slug: 'curso', name: 'Curso', description: 'Video.', kind: 'digital' as const, priceMinor: 100_000, sku: 'TP-CURSO' }] };
		expect(await refusal(load({ manual: 2, remera: 6, pack: 150, curso: 5 }, withCourse))).toBe(
			'campaign.chancesPerUnit: curso is not a product of this organization yet; load the catalog first (--update --catalog). Nothing changed.'
		);
		// Outside 1 to 150 or not whole the pack itself is invalid, as for any load.
		expect(await refusal(load({ manual: 2, remera: 6, pack: 151 }))).toContain(`campaign.chancesPerUnit: pack must be a whole number from 1 to ${MAX_CHANCES_PER_UNIT}`);
		expect(await refusal(load({ manual: 0, remera: 6, pack: 150 }))).toContain(`campaign.chancesPerUnit: manual must be a whole number from 1 to ${MAX_CHANCES_PER_UNIT}`);
		expect(await refusal(load({ manual: 2, remera: 6, pack: 2.5 }))).toContain(`campaign.chancesPerUnit: pack must be a whole number from 1 to ${MAX_CHANCES_PER_UNIT}`);
		expect(await snapshot(organizationId)).toEqual(before);
	});

	it(`refuses, like any pack, a first campaign whose chances go above ${MAX_CHANCES_PER_UNIT}`, () => {
		const pack = samplePack();
		const over = { ...pack, campaign: { ...pack.campaign!, chancesPerUnit: { manual: MAX_CHANCES_PER_UNIT + 1, remera: 3 } } };
		expect(validateClientPack(over)).toEqual([`campaign.chancesPerUnit: manual must be a whole number from 1 to ${MAX_CHANCES_PER_UNIT}`]);
		const top = { ...pack, campaign: { ...pack.campaign!, chancesPerUnit: { manual: MAX_CHANCES_PER_UNIT, remera: 3 } } };
		expect(validateClientPack(top)).toEqual([]);
	});

	it('keeps the guard: refuses while an order waits for payment under the bases in force, changing nothing', async () => {
		const pack = samplePack();
		const { organizationId, campaignId } = await openWithCatalog(pack);
		const [rule] = await client<{ id: string }[]>`select id from app.campaign_rule_versions where campaign_id = ${campaignId}`;
		const expiresAt = new Date(now.getTime() + 10 * 60_000);
		await handle.withPlatform((db) =>
			db.insert(s.orders).values({
				organizationId,
				reference: `TP-${randomUUID().slice(0, 8)}`,
				accessCodeHash: 'x',
				origin: 'direct_link',
				campaignId,
				ruleVersionId: rule!.id,
				currency: 'ARS',
				subtotalMinor: 550_000,
				deliveryFeeMinor: 0,
				totalMinor: 550_000,
				deliveryMethod: 'digital',
				pricingSnapshot: { lines: [], subtotalMinor: 550_000, deliveryFeeMinor: 0, totalMinor: 550_000, currency: 'ARS', pricedAt: '' },
				paymentProvider: 'mercadopago',
				expiresAt
			})
		);
		const before = await snapshot(organizationId);
		expect(await refusal(loadClientPack(handle, nextPack(pack), services, { update: true, announceRules: true, withChances: true, now: () => now }))).toBe(
			`campaign demo: 1 order is waiting for payment under bases version 1, until ${expiresAt.toISOString()}; run it again after that, so nobody paying now loses their chances. Nothing changed.`
		);
		expect(await snapshot(organizationId)).toEqual(before);
	});

	it('takes withChances only together with announceRules', async () => {
		const pack = samplePack();
		await loadClientPack(handle, pack, services);
		expect(await refusal(loadClientPack(handle, pack, services, { update: true, withChances: true }))).toBe('--with-chances publishes the chances with new bases; pass it with --announce-rules.');
	});
});

// Every private client pack present (odd/tasks/raffle-upgrade-2026-12-23.md S2): its bases promise that the price per
// chance falls as the price rises, and one unit gives at most MAX_CHANCES_PER_UNIT. Client packs never leave the private
// repository, so this test names none (AGENTS.md).
const clientsDir = resolve(import.meta.dirname, '../../../clients');
const clientPacks = existsSync(clientsDir)
	? readdirSync(clientsDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && existsSync(resolve(clientsDir, entry.name, 'pack.ts')))
			.map((entry) => resolve(clientsDir, entry.name, 'pack.ts'))
	: [];

describe.skipIf(clientPacks.length === 0)('private client packs', () => {
	it.each(clientPacks)('%s gives progressive chances, at most the cap per unit', async (path) => {
		const { pack } = (await import(pathToFileURL(path).href)) as { pack: ClientPack };
		if (!pack.campaign) return;
		const options = Object.entries(pack.campaign.chancesPerUnit)
			.map(([slug, chances]) => ({ slug, chances, priceMinor: pack.products.find((product) => product.slug === slug)!.priceMinor }))
			.sort((a, b) => a.priceMinor - b.priceMinor);
		for (const option of options) expect(option.chances, option.slug).toBeLessThanOrEqual(MAX_CHANCES_PER_UNIT);
		for (const [index, option] of options.slice(1).entries()) {
			const cheaper = options[index]!;
			expect(option.priceMinor, `${option.slug} costs more than ${cheaper.slug}`).toBeGreaterThan(cheaper.priceMinor);
			// option.price / option.chances < cheaper.price / cheaper.chances, as integers.
			expect(option.priceMinor * cheaper.chances, `${option.slug} is cheaper per chance than ${cheaper.slug}`).toBeLessThan(cheaper.priceMinor * option.chances);
		}
	});
});
