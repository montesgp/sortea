import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDatabase, schema as s, type DatabaseHandle } from '../src';
import { ClientPackRefusedError, loadClientPack, type ClientPack, type ClientPackServices } from '../src/client-pack';

/**
 * `client:load --update --legal-only` and `--announce-rules` (odd/tasks/direct-raffle-checkout.md S26, T12):
 * only the legal texts, and the bases as a new announced version, never anything the admin edits.
 */
let handle: DatabaseHandle;
let client: postgres.Sql;

const services: ClientPackServices = {
	async ensureUser() {
		return { id: randomUUID(), created: true };
	},
	async uploadProductFile() {}
};

const announcement = 'Actualizamos las bases: las personas ganadoras se publican con su nombre y su apellido. Lo demás no cambia.';

function samplePack(): ClientPack {
	const tag = randomUUID().slice(0, 8);
	return {
		slug: `legal-${tag}`,
		name: 'Taller de Prueba',
		orderPrefix: 'TP',
		hosts: [`legal-${tag}.test`],
		settings: {
			contact: { city: 'Rosario, Santa Fe', whatsapp: '5491123456789' },
			social: {},
			delivery: { pickupEnabled: true, shippingEnabled: false, shippingFeeMinor: 0 },
			legal: { termsVersion: 'v1', privacyVersion: 'v1' }
		},
		theme: { defaultMode: 'light' },
		members: [],
		blocks: [
			{ key: 'home', content: { heroTitle: 'Bienvenidos', heroLead: 'Un taller de prueba para el cargador.' } },
			{ key: 'legal.terms', content: { version: 'v1', sections: [{ title: 'Ganadores', body: 'Se publican tu nombre, tu apellido y tu ciudad.' }] } },
			{ key: 'legal.privacy', content: { version: 'v1', sections: [{ title: 'Ganadores', body: 'Publicamos tu nombre, tu apellido y tu ciudad.' }] } }
		],
		products: [{ slug: 'manual', name: 'Manual de prueba', description: 'Manual en PDF para probar el cargador.', kind: 'digital', priceMinor: 550_000, sku: 'TP-MANUAL', asset: true }],
		siteFaqs: [{ question: '¿Hacen envíos?', answer: 'No, solo retiro en el taller.' }],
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
			rulesMarkdown: '# Bases de prueba\n\nSe publican el nombre, el apellido y la ciudad de la persona ganadora.',
			rulesAnnouncement: announcement,
			eligibility: { minAge: 18, residency: 'República Argentina', excluded: ['Personal del taller'] },
			chancesPerUnit: { manual: 1 },
			prizes: [{ kind: 'cash', title: '$50.000 en efectivo', declaredValueMinor: 5_000_000, quantity: 1, alternatesCount: 0, mechanism: 'app' }],
			faqs: [{ question: '¿Cómo participo?', answer: 'Comprando un producto que da chances.' }]
		}
	};
}

/** The same pack with every part an admin edits changed, and the bases without the city. */
function nextPack(pack: ClientPack): ClientPack {
	return {
		...pack,
		name: 'Nombre que no se publica',
		settings: { ...pack.settings, contact: { city: 'Córdoba, Córdoba' }, legal: { termsVersion: 'v2', privacyVersion: 'v2' } },
		theme: { defaultMode: 'dark' },
		blocks: [
			{ key: 'home', content: { heroTitle: 'Título del pack', heroLead: 'Otro texto.' } },
			{ key: 'legal.terms', content: { version: 'v2', sections: [{ title: 'Ganadores', body: 'Se publican tu nombre y tu apellido; nunca tu ciudad.' }] } },
			{ key: 'legal.privacy', content: { version: 'v2', sections: [{ title: 'Ganadores', body: 'Publicamos tu nombre y tu apellido; nunca tu ciudad.' }] } }
		],
		siteFaqs: [{ question: '¿Hacen envíos?', answer: 'Sí, a todo el país.' }],
		campaign: { ...pack.campaign!, title: 'Título que no se publica', rulesMarkdown: '# Bases de prueba\n\nSe publican el nombre y el apellido de la persona ganadora.' }
	};
}

const tables = [
	'organization_domains',
	'organization_themes',
	'cms_blocks',
	'cms_block_revisions',
	'products',
	'product_variants',
	'campaigns',
	'campaign_approvals',
	'campaign_rule_versions',
	'prizes',
	'campaign_faqs',
	'draw_events',
	'orders',
	'audit_events'
] as const;

async function snapshot(organizationId: string) {
	const result: Record<string, unknown[]> = {};
	for (const table of tables) result[table] = await client.unsafe(`select * from app.${table} t where organization_id = $1 order by t::text`, [organizationId]);
	const [organization] = await client`select * from app.organizations where id = ${organizationId}`;
	return { organization, tables: result };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
	const error = await promise.then(
		() => null,
		(caught: unknown) => caught
	);
	expect(error).toBeInstanceOf(ClientPackRefusedError);
	return (error as Error).message;
}

/** What an admin does after the load: edits the home block, the contact and opens the campaign with a cap and an exclusion. */
async function adminEdits(organizationId: string) {
	await client`update app.cms_blocks set content = jsonb_set(content, '{heroTitle}', '"Editado en el admin"'), version = version + 1 where organization_id = ${organizationId} and key = 'home'`;
	await client`update app.organizations set settings = jsonb_set(settings, '{contact,city}', '"Arrecifes, Buenos Aires"') where id = ${organizationId}`;
}

async function openCampaign(organizationId: string, status = 'open') {
	const [campaign] = await client<{ id: string }[]>`update app.campaigns set status = ${status} where organization_id = ${organizationId} and slug = 'demo' returning id`;
	const [rule] = await client<{ id: string }[]>`
		update app.campaign_rule_versions set status = 'locked', locked_at = now(),
			entry_rule = jsonb_set(entry_rule, '{maxEntriesPerIdentity}', '40'),
			eligibility = jsonb_set(eligibility, '{excluded}', '["Personal del taller", "Familiares directos"]')
		where campaign_id = ${campaign!.id} returning id`;
	return { campaignId: campaign!.id, ruleId: rule!.id };
}

async function pendingOrder(organizationId: string, campaignId: string, ruleVersionId: string, expiresAt: Date, status: 'pending_payment' | 'payment_failed' = 'pending_payment') {
	await handle.withPlatform(async (db) => {
		const [contact] = await db.insert(s.contacts).values({ organizationId, firstName: 'Ana', lastName: 'Paga', email: null }).returning({ id: s.contacts.id });
		await db.insert(s.orders).values({
			organizationId,
			reference: `TP-${randomUUID().slice(0, 8)}`,
			accessCodeHash: 'x',
			contactId: contact!.id,
			buyer: { firstName: 'Ana', lastName: 'Paga', email: null, phone: null },
			campaignId,
			ruleVersionId,
			currency: 'ARS',
			subtotalMinor: 550_000,
			deliveryFeeMinor: 0,
			totalMinor: 550_000,
			deliveryMethod: 'digital',
			pricingSnapshot: { lines: [], subtotalMinor: 550_000, deliveryFeeMinor: 0, totalMinor: 550_000, currency: 'ARS', pricedAt: '' },
			paymentProvider: 'mercadopago',
			status,
			expiresAt
		});
	});
}

const ruleVersions = (campaignId: string) =>
	client`select version, status, body_markdown, eligibility, entry_rule, content_hash, announcement, locked_at, approved_by from app.campaign_rule_versions where campaign_id = ${campaignId} order by version`;

beforeAll(() => {
	handle = createDatabase(inject('databaseUrl'), { max: 2 });
	client = postgres(inject('databaseUrl'), { max: 1, onnotice: () => {} });
});

afterAll(async () => {
	await client.end();
	await handle.close();
});

describe('loadClientPack with update and legalOnly', () => {
	it('publishes only the legal texts and their versions, leaving the name, the other settings, the theme, the other blocks and the FAQs as the admin left them', async () => {
		const pack = samplePack();
		const { organizationId } = await loadClientPack(handle, pack, services);
		await adminEdits(organizationId);
		const before = await snapshot(organizationId);

		const result = await loadClientPack(handle, nextPack(pack), services, { update: true, legalOnly: true });

		expect(result).toMatchObject({ outcome: 'updated', changes: ['settings legal', 'block legal.terms', 'block legal.privacy'] });
		const after = await snapshot(organizationId);
		const organization = after.organization as { name: string; settings: Record<string, unknown> };
		expect(organization.name).toBe('Taller de Prueba');
		expect(organization.settings).toEqual({ ...(before.organization as { settings: Record<string, unknown> }).settings, legal: { termsVersion: 'v2', privacyVersion: 'v2' } });
		expect((organization.settings.contact as { city: string }).city).toBe('Arrecifes, Buenos Aires');
		const blocks = await client`select key, version, content->>'heroTitle' as hero, content->>'version' as legal from app.cms_blocks where organization_id = ${organizationId} order by key`;
		expect(blocks).toEqual([
			{ key: 'home', version: 2, hero: 'Editado en el admin', legal: null },
			{ key: 'legal.privacy', version: 2, hero: null, legal: 'v2' },
			{ key: 'legal.terms', version: 2, hero: null, legal: 'v2' }
		]);
		const revisions = await client`select key, version, content->>'version' as legal from app.cms_block_revisions where organization_id = ${organizationId} and key like 'legal.%' order by key, version`;
		expect(revisions).toEqual([
			{ key: 'legal.privacy', version: 1, legal: 'v1' },
			{ key: 'legal.privacy', version: 2, legal: 'v2' },
			{ key: 'legal.terms', version: 1, legal: 'v1' },
			{ key: 'legal.terms', version: 2, legal: 'v2' }
		]);
		for (const table of ['organization_domains', 'organization_themes', 'products', 'product_variants', 'campaigns', 'campaign_rule_versions', 'prizes', 'campaign_faqs', 'draw_events'] as const) {
			expect(after.tables[table], table).toEqual(before.tables[table]);
		}
		const [audit] = await client`select actor_type, metadata from app.audit_events where organization_id = ${organizationId} and action = 'organization.pack_updated'`;
		expect(audit).toEqual({ actor_type: 'system', metadata: { pack: pack.slug, changes: result.changes } });

		// Again, nothing changes.
		const settled = await snapshot(organizationId);
		expect((await loadClientPack(handle, nextPack(pack), services, { update: true, legalOnly: true })).changes).toEqual([]);
		expect(await snapshot(organizationId)).toEqual(settled);
	});

	it('refuses another legal text under a version buyers already accepted, writing nothing', async () => {
		const pack = samplePack();
		const { organizationId } = await loadClientPack(handle, pack, services);
		const before = await snapshot(organizationId);
		const next = nextPack(pack);

		expect(await refusal(loadClientPack(handle, { ...next, settings: pack.settings, blocks: next.blocks.map((block) => (block.key.startsWith('legal.') ? { ...block, content: { ...block.content, version: 'v1' } } : block)) }, services, { update: true, legalOnly: true }))).toBe(
			'legal.terms: publish the new text with a new version; buyers already accepted version v1.'
		);
		expect(await snapshot(organizationId)).toEqual(before);
	});

	it('refuses the catalog or the campaign together with the legal texts or the bases', async () => {
		const pack = samplePack();
		const { organizationId } = await loadClientPack(handle, pack, services);
		const before = await snapshot(organizationId);
		for (const options of [{ legalOnly: true, catalog: true }, { legalOnly: true, campaign: true }, { announceRules: true, catalog: true }, { announceRules: true, campaign: true }]) {
			expect(await refusal(loadClientPack(handle, nextPack(pack), services, { update: true, ...options }))).toBe(
				'Legal-only and announce-rules loads change only the legal texts and the bases; load the catalog or the campaign on its own.'
			);
		}
		expect(await snapshot(organizationId)).toEqual(before);
	});
});

describe('loadClientPack with update and announceRules', () => {
	const now = new Date('2026-11-26T18:00:00.000Z');

	it('adds the pack bases as a new locked version with the chances and eligibility in force, supersedes the old one, and records the announcement and the audit', async () => {
		const pack = samplePack();
		const { organizationId } = await loadClientPack(handle, pack, services);
		const { campaignId } = await openCampaign(organizationId);
		const [v1] = await ruleVersions(campaignId);
		const before = await snapshot(organizationId);
		const next = nextPack(pack);

		const result = await loadClientPack(handle, next, services, { update: true, announceRules: true, now: () => now });

		expect(result).toMatchObject({ outcome: 'updated', changes: ['bases demo version 2'], rules: { campaign: 'demo', outcome: 'announced', version: 2 } });
		expect(await ruleVersions(campaignId)).toEqual([
			{ ...v1, status: 'superseded' },
			{
				version: 2,
				status: 'locked',
				body_markdown: next.campaign!.rulesMarkdown,
				eligibility: v1!.eligibility,
				entry_rule: v1!.entry_rule,
				content_hash: createHash('sha256').update(next.campaign!.rulesMarkdown).digest('hex'),
				announcement,
				locked_at: now,
				approved_by: null
			}
		]);
		expect((v1!.entry_rule as { maxEntriesPerIdentity: number }).maxEntriesPerIdentity).toBe(40);
		expect(await client`select kind, title, detail, occurred_at, recorded_by from app.draw_events where campaign_id = ${campaignId}`).toEqual([
			{ kind: 'rules_updated', title: 'Nueva versión 2 de las bases', detail: announcement, occurred_at: now, recorded_by: null }
		]);
		expect(await client`select actor_type, actor_id, action, target_type, target_id, metadata from app.audit_events where organization_id = ${organizationId} and action like 'campaign.%'`).toEqual([
			{ actor_type: 'system', actor_id: null, action: 'campaign.rules_new_version', target_type: 'campaign', target_id: campaignId, metadata: { pack: pack.slug, version: 2, previousVersion: 1 } }
		]);
		const after = await snapshot(organizationId);
		expect(after.organization).toEqual(before.organization);
		for (const table of ['organization_themes', 'cms_blocks', 'cms_block_revisions', 'products', 'product_variants', 'campaigns', 'prizes', 'campaign_faqs', 'orders'] as const) {
			expect(after.tables[table], table).toEqual(before.tables[table]);
		}
	});

	it('says the bases are already in force, changing nothing, when the text is the same', async () => {
		const pack = samplePack();
		const { organizationId } = await loadClientPack(handle, pack, services);
		await openCampaign(organizationId);
		const before = await snapshot(organizationId);

		const result = await loadClientPack(handle, pack, services, { update: true, announceRules: true, now: () => now });

		expect(result).toMatchObject({ changes: [], rules: { campaign: 'demo', outcome: 'unchanged', version: 1 } });
		expect(await snapshot(organizationId)).toEqual(before);
	});

	it('refuses while an order waits for payment under the bases in force, changing nothing (legal texts included), and proceeds once it expired', async () => {
		const pack = samplePack();
		const { organizationId } = await loadClientPack(handle, pack, services);
		const { campaignId, ruleId } = await openCampaign(organizationId);
		const expiresAt = new Date(now.getTime() + 10 * 60_000);
		await pendingOrder(organizationId, campaignId, ruleId, new Date(now.getTime() - 60_000));
		await pendingOrder(organizationId, campaignId, ruleId, new Date(now.getTime() + 5 * 60_000));
		await pendingOrder(organizationId, campaignId, ruleId, expiresAt);
		const before = await snapshot(organizationId);

		expect(await refusal(loadClientPack(handle, nextPack(pack), services, { update: true, legalOnly: true, announceRules: true, now: () => now }))).toBe(
			`campaign demo: 2 orders are waiting for payment under bases version 1, the last one until ${expiresAt.toISOString()}; run it again after that, so nobody paying now loses their chances. Nothing changed.`
		);
		expect(await snapshot(organizationId)).toEqual(before);

		const later = new Date(expiresAt.getTime() + 1_000);
		const result = await loadClientPack(handle, nextPack(pack), services, { update: true, legalOnly: true, announceRules: true, now: () => later });
		expect(result).toMatchObject({ changes: ['settings legal', 'block legal.terms', 'block legal.privacy', 'bases demo version 2'], rules: { outcome: 'announced', version: 2 } });
	});

	// A rejected payment can be retried until the order expires (applyPaymentToOrder): its buyer would lose their chances too.
	it('refuses while a rejected payment can still be retried under the bases in force, changing nothing', async () => {
		const pack = samplePack();
		const { organizationId } = await loadClientPack(handle, pack, services);
		const { campaignId, ruleId } = await openCampaign(organizationId);
		const expiresAt = new Date(now.getTime() + 10 * 60_000);
		await pendingOrder(organizationId, campaignId, ruleId, expiresAt, 'payment_failed');
		const before = await snapshot(organizationId);

		expect(await refusal(loadClientPack(handle, nextPack(pack), services, { update: true, announceRules: true, now: () => now }))).toBe(
			`campaign demo: 1 order is waiting for payment under bases version 1, until ${expiresAt.toISOString()}; run it again after that, so nobody paying now loses their chances. Nothing changed.`
		);
		expect(await snapshot(organizationId)).toEqual(before);
	});

	it('refuses a campaign that is not open, the pack campaign missing in the organization, or a pack without an announcement', async () => {
		const pack = samplePack();
		const { organizationId } = await loadClientPack(handle, pack, services);
		const before = await snapshot(organizationId);

		expect(await refusal(loadClientPack(handle, nextPack(pack), services, { update: true, announceRules: true }))).toBe(
			'campaign demo is published, not open: before it opens, its bases are edited in the admin.'
		);
		await openCampaign(organizationId, 'closed');
		const closed = await snapshot(organizationId);
		expect(await refusal(loadClientPack(handle, nextPack(pack), services, { update: true, announceRules: true }))).toBe('campaign demo is closed: its bases no longer change.');
		expect(await snapshot(organizationId)).toEqual(closed);
		expect(before.tables.campaign_rule_versions).toHaveLength(1);

		const other = { ...nextPack(pack), campaign: { ...nextPack(pack).campaign!, slug: 'otra' } };
		expect(await refusal(loadClientPack(handle, other, services, { update: true, announceRules: true }))).toBe('campaign otra is not in this organization; add it with --update --campaign first.');
		const { rulesAnnouncement: _omitted, ...silent } = nextPack(pack).campaign!;
		expect(await refusal(loadClientPack(handle, { ...nextPack(pack), campaign: silent }, services, { update: true, announceRules: true }))).toBe(
			'campaign.rulesAnnouncement: the pack needs the public announcement of its new bases.'
		);
		expect(await snapshot(organizationId)).toEqual(closed);
	});
});

// Every private client pack present (odd/tasks/direct-raffle-checkout.md S25, S26): no text promises to publish the
// winner's city. Client packs never leave the private repository, so this test names none (AGENTS.md).
const clientsDir = resolve(import.meta.dirname, '../../../clients');
const clientPacks = existsSync(clientsDir)
	? readdirSync(clientsDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && existsSync(resolve(clientsDir, entry.name, 'pack.ts')))
			.map((entry) => resolve(clientsDir, entry.name, 'pack.ts'))
	: [];
const cityPromise = /tu apellido y tu ciudad|apellido y la ciudad|la ciudad de la persona ganadora|la ciudad de cada ganador|nombre y localidad/i;

describe.skipIf(clientPacks.length === 0)('private client packs', () => {
	it.each(clientPacks)('%s publishes winners without their city in its legal texts and bases', async (path) => {
		const { pack } = (await import(pathToFileURL(path).href)) as { pack: ClientPack };
		const legal = pack.blocks.filter((block) => block.key === 'legal.terms' || block.key === 'legal.privacy');
		for (const text of [...legal.map((block) => JSON.stringify(block.content)), pack.campaign?.rulesMarkdown ?? '']) {
			expect(text).not.toMatch(cityPromise);
		}
		// A changed bases text is announced (S26).
		if (pack.campaign) expect(pack.campaign.rulesAnnouncement?.trim() ?? '').not.toBe('');
	});
});
