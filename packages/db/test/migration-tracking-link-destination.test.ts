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
 * The tracking link destination migration (odd/tasks/sorteo-route.md S3) on a database that already
 * holds a link: the link keeps every value and lands on the home page; a link may land on /enlaces or
 * /sorteo, and nothing else. Found by its tag.
 */
const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const name = testDatabaseName('sortea_test_db_migration_tracking_destination');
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
	// The migrations before the destination one only: the journal is cut there.
	scratch = mkdtempSync(join(tmpdir(), 'sortea-migration-'));
	cpSync(migrationsFolder, scratch, { recursive: true });
	const journalPath = join(scratch, 'meta', '_journal.json');
	const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number; tag: string }[] };
	const target = journal.entries.find((entry) => entry.tag.endsWith('_tracking_link_destination'));
	if (!target) throw new Error('The tracking_link_destination migration is not in the journal');
	writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx < target.idx) }));
	await migrateWith(scratch);
});

afterAll(async () => {
	if (scratch) rmSync(scratch, { recursive: true, force: true });
	await admin(`drop database if exists ${name} with (force)`);
});

describe('migration tracking_link_destination', () => {
	it('keeps existing links landing on the home page and takes only the known destinations', async () => {
		const org = randomUUID();
		const campaign = randomUUID();
		const link = randomUUID();
		const before = postgres(url, { max: 1, onnotice: () => {} });
		try {
			await before`insert into app.organizations (id, slug, name, order_prefix, settings) values (${org}, ${`m-${org.slice(0, 8)}`}, 'M', 'MM', ${before.json({})})`;
			await before`insert into app.campaigns (id, organization_id, slug, title, summary, timezone, opens_at, closes_at)
				values (${campaign}, ${org}, 'c', 'C', 'S', 'UTC', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z')`;
			await before`insert into app.tracking_links (id, organization_id, campaign_id, name, channel, note, code)
				values (${link}, ${org}, ${campaign}, 'Reel viejo', 'instagram', 'historia', 'old23456')`;
		} finally {
			await before.end();
		}

		await migrateWith(migrationsFolder);

		const after = postgres(url, { max: 1, onnotice: () => {} });
		try {
			const [kept] = await after`select name, channel, note, code, archived_at, destination from app.tracking_links where id = ${link}`;
			expect(kept).toEqual({ name: 'Reel viejo', channel: 'instagram', note: 'historia', code: 'old23456', archived_at: null, destination: 'home' });
			for (const destination of ['links', 'raffle', 'home']) {
				const [stored] = await after`update app.tracking_links set destination = ${destination} where id = ${link} returning destination`;
				expect(stored).toEqual({ destination });
			}
			await expect(after`update app.tracking_links set destination = 'tienda' where id = ${link}`).rejects.toThrow(/tracking_links_destination_check/);
			await expect(after`update app.tracking_links set destination = null where id = ${link}`).rejects.toThrow(/null value/);
		} finally {
			await after.end();
		}
	});
});
