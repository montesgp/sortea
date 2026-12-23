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
 * The person-identity migration (odd/tasks/buyer-identity-dni.md S2, S3) on a database holding identifiers
 * stored before the rule: a person's CUIT or CUIL (prefix 20, 23, 24, 27) becomes their DNI, its digits 3
 * to 10; the same contact's redundant row goes; a row whose DNI another contact holds is left as it is
 * and counted, never merged; a company's CUIT is untouched; orders keep their contact. Found by its tag.
 */
const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const name = testDatabaseName('sortea_test_db_migration_person_identity');
const url = Object.assign(new URL(adminUrl), { pathname: `/${name}` }).toString();
let scratch: string;

/** Built here, never written down: a valid CUIT literal would be someone's (scripts/publish-public.mjs). */
function cuit(body: string): string {
	const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
	const remainder = 11 - (weights.reduce((sum, weight, index) => sum + weight * Number(body[index]), 0) % 11);
	return body + (remainder === 11 ? 0 : remainder === 10 ? 9 : remainder);
}

async function admin(statement: string) {
	const client = postgres(adminUrl, { max: 1, onnotice: () => {} });
	try {
		await client.unsafe(statement);
	} finally {
		await client.end();
	}
}

async function migrateWith(folder: string, notices: string[] = []) {
	const client = postgres(url, { max: 1, onnotice: (notice) => notices.push(String(notice.message)) });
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
	// The migrations before the person-identity one only: the journal is cut there.
	scratch = mkdtempSync(join(tmpdir(), 'sortea-migration-'));
	cpSync(migrationsFolder, scratch, { recursive: true });
	const journalPath = join(scratch, 'meta', '_journal.json');
	const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number; tag: string }[] };
	const target = journal.entries.find((entry) => entry.tag.endsWith('_person_identity_dni'));
	if (!target) throw new Error('The person_identity_dni migration is not in the journal');
	writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx < target.idx) }));
	await migrateWith(scratch);
});

afterAll(async () => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	await admin(`drop database if exists ${name} with (force)`);
});

const buyer = { firstName: 'Juana', lastName: 'Pérez', email: 'juana@example.com', phone: null };
const pricing = { lines: [], subtotalMinor: 100, deliveryFeeMinor: 0, totalMinor: 100, currency: 'ARS', pricedAt: '2026-12-08T12:00:00.000Z' };

describe('migration person_identity_dni', () => {
	it("rewrites a person's CUIT and CUIL to the DNI, drops the same contact's duplicates, leaves conflicts and companies", async () => {
		const org = randomUUID();
		const otherOrg = randomUUID();
		const contact = {
			plain: randomUUID(),
			withDni: randomUUID(),
			both: randomUUID(),
			holder: randomUUID(),
			conflicting: randomUUID(),
			company: randomUUID(),
			elsewhere: randomUUID(),
			first: randomUUID(),
			second: randomUUID()
		};
		const company = cuit('3071234567');
		// [contact, type, number] in the order they were stored.
		const rows: [string, string, string, string][] = [
			[org, contact.plain, 'CUIL', cuit('2731000111')],
			[org, contact.withDni, 'DNI', '31000222'],
			[org, contact.withDni, 'CUIT', cuit('2031000222')],
			[org, contact.both, 'CUIT', cuit('2031000333')],
			[org, contact.both, 'CUIL', cuit('2331000333')],
			[org, contact.holder, 'DNI', '01000444'],
			[org, contact.conflicting, 'CUIL', cuit('2401000444')],
			[org, contact.company, 'CUIT', company],
			[org, contact.company, 'MP_PAYER', '987654321'],
			// Two contacts with the same person's CUIT and CUIL and no DNI: the first stored gets the DNI.
			[org, contact.first, 'CUIT', cuit('2031000555')],
			[org, contact.second, 'CUIL', cuit('2731000555')],
			// The same person's CUIL in another organization is another person there.
			[otherOrg, contact.elsewhere, 'CUIL', cuit('2731000111')]
		];
		const order = randomUUID();
		const sql = postgres(url, { max: 1, onnotice: () => {} });
		try {
			for (const id of [org, otherOrg]) {
				await sql`insert into app.organizations (id, slug, name, order_prefix, settings) values (${id}, ${`p-${id.slice(0, 8)}`}, 'P', 'PP', ${sql.json({})})`;
			}
			for (const [key, id] of Object.entries(contact)) {
				await sql`insert into app.contacts (id, organization_id, first_name, last_name, email) values (${id}, ${key === 'elsewhere' ? otherOrg : org}, ${key}, 'P', ${`${key}@example.com`})`;
			}
			for (const [index, [organization, contactId, type, number]] of rows.entries()) {
				await sql`insert into app.contact_identifiers (organization_id, contact_id, document_type, document_number, created_at)
					values (${organization}, ${contactId}, ${type}, ${number}, ${new Date(Date.UTC(2026, 10, 1, 0, index))})`;
			}
			await sql`insert into app.orders (id, organization_id, reference, access_code_hash, contact_id, buyer, currency, subtotal_minor, delivery_fee_minor, total_minor,
					delivery_method, pricing_snapshot, payment_provider, expires_at)
				values (${order}, ${org}, 'PP-CONFLICT', 'hash', ${contact.conflicting}, ${sql.json(buyer)}, 'ARS', 100, 0, 100, 'digital', ${sql.json(pricing)}, 'mercadopago', now())`;
		} finally {
			await sql.end();
		}

		const notices: string[] = [];
		await migrateWith(migrationsFolder, notices);

		const after = postgres(url, { max: 1, onnotice: () => {} });
		try {
			const identifiers = async (contactId: string) =>
				(await after`select document_type, document_number from app.contact_identifiers where contact_id = ${contactId} order by document_type, document_number`).map((row) => [row.document_type, row.document_number]);
			// Plain rewrite: a CUIL becomes the DNI in its digits 3 to 10.
			expect(await identifiers(contact.plain)).toEqual([['DNI', '31000111']]);
			// The same contact's CUIT next to its DNI is redundant.
			expect(await identifiers(contact.withDni)).toEqual([['DNI', '31000222']]);
			// A CUIT and a CUIL of the same person and contact: the older becomes the DNI, the other is redundant.
			expect(await identifiers(contact.both)).toEqual([['DNI', '31000333']]);
			// Another contact holds the DNI: the CUIL stays as it was, and the contacts stay apart.
			expect(await identifiers(contact.holder)).toEqual([['DNI', '01000444']]);
			expect(await identifiers(contact.conflicting)).toEqual([['CUIL', cuit('2401000444')]]);
			// A company's CUIT and a payer id are untouched.
			expect(await identifiers(contact.company)).toEqual([
				['CUIT', company],
				['MP_PAYER', '987654321']
			]);
			expect(await identifiers(contact.elsewhere)).toEqual([['DNI', '31000111']]);
			expect(await identifiers(contact.first)).toEqual([['DNI', '31000555']]);
			expect(await identifiers(contact.second)).toEqual([['CUIL', cuit('2731000555')]]);
			// Orders keep their contact, and no contact went.
			const [kept] = await after`select contact_id from app.orders where id = ${order}`;
			expect(kept!.contact_id).toBe(contact.conflicting);
			const [contacts] = await after`select count(*)::int as value from app.contacts where organization_id in (${org}, ${otherOrg})`;
			expect(contacts!.value).toBe(9);
		} finally {
			await after.end();
		}

		// The migration says what it did, in counts, never a document number.
		const notice = notices.find((message) => message.startsWith('person identity:'));
		expect(notice).toBe('person identity: 4 CUIT/CUIL identifiers rewritten to DNI, 2 redundant removed, 2 left as they were because another contact holds that DNI');
		expect(notice).not.toMatch(/\d{7,}/);
	});
});
