import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { createDbIpGeo, dbIpUrl, type MmdbLookup } from '../src/lib/geo-ip';

/**
 * Approximate location of the buyer's address (odd/tasks/checkout-insights.md S2, L3): read offline
 * from DB-IP Lite City inside the API, downloaded lazily, cached on disk and in memory, refreshed
 * monthly. The address never leaves: the only request is the database download. Until the database
 * is ready a lookup answers nothing and starts the load.
 */
let dir: string;
let fetched: string[];
/** Files the fake DB-IP site serves, by month. */
let published: Map<string, Record<string, unknown>>;
let failing: boolean;
const clock = { now: new Date('2026-11-28T12:00:00Z') };

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'sortea-geoip-test-'));
	fetched = [];
	published = new Map();
	failing = false;
	clock.now = new Date('2026-11-28T12:00:00Z');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const city = (name: string, region: string, country = 'AR') => ({ city: { names: { en: name } }, subdivisions: [{ names: { en: region } }], country: { iso_code: country, names: { en: 'Argentina' } } });

const fakeFetch = (async (input: string | URL) => {
	const url = String(input);
	fetched.push(url);
	if (failing) throw new Error('network down');
	const month = /dbip-city-lite-(\d{4}-\d{2})\.mmdb\.gz$/.exec(url)?.[1];
	const records = month ? published.get(month) : undefined;
	if (!records) return new Response('not found', { status: 404 });
	return new Response(gzipSync(Buffer.from(JSON.stringify(records))), { status: 200 });
}) as typeof fetch;

/** Stands in for the MaxMind reader: the test database is a JSON map of addresses to records. */
const open = (bytes: Buffer): MmdbLookup => {
	const records = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
	return { get: (ip: string) => (records[ip] ?? null) as never };
};

const logs: string[] = [];
function locator(retryMs = 3_600_000) {
	return createDbIpGeo({ dir, fetch: fakeFetch, now: () => clock.now, open, retryMs, log: (message) => logs.push(message) });
}

describe('the DB-IP Lite City database', () => {
	it('is downloaded lazily from the month’s address: nothing until it is ready, then country, region and city', async () => {
		published.set('2026-11', { '190.12.34.56': city('Córdoba', 'Córdoba') });
		const geo = locator();
		expect(fetched).toEqual([]);
		expect(geo.lookup('190.12.34.56')).toBeNull();
		await geo.settled();
		expect(fetched).toEqual([dbIpUrl('2026-11')]);
		expect(fetched[0]).toBe('https://download.db-ip.com/free/dbip-city-lite-2026-11.mmdb.gz');
		expect(geo.lookup('190.12.34.56')).toEqual({ country: 'AR', region: 'Córdoba', city: 'Córdoba' });
		// An address the database does not place, or no address at all.
		expect(geo.lookup('10.0.0.1')).toBeNull();
		expect(geo.lookup('unknown')).toBeNull();
		// Cached on disk under the scratch directory.
		expect(readdirSync(dir)).toEqual(['dbip-city-lite-2026-11.mmdb']);
		// The address was never sent anywhere: the only request is the database.
		expect(fetched.some((url) => url.includes('190.12.34.56'))).toBe(false);
		expect(fetched).toHaveLength(1);
	});

	it('falls back to the previous month while the current one is not published', async () => {
		published.set('2026-10', { '190.12.34.56': city('Rosario', 'Santa Fe') });
		const geo = locator();
		geo.lookup('190.12.34.56');
		await geo.settled();
		expect(fetched).toEqual([dbIpUrl('2026-11'), dbIpUrl('2026-10')]);
		expect(geo.lookup('190.12.34.56')).toEqual({ country: 'AR', region: 'Santa Fe', city: 'Rosario' });
	});

	it('can be warmed at startup: the download starts without a lookup', async () => {
		published.set('2026-11', { '190.12.34.56': city('Córdoba', 'Córdoba') });
		const geo = locator();
		geo.warm();
		await geo.settled();
		expect(fetched).toEqual([dbIpUrl('2026-11')]);
		expect(geo.lookup('190.12.34.56')).toEqual({ country: 'AR', region: 'Córdoba', city: 'Córdoba' });
	});

	it('reads the cached file of the month without downloading it again', async () => {
		writeFileSync(join(dir, 'dbip-city-lite-2026-11.mmdb'), JSON.stringify({ '200.1.1.1': city('Mendoza', 'Mendoza') }));
		const geo = locator();
		geo.lookup('200.1.1.1');
		await geo.settled();
		expect(fetched).toEqual([]);
		expect(geo.lookup('200.1.1.1')).toEqual({ country: 'AR', region: 'Mendoza', city: 'Mendoza' });
	});

	it('drops a damaged cached file, so the next attempt downloads it again', async () => {
		const path = join(dir, 'dbip-city-lite-2026-11.mmdb');
		writeFileSync(path, 'not a database');
		published.set('2026-11', { '200.1.1.1': city('Mendoza', 'Mendoza') });
		const geo = locator(0);
		geo.lookup('200.1.1.1');
		await geo.settled();
		expect(existsSync(path)).toBe(false);
		expect(fetched).toEqual([]);
		geo.lookup('200.1.1.1');
		await geo.settled();
		expect(fetched).toEqual([dbIpUrl('2026-11')]);
		expect(geo.lookup('200.1.1.1')).toEqual({ country: 'AR', region: 'Mendoza', city: 'Mendoza' });
	});

	it('is refreshed when the month changes, answering with the previous one meanwhile, and drops the old file', async () => {
		published.set('2026-11', { '190.12.34.56': city('Córdoba', 'Córdoba') });
		const geo = locator();
		geo.lookup('190.12.34.56');
		await geo.settled();

		published.set('2026-12', { '190.12.34.56': city('Villa María', 'Córdoba') });
		clock.now = new Date('2026-12-02T09:00:00Z');
		expect(geo.lookup('190.12.34.56')).toEqual({ country: 'AR', region: 'Córdoba', city: 'Córdoba' });
		await geo.settled();
		expect(fetched).toEqual([dbIpUrl('2026-11'), dbIpUrl('2026-12')]);
		expect(geo.lookup('190.12.34.56')).toEqual({ country: 'AR', region: 'Córdoba', city: 'Villa María' });
		expect(readdirSync(dir)).toEqual(['dbip-city-lite-2026-12.mmdb']);
	});

	it('a failed download answers nothing, logs, and is tried again only after the retry interval', async () => {
		failing = true;
		const geo = locator(60_000);
		expect(geo.lookup('190.12.34.56')).toBeNull();
		await geo.settled();
		expect(logs.at(-1)).toMatch(/geolocation database/i);
		const tries = fetched.length;
		expect(geo.lookup('190.12.34.56')).toBeNull();
		await geo.settled();
		expect(fetched).toHaveLength(tries);

		failing = false;
		published.set('2026-11', { '190.12.34.56': city('Córdoba', 'Córdoba') });
		clock.now = new Date(clock.now.getTime() + 61_000);
		geo.lookup('190.12.34.56');
		await geo.settled();
		expect(geo.lookup('190.12.34.56')).toEqual({ country: 'AR', region: 'Córdoba', city: 'Córdoba' });
		expect(existsSync(join(dir, 'dbip-city-lite-2026-11.mmdb'))).toBe(true);
	});
});

describe('GEOIP_ENABLED', () => {
	const base = {
		API_PUBLIC_URL: 'http://localhost:3001',
		WEB_FALLBACK_ORIGIN: 'http://localhost:5173',
		DATABASE_URL: 'postgresql://localhost/test',
		S3_REGION: 'us-east-1',
		S3_BUCKET: 'sortea-local',
		S3_ACCESS_KEY_ID: 'access-key',
		S3_SECRET_ACCESS_KEY: 'secret-key',
		SECRETS_KEY_RING: 'v1:key',
		LOOKUP_PEPPER: 'lookup-pepper-0123456789',
		PSEUDONYM_PEPPER: 'pseudonym-pepper-0123456789',
		INTERNAL_API_TOKEN: 'internal-token-0123456789'
	};
	it('is on by default, off in tests and when set to false', () => {
		expect(loadConfig({ ...base, NODE_ENV: 'development' }).GEOIP_ENABLED).toBe(true);
		expect(loadConfig({ ...base, NODE_ENV: 'test' }).GEOIP_ENABLED).toBe(false);
		expect(loadConfig({ ...base, NODE_ENV: 'development', GEOIP_ENABLED: 'false' }).GEOIP_ENABLED).toBe(false);
		expect(loadConfig({ ...base, NODE_ENV: 'development', GEOIP_ENABLED: 'true' }).GEOIP_ENABLED).toBe(true);
	});
});
