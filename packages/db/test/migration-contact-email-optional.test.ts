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
 * The contact-email migration (odd/tasks/direct-raffle-checkout.md T3, S6, L6) on a database that
 * already holds a contact: it keeps its email, and afterwards a contact may have none (a direct-link
 * payer Mercado Pago gave no email for), never a placeholder. Found by its tag.
 */
const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const name = testDatabaseName('sortea_test_db_migration_contact_email');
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
	// The migrations before the contact-email one only: the journal is cut there.
	scratch = mkdtempSync(join(tmpdir(), 'sortea-migration-'));
	cpSync(migrationsFolder, scratch, { recursive: true });
	const journalPath = join(scratch, 'meta', '_journal.json');
	const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number; tag: string }[] };
	const target = journal.entries.find((entry) => entry.tag.endsWith('_contact_email_optional'));
	if (!target) throw new Error('The contact_email_optional migration is not in the journal');
	writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx < target.idx) }));
	await migrateWith(scratch);
});

afterAll(async () => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	await admin(`drop database if exists ${name} with (force)`);
});

describe('migration contact_email_optional', () => {
	it('keeps existing contacts with their email and lets a new contact have none', async () => {
		const org = randomUUID();
		const existing = randomUUID();
		const before = postgres(url, { max: 1, onnotice: () => {} });
		try {
			await before`insert into app.organizations (id, slug, name, order_prefix, settings) values (${org}, ${`m-${org.slice(0, 8)}`}, 'M', 'MM', ${before.json({})})`;
			await before`insert into app.contacts (id, organization_id, first_name, last_name, email) values (${existing}, ${org}, 'Juana', 'Pérez', 'juana@example.com')`;
			// Before the migration a contact needs its email.
			await expect(before`insert into app.contacts (organization_id, first_name, last_name, email) values (${org}, 'Sin', 'Email', null)`).rejects.toMatchObject({ code: '23502' });
		} finally {
			await before.end();
		}

		await migrateWith(migrationsFolder);

		const after = postgres(url, { max: 1, onnotice: () => {} });
		try {
			const [kept] = await after`select email from app.contacts where id = ${existing}`;
			expect(kept).toEqual({ email: 'juana@example.com' });
			const [created] = await after`insert into app.contacts (organization_id, first_name, last_name, email) values (${org}, '', '', null) returning email`;
			expect(created).toEqual({ email: null });
		} finally {
			await after.end();
		}
	});
});
