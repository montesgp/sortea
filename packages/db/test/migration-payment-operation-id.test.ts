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
 * The payment operation number migration (odd/tasks/order-buyer-data.md T1, S2) on a database that
 * already holds a payment: it keeps every value and has no operation number until the backfill reads
 * it from Mercado Pago; a new payment may store one. Found by its tag.
 */
const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const name = testDatabaseName('sortea_test_db_migration_payment_operation');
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
	// The migrations before the operation number one only: the journal is cut there.
	scratch = mkdtempSync(join(tmpdir(), 'sortea-migration-'));
	cpSync(migrationsFolder, scratch, { recursive: true });
	const journalPath = join(scratch, 'meta', '_journal.json');
	const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number; tag: string }[] };
	const target = journal.entries.find((entry) => entry.tag.endsWith('_payment_operation_id'));
	if (!target) throw new Error('The payment_operation_id migration is not in the journal');
	writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx < target.idx) }));
	await migrateWith(scratch);
});

afterAll(async () => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	await admin(`drop database if exists ${name} with (force)`);
});

const buyer = { firstName: 'Juana', lastName: 'Pérez', email: 'juana@example.com', phone: null };
const pricing = { lines: [], subtotalMinor: 550_000, deliveryFeeMinor: 0, totalMinor: 550_000, currency: 'ARS', pricedAt: '2026-11-26T12:00:00.000Z' };

describe('migration payment_operation_id', () => {
	it('keeps existing payments, without an operation number, and lets a payment store one', async () => {
		const org = randomUUID();
		const contact = randomUUID();
		const order = randomUUID();
		const payment = randomUUID();
		const before = postgres(url, { max: 1, onnotice: () => {} });
		try {
			await before`insert into app.organizations (id, slug, name, order_prefix, settings) values (${org}, ${`m-${org.slice(0, 8)}`}, 'M', 'MM', ${before.json({})})`;
			await before`insert into app.contacts (id, organization_id, first_name, last_name, email) values (${contact}, ${org}, 'Juana', 'Pérez', 'juana@example.com')`;
			await before`insert into app.orders (id, organization_id, reference, access_code_hash, contact_id, buyer, status, currency, subtotal_minor, delivery_fee_minor, total_minor,
					delivery_method, pricing_snapshot, payment_provider, expires_at)
				values (${order}, ${org}, 'MM-PAID', 'hash', ${contact}, ${before.json(buyer)}, 'paid', 'ARS', 550000, 0, 550000, 'digital', ${before.json(pricing)}, 'mercadopago', now())`;
			await before`insert into app.payments (id, organization_id, order_id, provider, provider_payment_id, status, amount_minor, currency, fee_minor)
				values (${payment}, ${org}, ${order}, 'mercadopago', 'ORDTST01ABC', 'approved', 550000, 'ARS', 34595)`;
		} finally {
			await before.end();
		}

		await migrateWith(migrationsFolder);

		const after = postgres(url, { max: 1, onnotice: () => {} });
		try {
			const [kept] = await after`select provider_payment_id, status, amount_minor, fee_minor, provider_operation_id from app.payments where id = ${payment}`;
			expect(kept).toEqual({ provider_payment_id: 'ORDTST01ABC', status: 'approved', amount_minor: '550000', fee_minor: '34595', provider_operation_id: null });
			const [stored] = await after`update app.payments set provider_operation_id = '183961436800' where id = ${payment} returning provider_operation_id`;
			expect(stored).toEqual({ provider_operation_id: '183961436800' });
		} finally {
			await after.end();
		}
	});
});
