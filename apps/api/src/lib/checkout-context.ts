import { isIP } from 'node:net';
import { and, eq, gt, isNotNull, isNull, schema as s, sql, type Tx } from '@sortea/db';
import type { CheckoutContextInput, CheckoutContextView, CheckoutPage, DeviceType, InAppApp } from '@sortea/domain';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import type { AppDeps } from '../context';
import type { GeoLocator } from './geo-ip';
import { parseUserAgent } from './user-agent';

/**
 * The purchase context of a new order (odd/tasks/checkout-insights.md S2, ADR 0028): what the web sent
 * (page, referrer host, seconds on the page, the browser's user agent), what the user agent says, the
 * client address the web relayed and its approximate location. Read before the order is written and
 * stored with it in a savepoint, so nothing here can block or fail a checkout.
 */
export type CheckoutContextValues = Omit<typeof s.orderCheckoutContexts.$inferInsert, 'orderId' | 'organizationId'>;

/**
 * The client address the web relayed in `x-client-ip`, only on a request that came through the web
 * (`trustedRelay`, SECURITY.md), never from the body. An IPv4 address written as IPv6 is unwrapped.
 */
export function relayedAddress(request: FastifyRequest): string | null {
	const relayed = request.headers['x-client-ip'];
	if (!request.trustedRelay || typeof relayed !== 'string') return null;
	const address = relayed.trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
	return isIP(address) === 0 ? null : address;
}

/**
 * The context to store. `page` is the one the route implies; the web's wins when it is one of
 * `allowed` (a direct payment starts on /enlaces or /sorteo, the cart's only on the checkout).
 */
export function checkoutContextOf(
	request: FastifyRequest,
	geo: GeoLocator,
	input: CheckoutContextInput | undefined,
	page: { implied: CheckoutPage; allowed: readonly CheckoutPage[] },
	now: Date
): CheckoutContextValues {
	const ipAddress = relayedAddress(request);
	let place = null;
	if (ipAddress) {
		try {
			place = geo.lookup(ipAddress);
		} catch (error) {
			request.log.warn({ reason: error instanceof Error ? error.message : String(error) }, 'purchase context: geolocation failed');
		}
	}
	const userAgent = input?.userAgent ?? null;
	return {
		page: input && page.allowed.includes(input.page) ? input.page : page.implied,
		referrerHost: input?.referrerHost ?? null,
		userAgent,
		...parseUserAgent(userAgent),
		ipAddress,
		country: place?.country ?? null,
		region: place?.region ?? null,
		city: place?.city ?? null,
		secondsOnPage: input?.secondsOnPage ?? null,
		createdAt: now
	};
}

/** The Postgres error code of a failed query (e.g. 23514), or the error's name; never its message. */
function databaseErrorCode(error: unknown): string {
	const cause = error instanceof Error ? (error as Error & { cause?: { code?: unknown } }).cause : undefined;
	if (typeof cause?.code === 'string') return cause.code;
	const own = (error as { code?: unknown } | null)?.code;
	if (typeof own === 'string') return own;
	return error instanceof Error ? error.name : 'unknown';
}

/**
 * Locations of the contexts recorded while the geolocation database was loading (the first orders after a
 * deploy, odd/tasks/checkout-insights.md L9): the last 7 days' contexts with an address and no location get
 * the database's answer, at most 500 per pass. Returns how many were filled; nothing while it is not ready.
 */
export async function fillMissingLocations(db: AppDeps['db'], geo: GeoLocator, now: Date): Promise<number> {
	const since = new Date(now.getTime() - 7 * 86_400_000);
	return db.withPlatform(async (platform) => {
		const pending = await platform
			.select({ orderId: s.orderCheckoutContexts.orderId, ipAddress: s.orderCheckoutContexts.ipAddress })
			.from(s.orderCheckoutContexts)
			.where(
				and(
					isNotNull(s.orderCheckoutContexts.ipAddress),
					isNull(s.orderCheckoutContexts.country),
					isNull(s.orderCheckoutContexts.region),
					isNull(s.orderCheckoutContexts.city),
					gt(s.orderCheckoutContexts.createdAt, since)
				)
			)
			.limit(500);
		let filled = 0;
		for (const row of pending) {
			const place = geo.lookup(row.ipAddress!);
			if (!place) continue;
			await platform
				.update(s.orderCheckoutContexts)
				.set({ country: place.country, region: place.region, city: place.city })
				.where(and(eq(s.orderCheckoutContexts.orderId, row.orderId), isNull(s.orderCheckoutContexts.country)));
			filled += 1;
		}
		return filled;
	});
}

/** Stores the context in a savepoint of the order's transaction: a failure is logged and the order goes on. */
export async function recordCheckoutContext(tx: Tx, organizationId: string, orderId: string, context: { values: CheckoutContextValues; log: FastifyBaseLogger }) {
	try {
		await tx.transaction((savepoint) => savepoint.insert(s.orderCheckoutContexts).values({ ...context.values, orderId, organizationId }));
	} catch (error) {
		// Only the database's error code: the driver's message repeats the query parameters (address, user agent).
		context.log.warn({ orderId, reason: databaseErrorCode(error) }, 'purchase context not recorded');
	}
}

/**
 * A return to the result page from Mercado Pago: the first time stays, the last status Mercado Pago
 * reported replaces the previous one (a return without one keeps it), and every return counts. An
 * order without context (placed before it was recorded) gets none.
 */
export async function recordReturn(tx: Tx, orderId: string, status: string | null, now: Date) {
	await tx
		.update(s.orderCheckoutContexts)
		.set({
			returnedAt: sql`coalesce(${s.orderCheckoutContexts.returnedAt}, ${now.toISOString()}::timestamptz)`,
			returnStatus: status ?? sql`${s.orderCheckoutContexts.returnStatus}`,
			returnCount: sql`${s.orderCheckoutContexts.returnCount} + 1`
		})
		.where(eq(s.orderCheckoutContexts.orderId, orderId));
}

/** The purchase happened: a return to the page after it is not a buyer who could not pay. */
const PAID_STATUSES: ReadonlySet<string> = new Set(['paid', 'refunded', 'charged_back']);

/**
 * A buyer back on /sorteo or /enlaces without having paid (odd/tasks/picker-return-help.md S2): one more return,
 * only while the order is not paid. An order without context (placed before it was recorded) gets none.
 */
export async function recordPickerReturn(tx: Tx, order: { id: string; status: string }) {
	if (PAID_STATUSES.has(order.status)) return;
	await tx
		.update(s.orderCheckoutContexts)
		.set({ pickerReturns: sql`${s.orderCheckoutContexts.pickerReturns} + 1` })
		.where(eq(s.orderCheckoutContexts.orderId, order.id));
}

/** The order detail's section for platform admins (S2); null when the order has no context. */
export async function checkoutContextView(tx: Tx, orderId: string): Promise<CheckoutContextView | null> {
	const [row] = await tx.select().from(s.orderCheckoutContexts).where(eq(s.orderCheckoutContexts.orderId, orderId));
	if (!row) return null;
	return {
		page: row.page as CheckoutPage,
		referrerHost: row.referrerHost,
		userAgent: row.userAgent,
		inApp: row.inApp as InAppApp | null,
		browser: row.browser,
		device: row.device as DeviceType | null,
		os: row.os,
		ipAddress: row.ipAddress,
		country: row.country,
		region: row.region,
		city: row.city,
		secondsOnPage: row.secondsOnPage,
		returnedAt: row.returnedAt?.toISOString() ?? null,
		returnStatus: row.returnStatus,
		returnCount: row.returnCount,
		pickerReturns: row.pickerReturns,
		createdAt: row.createdAt.toISOString()
	};
}
