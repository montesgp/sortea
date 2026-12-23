import { and, asc, eq, inArray, isNotNull, lt, or, publishOpsEvent, schema as s, sql, type DatabaseHandle, type Tx } from '@sortea/db';
import type { CurrencyCode } from '@sortea/domain';
import { downloadTokenHash, generateToken, openSecret, type KeyRing } from '@sortea/domain/server';
import { fetchTicketImage, loadTicketSite, orderTicketCampaigns, renderTicket, ticketBrand, ticketView, type TicketCampaign, type TicketImage } from '@sortea/ticket';
import { PermanentDeliveryError, type NotificationProvider } from './notifications';
import { orderPaidEmail, orderRevokedEmail, otpEmail, type Rendered } from './templates';

export const MAX_ATTEMPTS = 8;
const DOWNLOAD_HOURS = 72;
const STALE_LOCK_MINUTES = 5;

export interface WorkerDeps {
	readonly db: DatabaseHandle;
	readonly keyRing: KeyRing;
	readonly email: NotificationProvider;
	readonly lookupPepper: string;
	readonly webFallbackOrigin: string;
	readonly fromDomain: string;
	readonly workerId: string;
	readonly now: () => Date;
	/** Fetches the published logo for the purchase ticket (S9); null when it cannot be used. Defaults to `fetchTicketImage`. */
	readonly loadImage?: (url: string) => Promise<TicketImage | null>;
	/**
	 * The origin the site's `/media/<path>` redirects to (`MEDIA_PUBLIC_ORIGIN`, the bucket), the one
	 * other origin a logo redirect may point to. Unset, a logo is followed only on the site itself.
	 */
	readonly mediaOrigin?: string;
	/** Where send results are logged (S9, owner-feedback-2026-11-11b). Defaults to the console. */
	readonly log?: WorkerLog;
}

export interface WorkerLog {
	info(line: string): void;
	warn(line: string): void;
	error(line: string): void;
}

/** A provider message may quote the recipient: logs keep its first two characters only. */
function maskAddresses(text: string): string {
	return text.replace(/([^\s@<>"'`:;,()]{1,2})[^\s@<>"'`:;,()]*@[^\s<>"'`:;,()]+/g, '$1***@***');
}

type OutboxRow = typeof s.outboxEvents.$inferSelect;

/** Exponential backoff: 30 s, 1 min, 2 min … capped at one hour. */
export function backoffSeconds(attempt: number): number {
	return Math.min(3600, 15 * 2 ** attempt);
}

/**
 * Claims due events across all organizations with SKIP LOCKED, so several
 * workers can run side by side. Events stuck in `processing` by a crashed
 * worker become claimable again after a few minutes.
 */
export async function claimBatch(deps: WorkerDeps, limit = 10): Promise<OutboxRow[]> {
	const now = deps.now();
	const staleBefore = new Date(now.getTime() - STALE_LOCK_MINUTES * 60_000);
	return deps.db.withPlatform((db) =>
		db.transaction(async (tx) => {
			const due = await tx
				.select({ id: s.outboxEvents.id })
				.from(s.outboxEvents)
				.where(
					sql`(${s.outboxEvents.status} = 'pending' and ${s.outboxEvents.availableAt} <= ${now.toISOString()}::timestamptz)
						or (${s.outboxEvents.status} = 'processing' and ${s.outboxEvents.lockedAt} < ${staleBefore.toISOString()}::timestamptz)`
				)
				.orderBy(asc(s.outboxEvents.createdAt))
				.limit(limit)
				.for('update', { skipLocked: true });
			if (due.length === 0) return [];
			return tx
				.update(s.outboxEvents)
				.set({ status: 'processing', lockedAt: now, lockedBy: deps.workerId, attempts: sql`${s.outboxEvents.attempts} + 1` })
				.where(inArray(s.outboxEvents.id, due.map((row) => row.id)))
				.returning();
		})
	);
}

export async function processEvent(deps: WorkerDeps, event: OutboxRow): Promise<'done' | 'retry' | 'dead'> {
	try {
		await deps.db.withTenant(event.organizationId, (tx) => handle(deps, tx, event));
		await finish(deps, event.id, { status: 'done', processedAt: deps.now(), lastError: null });
		return 'done';
	} catch (error) {
		const message = error instanceof Error ? error.message.slice(0, 500) : 'unknown error';
		if (event.attempts >= MAX_ATTEMPTS || error instanceof PermanentDeliveryError) {
			// Dead letter: kept for an operator, never silently dropped. A permanent refusal skips the retries.
			await finish(deps, event.id, { status: 'dead', lastError: message });
			return 'dead';
		}
		await finish(deps, event.id, {
			status: 'pending',
			lastError: message,
			availableAt: new Date(deps.now().getTime() + backoffSeconds(event.attempts) * 1000)
		});
		return 'retry';
	}
}

async function finish(deps: WorkerDeps, id: string, values: Partial<typeof s.outboxEvents.$inferInsert>) {
	await deps.db.withPlatform((db) => db.update(s.outboxEvents).set({ ...values, lockedAt: null, lockedBy: null }).where(eq(s.outboxEvents.id, id)));
}

async function handle(deps: WorkerDeps, tx: Tx, event: OutboxRow): Promise<void> {
	switch (event.topic) {
		case 'lookup.otp':
			return handleOtp(deps, tx, event);
		case 'order.paid':
			return handleOrderPaid(deps, tx, event);
		case 'order.revoked':
			return handleOrderRevoked(deps, tx, event);
		default:
			throw new Error(`Unknown outbox topic ${event.topic}`);
	}
}

async function brandFor(deps: WorkerDeps, tx: Tx, organizationId: string) {
	const site = await loadTicketSite(tx, organizationId, deps.webFallbackOrigin);
	return {
		site,
		name: site.name,
		accent: site.tokens.light.accent,
		origin: site.origin,
		// The email header shows the logo only as PNG or JPEG: mail clients draw no SVG or WebP (S7).
		logoUrl: site.logoUrl && /\.(png|jpe?g)$/i.test(site.logoUrl) ? site.logoUrl : null,
		from: `${site.name} <no-reply@${deps.fromDomain}>`
	};
}

type Brand = Awaited<ReturnType<typeof brandFor>>;

/**
 * Sends one email for an outbox event. Notification rows and attempts are
 * written in their own short transactions, so a failed send stays on record
 * even though the handler's transaction rolls back to trigger a retry. If an
 * earlier attempt already sent the email, the retry does not send it again.
 */
async function deliver(deps: WorkerDeps, event: OutboxRow, input: { contactId: string | null; to: string; template: string; from: string; message: Rendered }) {
	const organizationId = event.organizationId;
	const notification = await deps.db.withTenant(organizationId, async (tx) => {
		const [existing] = await tx.select().from(s.notifications).where(eq(s.notifications.outboxEventId, event.id));
		if (existing) return existing;
		const [created] = await tx
			.insert(s.notifications)
			.values({ organizationId, contactId: input.contactId, outboxEventId: event.id, template: input.template, locale: 'es-AR', toAddress: input.to })
			.returning();
		return created!;
	});
	if (notification.status === 'sent') return;

	// Ids, the template and the provider's answer only: never the recipient nor the body.
	const log = deps.log ?? console;
	const ids = `notification=${notification.id} outbox=${event.id} provider=${deps.email.name}`;
	try {
		const result = await deps.email.send({ from: input.from, to: input.to, ...input.message, idempotencyKey: `outbox:${event.id}` });
		log.info(`email ${input.template} sent ${ids} message=${result.messageId}`);
		await deps.db.withTenant(organizationId, async (tx) => {
			await tx.insert(s.notificationAttempts).values({ organizationId, notificationId: notification.id, attempt: event.attempts, ok: true });
			await tx.update(s.notifications).set({ status: 'sent', providerMessageId: result.messageId, sentAt: deps.now() }).where(eq(s.notifications.id, notification.id));
		});
	} catch (error) {
		const message = error instanceof Error ? error.message.slice(0, 300) : 'unknown';
		const line = `email ${input.template} failed ${ids} attempt=${event.attempts}: ${maskAddresses(message)}`;
		if (error instanceof PermanentDeliveryError) log.error(line);
		else log.warn(line);
		await deps.db.withTenant(organizationId, async (tx) => {
			await tx.insert(s.notificationAttempts).values({ organizationId, notificationId: notification.id, attempt: event.attempts, ok: false, error: message });
			await tx.update(s.notifications).set({ status: 'failed' }).where(eq(s.notifications.id, notification.id));
		});
		throw error;
	}
}

async function handleOtp(deps: WorkerDeps, tx: Tx, event: OutboxRow) {
	const payload = event.payload as { challengeId: string; contactId: string; sealedCode: string };
	const [challenge] = await tx.select().from(s.lookupChallenges).where(eq(s.lookupChallenges.id, payload.challengeId));
	// An expired or used code is not worth sending.
	if (!challenge || challenge.consumedAt || challenge.expiresAt <= deps.now()) return;
	const [contact] = await tx.select().from(s.contacts).where(eq(s.contacts.id, payload.contactId));
	if (!contact) return;
	const code = openSecret(deps.keyRing, payload.sealedCode, `otp:${payload.challengeId}`);
	const brand = await brandFor(deps, tx, event.organizationId);
	const minutes = Math.max(1, Math.round((challenge.expiresAt.getTime() - deps.now().getTime()) / 60_000));
	// Each code goes to its own email: the contact's, or another one its orders used (owner feedback 2026-11-15b S4).
	// A contact without email (odd/tasks/direct-raffle-checkout.md S6) has nowhere to get it.
	const to = challenge.email ?? contact.email;
	if (!to) return;
	await deliver(deps, event, { contactId: contact.id, to, template: 'lookup.otp', from: brand.from, message: otpEmail(brand, code, minutes) });
}

async function handleOrderPaid(deps: WorkerDeps, tx: Tx, event: OutboxRow) {
	const { orderId } = event.payload as { orderId: string };
	const [order] = await tx.select().from(s.orders).where(eq(s.orders.id, orderId));
	if (!order || order.status !== 'paid') return;
	// A direct-link order whose Mercado Pago payer gave no email has nowhere to send the purchase: nothing
	// is sent (odd/tasks/direct-raffle-checkout.md S6).
	const { buyer } = order;
	if (!buyer?.email) return;
	const [alreadySent] = await tx
		.select()
		.from(s.notifications)
		.where(and(eq(s.notifications.outboxEventId, event.id), eq(s.notifications.status, 'sent')));
	if (alreadySent) return;

	const brand = await brandFor(deps, tx, event.organizationId);
	const items = await tx.select().from(s.orderItems).where(eq(s.orderItems.orderId, orderId));
	// One link per file, each with its own grant and download cap, the products in the order's order and each
	// product's files in their own (owner-feedback-2026-11-11b, S2).
	const productOrder = items.map((item) => item.productId);
	const assets = (
		await tx
			.select({ asset: s.productAssets })
			.from(s.productAssets)
			.where(inArray(s.productAssets.productId, productOrder))
			.orderBy(asc(s.productAssets.position), asc(s.productAssets.createdAt))
	).sort((a, b) => productOrder.indexOf(a.asset.productId) - productOrder.indexOf(b.asset.productId));
	const downloads = [];
	for (const { asset } of assets) {
		const token = generateToken();
		await tx.insert(s.downloadGrants).values({
			organizationId: event.organizationId,
			orderId,
			productAssetId: asset.id,
			tokenHash: downloadTokenHash(deps.lookupPepper, token),
			expiresAt: new Date(deps.now().getTime() + DOWNLOAD_HOURS * 3_600_000)
		});
		downloads.push({ filename: asset.filename, url: `${brand.origin}/descargas/${token}` });
	}
	const groups = await orderTicketCampaigns(tx, orderId);
	// One ticket per campaign of the order (S9), with every coupon the buyer holds there up to this purchase
	// (raffle upgrade S3). Without it the email still lists this purchase's coupons.
	const ticketOf = groups.length ? await ticketMaker(deps, brand, { reference: order.reference, buyer }) : null;
	const tickets = new Map<TicketCampaign, Uint8Array | undefined>();
	for (const group of groups) tickets.set(group, await ticketOf?.(group));

	const message = orderPaidEmail(brand, {
		reference: order.reference,
		firstName: buyer.firstName,
		currency: order.currency as CurrencyCode,
		totalMinor: order.totalMinor,
		items: items.map((item) => ({ name: item.name, quantity: item.quantity, lineTotalMinor: item.lineTotalMinor })),
		downloads,
		entries: groups.map((group) => ({
			campaign: group.title,
			numbers: group.numbers,
			entryDigits: group.entryDigits,
			ticket: tickets.get(group),
			held: { count: group.held.numbers.length, orders: group.held.orders }
		})),
		deliveryMethod: order.deliveryMethod,
		downloadHours: DOWNLOAD_HOURS
	});
	await deliver(deps, event, { contactId: order.contactId, to: buyer.email, template: 'order.paid', from: brand.from, message });
}

/** Renders the tickets of one order; a ticket that fails to render is left out and logged without personal data. */
async function ticketMaker(deps: WorkerDeps, brand: Brand, order: { reference: string; buyer: { firstName: string } }) {
	const load = deps.loadImage ?? ((at: string) => fetchTicketImage(at, fetch, deps.mediaOrigin ?? null));
	const ticketBrandOnce = await ticketBrand(brand.site, load);
	return async (campaign: TicketCampaign) => {
		try {
			return await renderTicket(ticketView({ brand: ticketBrandOnce, campaign, order, numbers: campaign.numbers }));
		} catch (error) {
			console.error(`ticket for order ${order.reference} not rendered`, error instanceof Error ? error.message : error);
			return undefined;
		}
	};
}

async function handleOrderRevoked(deps: WorkerDeps, tx: Tx, event: OutboxRow) {
	const { orderId } = event.payload as { orderId: string };
	const [order] = await tx.select().from(s.orders).where(eq(s.orders.id, orderId));
	if (!order || (order.status !== 'refunded' && order.status !== 'charged_back')) return;
	// Nothing to tell a Mercado Pago payer who gave no email (odd/tasks/direct-raffle-checkout.md S6).
	const { buyer } = order;
	if (!buyer?.email) return;
	const brand = await brandFor(deps, tx, event.organizationId);
	await deliver(deps, event, {
		contactId: order.contactId,
		to: buyer.email,
		template: 'order.revoked',
		from: brand.from,
		message: orderRevokedEmail(brand, order.reference, order.status)
	});
}

/** System job: pending orders past their payment window become `expired` (a late approval still confirms them). */
export async function expireOrders(deps: WorkerDeps): Promise<number> {
	const rows = await deps.db.withPlatform((db) =>
		db.transaction(async (tx) => {
			const expired = await tx
				.update(s.orders)
				.set({ status: 'expired', updatedAt: deps.now() })
				.where(and(eq(s.orders.status, 'pending_payment'), lt(s.orders.expiresAt, deps.now())))
				.returning({ id: s.orders.id, organizationId: s.orders.organizationId });
			// One notice per organization is enough: dashboards re-read their snapshot.
			for (const organizationId of new Set(expired.map((row) => row.organizationId))) {
				await publishOpsEvent(tx, organizationId, 'order.updated');
			}
			return expired;
		})
	);
	return rows.length;
}

/**
 * The IP address and the city of a purchase context are personal data kept for 90 days
 * (odd/tasks/checkout-insights.md S4, ADR 0028); the page, browser, device, country, province, timing
 * and return stay with the order.
 */
export const CONTEXT_PERSONAL_DATA_DAYS = 90;

/** System job, daily: erases the address and the city of contexts older than the retention. Returns how many it erased. */
export async function erasePurchaseContextPersonalData(deps: WorkerDeps): Promise<number> {
	const before = new Date(deps.now().getTime() - CONTEXT_PERSONAL_DATA_DAYS * 86_400_000);
	const rows = await deps.db.withPlatform((db) =>
		db
			.update(s.orderCheckoutContexts)
			.set({ ipAddress: null, city: null })
			.where(and(lt(s.orderCheckoutContexts.createdAt, before), or(isNotNull(s.orderCheckoutContexts.ipAddress), isNotNull(s.orderCheckoutContexts.city))))
			.returning({ orderId: s.orderCheckoutContexts.orderId })
	);
	return rows.length;
}

export const OPS_EVENT_RETENTION_DAYS = 7;

/** System job: change notices are only needed to resume a dashboard stream; older ones are dropped. */
export async function pruneOpsEvents(deps: WorkerDeps): Promise<number> {
	const before = new Date(deps.now().getTime() - OPS_EVENT_RETENTION_DAYS * 86_400_000);
	const rows = await deps.db.withPlatform((db) => db.delete(s.opsEvents).where(lt(s.opsEvents.createdAt, before)).returning({ sequence: s.opsEvents.sequence }));
	return rows.length;
}
