import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationsFolder } from '../src/scripts/migrate';
import { testDatabaseName } from '../src/testing';

/**
 * The checkout insights migration (odd/tasks/checkout-insights.md T1, S1, S2) on a database that
 * already holds a cart order and a direct-link order: both keep their origin. Afterwards a
 * `raffle_picker` order may wait for its payment without buyer and contact like a direct-link one,
 * a cart order still needs both, and an order's purchase context is isolated per organization and
 * goes with the order. Found by its tag.
 */
const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const name = testDatabaseName('sortea_test_db_migration_checkout_insights');
const url = Object.assign(new URL(adminUrl), { pathname: `/${name}` }).toString();
let scratch: string;

async function admin(statement: string) {
	const client = postgres(adminUrl, { max: 1, onnotice: () => {} });
	try {
		await client.unsafe(statement);
	} finally {
		await client.end();
	}
}

async function migrateWith(folder: string) {
	const client = postgres(url, { max: 1, onnotice: () => {} });
	try {
		await migrate(drizzle(client), { migrationsFolder: folder, migrationsSchema: 'app', migrationsTable: '__migrations' });
	} finally {
		await client.end();
	}
}

beforeAll(async () => {
	if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Invalid test database name ${name}`);
	await admin(`drop database if exists ${name} with (force)`);
	await admin(`create database ${name}`);
	scratch = mkdtempSync(join(tmpdir(), 'sortea-migration-'));
	cpSync(migrationsFolder, scratch, { recursive: true });
	const journalPath = join(scratch, 'meta', '_journal.json');
	const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number; tag: string }[] };
	const target = journal.entries.find((entry) => entry.tag.endsWith('_checkout_insights'));
	if (!target) throw new Error('The checkout_insights migration is not in the journal');
	writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx < target.idx) }));
	await migrateWith(scratch);
});

afterAll(async () => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	await admin(`drop database if exists ${name} with (force)`);
});

const buyer = { firstName: 'Juana', lastName: 'Pérez', email: 'juana@example.com', phone: '+54 9 11 2345-6789' };
const pricing = { lines: [], subtotalMinor: 550_000, deliveryFeeMinor: 0, totalMinor: 550_000, currency: 'ARS', pricedAt: '2026-11-28T12:00:00.000Z' };

describe('migration checkout_insights', () => {
	it('adds the chance selection origin without touching past orders, and a per-order context', async () => {
		const org = randomUUID();
		const other = randomUUID();
		const contact = randomUUID();
		const cartOrder = randomUUID();
		const directOrder = randomUUID();
		const before = postgres(url, { max: 1, onnotice: () => {} });
		const insertOrder = (sql: postgres.Sql, id: string | null, reference: string, origin: string, withBuyer: boolean, organization = org) => sql`
			insert into app.orders (id, organization_id, reference, access_code_hash, contact_id, buyer, origin, currency, subtotal_minor, delivery_fee_minor, total_minor,
				delivery_method, pricing_snapshot, payment_provider, expires_at)
			values (${id ?? randomUUID()}, ${organization}, ${reference}, 'hash', ${withBuyer ? contact : null}, ${withBuyer ? sql.json(buyer) : null}, ${origin}, 'ARS', 550000, 0, 550000,
				'digital', ${sql.json(pricing)}, 'mercadopago', now())
			returning id, origin`;
		try {
			for (const [id, slug] of [
				[org, `m-${org.slice(0, 8)}`],
				[other, `m-${other.slice(0, 8)}`]
			] as const) {
				await before`insert into app.organizations (id, slug, name, order_prefix, settings) values (${id}, ${slug}, 'M', 'MM', ${before.json({})})`;
			}
			await before`insert into app.contacts (id, organization_id, first_name, last_name, email) values (${contact}, ${org}, 'Juana', 'Pérez', 'juana@example.com')`;
			await insertOrder(before, cartOrder, 'MM-CART0', 'cart', true);
			await insertOrder(before, directOrder, 'MM-DIRECT0', 'direct_link', false);
		} finally {
			await before.end();
		}

		await migrateWith(migrationsFolder);

		const after = postgres(url, { max: 1, onnotice: () => {} });
		try {
			// Past orders are not changed (S1).
			const kept = await after`select id, origin from app.orders where organization_id = ${org} order by reference`;
			expect(kept).toEqual([
				{ id: cartOrder, origin: 'cart' },
				{ id: directOrder, origin: 'direct_link' }
			]);

			// The chance selection waits for its payment without buyer and contact, like the direct link.
			const [picker] = await insertOrder(after, null, 'MM-PICKER', 'raffle_picker', false);
			expect(picker!.origin).toBe('raffle_picker');
			await expect(insertOrder(after, null, 'MM-NOBUYER', 'cart', false)).rejects.toMatchObject({ code: '23514', constraint_name: 'orders_buyer_check' });
			const labels = await after`select unnest(enum_range(null::app.order_origin))::text as value`;
			expect(labels.map((row) => row.value)).toEqual(['cart', 'direct_link', 'raffle_picker']);

			// One context per order; seconds and the page are bounded.
			await after`insert into app.order_checkout_contexts (order_id, organization_id, page, ip_address, city, seconds_on_page)
				values (${picker!.id}, ${org}, 'sorteo', '190.12.34.56', 'Córdoba', 12)`;
			await expect(after`insert into app.order_checkout_contexts (order_id, organization_id, page) values (${picker!.id}, ${org}, 'checkout')`).rejects.toMatchObject({ code: '23505' });
			await expect(after`insert into app.order_checkout_contexts (order_id, organization_id, page) values (${cartOrder}, ${org}, 'tienda')`).rejects.toMatchObject({ code: '23514' });
			await expect(after`insert into app.order_checkout_contexts (order_id, organization_id, page, seconds_on_page) values (${cartOrder}, ${org}, 'checkout', 86401)`).rejects.toMatchObject({
				code: '23514'
			});
			const [row] = await after`select page, host(ip_address) as ip, city, seconds_on_page, return_count, returned_at from app.order_checkout_contexts where order_id = ${picker!.id}`;
			expect(row).toEqual({ page: 'sorteo', ip: '190.12.34.56', city: 'Córdoba', seconds_on_page: 12, return_count: 0, returned_at: null });

			// Tenant isolation: the app role sees only its organization's contexts.
			const seen = (organization: string) =>
				after.begin(async (tx) => {
					await tx`select set_config('app.organization_id', ${organization}, true)`;
					await tx`set local role sortea_app`;
					return (await tx`select order_id from app.order_checkout_contexts`).map((context) => context.order_id);
				});
			expect(await seen(org)).toEqual([picker!.id]);
			expect(await seen(other)).toEqual([]);

			// The context goes with its order (the owner's deletion of an expired order keeps working).
			await after`delete from app.orders where id = ${picker!.id}`;
			const [{ left }] = (await after`select count(*)::int as left from app.order_checkout_contexts`) as unknown as [{ left: number }];
			expect(left).toBe(0);
		} finally {
			await after.end();
		}
	});
});
