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
 * The direct-orders migration (odd/tasks/direct-raffle-checkout.md T1, S5-S7, S10) on a database
 * that already holds a cart order: it becomes a `cart` order with its buyer and contact and no
 * missing email. Afterwards a cart order still needs its buyer and contact, a `direct_link` order
 * may wait for the payment without them, and contacts may be identified by CUIL or by the
 * Mercado Pago payer id. Found by its tag.
 */
const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const name = testDatabaseName('sortea_test_db_migration_direct_orders');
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
	// The migrations before the direct-orders one only: the journal is cut there.
	scratch = mkdtempSync(join(tmpdir(), 'sortea-migration-'));
	cpSync(migrationsFolder, scratch, { recursive: true });
	const journalPath = join(scratch, 'meta', '_journal.json');
	const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number; tag: string }[] };
	const target = journal.entries.find((entry) => entry.tag.endsWith('_direct_orders'));
	if (!target) throw new Error('The direct_orders migration is not in the journal');
	writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx < target.idx) }));
	await migrateWith(scratch);
});

afterAll(async () => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	await admin(`drop database if exists ${name} with (force)`);
});

const buyer = { firstName: 'Juana', lastName: 'Pérez', email: 'juana@example.com', phone: '+54 9 11 2345-6789' };
const pricing = { lines: [], subtotalMinor: 550_000, deliveryFeeMinor: 0, totalMinor: 550_000, currency: 'ARS', pricedAt: '2026-11-26T12:00:00.000Z' };

describe('migration direct_orders', () => {
	it('keeps existing orders as cart orders and lets only a direct-link order wait without buyer and contact', async () => {
		const org = randomUUID();
		const contact = randomUUID();
		const existing = randomUUID();
		const sql = postgres(url, { max: 1, onnotice: () => {} });
		try {
			await sql`insert into app.organizations (id, slug, name, order_prefix, settings) values (${org}, ${`m-${org.slice(0, 8)}`}, 'M', 'MM', ${sql.json({})})`;
			await sql`insert into app.contacts (id, organization_id, first_name, last_name, email) values (${contact}, ${org}, 'Juana', 'Pérez', 'juana@example.com')`;
			await sql`insert into app.orders (id, organization_id, reference, access_code_hash, contact_id, buyer, currency, subtotal_minor, delivery_fee_minor, total_minor,
					delivery_method, pricing_snapshot, payment_provider, expires_at)
				values (${existing}, ${org}, 'MM-BEFORE', 'hash', ${contact}, ${sql.json(buyer)}, 'ARS', 550000, 0, 550000, 'digital', ${sql.json(pricing)}, 'mercadopago', now())`;
		} finally {
			await sql.end();
		}

		await migrateWith(migrationsFolder);

		const after = postgres(url, { max: 1, onnotice: () => {} });
		const insert = (reference: string, origin: string, withBuyer: boolean, withContact: boolean) => after`
			insert into app.orders (organization_id, reference, access_code_hash, contact_id, buyer, origin, currency, subtotal_minor, delivery_fee_minor, total_minor,
				delivery_method, pricing_snapshot, payment_provider, expires_at)
			values (${org}, ${reference}, 'hash', ${withContact ? contact : null}, ${withBuyer ? after.json(buyer) : null}, ${origin}, 'ARS', 550000, 0, 550000,
				'digital', ${after.json(pricing)}, 'mercadopago', now())
			returning origin, buyer, contact_id, buyer_email_missing`;
		try {
			const [before] = await after`select origin, buyer, contact_id, buyer_email_missing from app.orders where id = ${existing}`;
			expect(before).toEqual({ origin: 'cart', buyer, contact_id: contact, buyer_email_missing: false });

			// A cart order needs both its buyer and its contact.
			for (const [reference, withBuyer, withContact] of [
				['MM-NOBUYER', false, true],
				['MM-NOCONTACT', true, false],
				['MM-NEITHER', false, false]
			] as const) {
				await expect(insert(reference, 'cart', withBuyer, withContact), reference).rejects.toMatchObject({ code: '23514', constraint_name: 'orders_buyer_check' });
			}
			const [cart] = await insert('MM-CART', 'cart', true, true);
			expect(cart).toEqual({ origin: 'cart', buyer, contact_id: contact, buyer_email_missing: false });

			// A direct-link order is created before the payment, with neither.
			const [direct] = await insert('MM-DIRECT', 'direct_link', false, false);
			expect(direct).toEqual({ origin: 'direct_link', buyer: null, contact_id: null, buyer_email_missing: false });
			const [rows] = await after`select count(*)::int as value from app.orders where organization_id = ${org}`;
			expect(rows!.value).toBe(3);

			// The identities Mercado Pago gives.
			for (const [type, number] of [
				['CUIL', '20123456786'],
				['MP_PAYER', '123456789']
			]) {
				await after`insert into app.contact_identifiers (organization_id, contact_id, document_type, document_number) values (${org}, ${contact}, ${type!}, ${number!})`;
			}
			const identifiers = await after`select document_type from app.contact_identifiers where contact_id = ${contact} order by document_type`;
			expect(identifiers.map((row) => row.document_type)).toEqual(['CUIL', 'MP_PAYER']);
		} finally {
			await after.end();
		}
	});
});
