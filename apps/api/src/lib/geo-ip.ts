import { createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { createGunzip } from 'node:zlib';
import { Reader, type CityResponse } from 'maxmind';

/** The approximate place of an address: country (ISO code), province or region, and city. */
export interface GeoPlace {
	country: string | null;
	region: string | null;
	city: string | null;
}

/**
 * Approximate location of the buyer's address for the purchase context (odd/tasks/checkout-insights.md
 * S2, L3, ADR 0028). Synchronous and never throwing: a lookup that cannot answer now answers null.
 */
export interface GeoLocator {
	lookup(ip: string): GeoPlace | null;
	/** Starts loading the database without a lookup, e.g. at startup, so the first order after a deploy is located. */
	warm?(): void;
	/** Resolves once a load in progress ends (loaded or failed). */
	settled?(): Promise<void>;
}

export const disabledGeo: GeoLocator = { lookup: () => null };

/** The part of the MaxMind reader the locator uses. */
export interface MmdbLookup {
	get(ip: string): CityResponse | null;
}

export function dbIpUrl(month: string): string {
	return `https://download.db-ip.com/free/dbip-city-lite-${month}.mmdb.gz`;
}

const FILE = /^dbip-city-lite-(\d{4}-\d{2})\.mmdb$/;
const fileOf = (month: string) => `dbip-city-lite-${month}.mmdb`;
const monthOf = (date: Date) => date.toISOString().slice(0, 7);
function previousMonth(month: string): string {
	const [year, value] = month.split('-').map(Number) as [number, number];
	return monthOf(new Date(Date.UTC(year, value - 2, 1)));
}

class NotPublished extends Error {}

export interface DbIpGeoOptions {
	/** Where the database is cached (the OS temp directory in production). */
	dir: string;
	fetch: typeof fetch;
	now: () => Date;
	/** Opens a database file; the MaxMind reader by default, a stand-in in tests. */
	open?: (bytes: Buffer) => MmdbLookup;
	/** How long a failed or stale load waits before it is tried again. */
	retryMs?: number;
	log?: (message: string, details?: Record<string, unknown>) => void;
}

/**
 * DB-IP Lite City (CC BY 4.0), read offline with the `maxmind` reader: the only request is the
 * database download, so no address leaves the server. The file of the current month is downloaded
 * lazily, on the first lookup, else the previous month's while the current one is not published;
 * it is cached on disk and in memory, and replaced when the month changes. Until it is ready, a
 * lookup answers null and starts the load in the background.
 */
export function createDbIpGeo(options: DbIpGeoOptions): GeoLocator & { warm(): void; settled(): Promise<void> } {
	const retryMs = options.retryMs ?? 3_600_000;
	const open = options.open ?? ((bytes: Buffer) => new Reader<CityResponse>(bytes));
	const log = options.log ?? (() => {});
	let reader: MmdbLookup | null = null;
	let readerMonth: string | null = null;
	let loading: Promise<void> | null = null;
	let lastAttempt = Number.NEGATIVE_INFINITY;

	async function load(month: string) {
		await mkdir(options.dir, { recursive: true });
		for (const candidate of [month, previousMonth(month)]) {
			if (candidate === readerMonth) return;
			try {
				const path = await cached(candidate);
				try {
					reader = open(await readFile(path));
				} catch (error) {
					// A damaged cached file is dropped, so the next attempt downloads it again.
					await rm(path, { force: true });
					throw error;
				}
				readerMonth = candidate;
				await dropOthers(candidate);
				return;
			} catch (error) {
				if (error instanceof NotPublished) continue;
				throw error;
			}
		}
		throw new Error(`No DB-IP Lite City database for ${month} or the month before`);
	}

	/** The month's file on disk, downloaded and unpacked first when missing. */
	async function cached(month: string): Promise<string> {
		const path = join(options.dir, fileOf(month));
		const present = await readdir(options.dir);
		if (present.includes(fileOf(month))) return path;
		const response = await options.fetch(dbIpUrl(month));
		if (response.status === 404) throw new NotPublished();
		if (!response.ok || !response.body) throw new Error(`DB-IP answered ${response.status}`);
		const partial = `${path}.${process.pid}.partial`;
		try {
			await pipeline(Readable.fromWeb(response.body as WebReadableStream<Uint8Array>), createGunzip(), createWriteStream(partial));
			await rename(partial, path);
		} finally {
			await rm(partial, { force: true });
		}
		return path;
	}

	/** Older months' files go once a newer one is in use. */
	async function dropOthers(month: string) {
		for (const name of await readdir(options.dir)) {
			if (FILE.test(name) && name !== fileOf(month)) await rm(join(options.dir, name), { force: true });
		}
	}

	function refresh() {
		const month = monthOf(options.now());
		const at = options.now().getTime();
		if (readerMonth === month || loading || at - lastAttempt < retryMs) return;
		lastAttempt = at;
		loading = load(month)
			.catch((error: unknown) => log('geolocation database not loaded', { reason: error instanceof Error ? error.message : String(error) }))
			.finally(() => {
				loading = null;
			});
	}

	return {
		lookup(ip) {
			if (isIP(ip) === 0) return null;
			refresh();
			if (!reader) return null;
			try {
				const found = reader.get(ip);
				if (!found) return null;
				const names = (value: { names?: { es?: string; en?: string } } | undefined) => value?.names?.es ?? value?.names?.en ?? null;
				const place = { country: found.country?.iso_code ?? null, region: names(found.subdivisions?.[0]), city: names(found.city) };
				return place.country || place.region || place.city ? place : null;
			} catch {
				return null;
			}
		},
		warm() {
			refresh();
		},
		async settled() {
			await loading;
		}
	};
}
