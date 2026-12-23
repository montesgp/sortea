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
 * The picker returns migration (odd/tasks/picker-return-help.md T1, S2) on a database that already holds a
 * purchase context: it starts at zero returns, keeps the Mercado Pago return as it was, refuses a negative
 * count and stays isolated per organization. Found by its tag.
 */
const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const name = testDatabaseName('sortea_test_db_migration_picker_returns');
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
	const target = journal.entries.find((entry) => entry.tag.endsWith('_picker_returns'));
	if (!target) throw new Error('The picker_returns migration is not in the journal');
	writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx < target.idx) }));
	await migrateWith(scratch);
});

afterAll(async () => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	await admin(`drop database if exists ${name} with (force)`);
});

const pricing = { lines: [], subtotalMinor: 550_000, deliveryFeeMinor: 0, totalMinor: 550_000, currency: 'ARS', pricedAt: '2026-12-21T12:00:00.000Z' };

describe('migration picker_returns', () => {
	it('counts no returns on the contexts already stored, keeps the rest, refuses a negative count and keeps the tenant policy', async () => {
		const org = randomUUID();
		const other = randomUUID();
		const order = randomUUID();
		const before = postgres(url, { max: 1, onnotice: () => {} });
		try {
			for (const id of [org, other]) {
				await before`insert into app.organizations (id, slug, name, order_prefix, settings) values (${id}, ${`r-${id.slice(0, 8)}`}, 'R', 'RR', ${before.json({})})`;
			}
			await before`insert into app.orders (id, organization_id, reference, access_code_hash, origin, currency, subtotal_minor, delivery_fee_minor, total_minor,
					delivery_method, pricing_snapshot, payment_provider, expires_at)
				values (${order}, ${org}, 'RR-PICKER', 'hash', 'raffle_picker', 'ARS', 550000, 0, 550000, 'digital', ${before.json(pricing)}, 'mercadopago', now())`;
			await before`insert into app.order_checkout_contexts (order_id, organization_id, page, return_count, return_status) values (${order}, ${org}, 'sorteo', 2, 'rejected')`;
		} finally {
			await before.end();
		}

		await migrateWith(migrationsFolder);

		const after = postgres(url, { max: 1, onnotice: () => {} });
		try {
			const [row] = await after`select page, return_count, return_status, picker_returns from app.order_checkout_contexts where order_id = ${order}`;
			expect(row).toEqual({ page: 'sorteo', return_count: 2, return_status: 'rejected', picker_returns: 0 });
			await expect(after`update app.order_checkout_contexts set picker_returns = -1 where order_id = ${order}`).rejects.toMatchObject({ code: '23514' });
			await expect(after`update app.order_checkout_contexts set picker_returns = null where order_id = ${order}`).rejects.toMatchObject({ code: '23502' });

			// Tenant isolation is unchanged: the app role sees only its organization's contexts.
			const seen = (organization: string) =>
				after.begin(async (tx) => {
					await tx`select set_config('app.organization_id', ${organization}, true)`;
					await tx`set local role sortea_app`;
					return (await tx`select order_id, picker_returns from app.order_checkout_contexts`).map((context) => [context.order_id, context.picker_returns]);
				});
			expect(await seen(org)).toEqual([[order, 0]]);
			expect(await seen(other)).toEqual([]);
		} finally {
			await after.end();
		}
	});
});
