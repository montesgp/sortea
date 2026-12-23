import { and, asc, count, countDistinct, createCampaign, desc, eq, gt, gte, inArray, lt, ne, or, publishOpsEvent, schema as s, sql, sum, type BuyerSnapshot, type SQL, type Tx } from '@sortea/db';
import {
	MAX_CHANCES_PER_UNIT,
	allowedTransitions,
	approvalSatisfied,
	awardOrders,
	balanceIsFinal,
	buildManifest,
	buyerNameSchema,
	campaignCreateSchema,
	campaignResult,
	campaignVideoSchema,
	campaignStatuses,
	canReopen,
	canTransition,
	couponsRunningLow,
	decideRuleChange,
	defaultEntryDigits,
	documentSearch,
	entriesPerUnitFromInput,
	expenseCategories,
	isCalendarDate,
	maskDocument,
	maskEmail,
	netSales,
	orderStatuses,
	PENDING_BUYER_LABEL,
	prizesCount,
	prizesEditable,
	publicContact,
	publicSocial,
	socialLinksSchema,
	serializeManifest,
	undatedStatuses,
	whatsappNumberSchema,
	zonedDayRange,
	type CampaignStatus
} from '@sortea/domain';
import { hashManifest, sha256Hex } from '@sortea/domain/server';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorType, isPlatformAdmin, requireAdmin, type AdminContext } from '../lib/admin-context';
import { audit } from '../lib/audit';
import { checkoutContextView } from '../lib/checkout-context';
import { campaignGate, demoPayments, latestRuleVersion, lockedRuleVersion, ORDER_TTL_MINUTES, reservedCoupons } from '../lib/campaign-state';
import { ApiError, notFound, parse } from '../lib/errors';
import { assertOwnMedia } from '../lib/media';
import { accountOf, assertNobodyPaid, deleteOrder, deletionBlocker, deletionBlockers, followContactName } from '../lib/order-manage';
import { saveSocial, saveWhatsApp } from '../lib/organization-contact';
import { appDrawCandidateCount, appDrawState, appDrawUnits, appPrizeUnits, campaignDateTime, publishedRounds, unresolvedAwardSlots, vacantSlots } from './awards';
import { videoChange } from './catalog-admin';
import { resendable } from './order-resend';
import { currentSequence } from './live';

const idParams = z.object({ id: z.uuid() });
const httpsUrl = z.url({ protocol: /^https$/ });

/** A "Desde"/"Hasta" day from a list filter; checked by `dayRange`, empty means none. */
const filterDay = z.string().trim().max(10).optional();

const ordersQuery = z.object({
	status: z.enum(orderStatuses).optional(),
	q: z.string().trim().max(40).optional(),
	from: filterDay,
	to: filterDay,
	page: z.coerce.number().int().min(1).max(500).default(1)
});

/** `?campaign=<id>` scopes the overview to one campaign (odd/tasks/campaign-finance.md S1); empty or absent is the whole organization. */
const overviewQuery = z.object({
	campaign: z.preprocess((value) => (value === '' ? undefined : value), z.uuid('Elegí una campaña de la lista').optional())
});

const auditActorTypes = ['admin', 'platform_admin', 'buyer', 'system', 'provider'] as const;

const auditQuery = z.object({
	action: z.string().trim().max(80).optional(),
	actor: z.enum(auditActorTypes).optional(),
	target: z.string().trim().max(100).optional(),
	from: filterDay,
	to: filterDay,
	page: z.coerce.number().int().min(1).max(10_000).default(1),
	limit: z.coerce.number().int().min(1).max(100).default(50)
});

/**
 * Condition for a creation date between two whole local days of the
 * organization (S3, S5), both inclusive, or a Spanish error for days that do
 * not exist or a reversed range.
 */
function dayRange(column: typeof s.orders.createdAt | typeof s.auditEvents.createdAt, from: string | undefined, to: string | undefined, timezone: string) {
	const days = { from: from || undefined, to: to || undefined };
	if ((days.from && !isCalendarDate(days.from)) || (days.to && !isCalendarDate(days.to))) {
		throw new ApiError(400, 'invalid_date', 'Ingresá fechas válidas (día, mes y año)');
	}
	if (days.from && days.to && days.from > days.to) {
		throw new ApiError(400, 'invalid_date_range', 'La fecha "Desde" no puede ser posterior a la fecha "Hasta"');
	}
	const { start, end } = zonedDayRange(days.from, days.to, timezone);
	return and(start ? gte(column, start) : undefined, end ? lt(column, end) : undefined);
}

/** Lowercases and drops Spanish accents in SQL, without the `unaccent` extension. */
const ACCENTED = 'áàäâéèëêíìïîóòöôúùüûñç';
const PLAIN = 'aaaaeeeeiiiioooouuuunc';
const fold = (value: SQL) => sql`translate(lower(${value}), ${ACCENTED}, ${PLAIN})`;

/**
 * "Juana P." in lists; a direct-link order waiting for its payment has no buyer yet (odd/tasks/direct-raffle-checkout.md S1),
 * and a Mercado Pago payer may come without a name.
 */
function listedBuyer(buyer: BuyerSnapshot | null): string {
	if (!buyer) return PENDING_BUYER_LABEL;
	const { firstName, lastName } = maskedName(buyer);
	return [firstName, lastName].filter(Boolean).join(' ') || 'Sin nombre';
}

/**
 * The name as lists and admins without `orders.pii` see it: the first name and the last name's initial.
 * A card holder's name is whole in the first name (odd/tasks/order-buyer-data.md S1), so its first word
 * is the first name and the next one gives the initial.
 */
function maskedName(buyer: BuyerSnapshot): { firstName: string; lastName: string } {
	const [firstName = '', ...rest] = buyer.nameSource === 'card' ? buyer.firstName.split(' ') : [buyer.firstName];
	const initial = (buyer.nameSource === 'card' ? rest.join(' ') : buyer.lastName).slice(0, 1);
	return { firstName, lastName: initial ? `${initial}.` : '' };
}

/** The masked email in lists; empty when there is none: no buyer yet, or a Mercado Pago payer who gave no email (S6). */
function listedEmail(buyer: BuyerSnapshot | null): string {
	return buyer?.email ? maskEmail(buyer.email) : '';
}

/**
 * Orders matching the list search (S4): the reference for every admin; the buyer's
 * first name, last name, full name or email only with `orders.pii` (ADR 0010), so
 * nobody else can confirm a stranger's email by trial. With it too, a DNI, CUIT or CUIL
 * finds the orders of the contact holding that identifier (odd/tasks/direct-raffle-checkout.md S12); a
 * person's CUIT or CUIL finds their DNI (odd/tasks/buyer-identity-dni.md S2).
 * An exact Mercado Pago operation number finds its order for every admin: it is no buyer data
 * (odd/tasks/order-buyer-data.md S2).
 */
function orderSearch(term: string, withBuyer: boolean) {
	const pattern = `%${term.replace(/[%_]/g, '').replace(/\s+/g, ' ')}%`;
	const byReference = sql`${s.orders.reference} ilike ${pattern}`;
	const byOperation = /^\d{1,20}$/.test(term)
		? sql`${s.orders.id} in (select ${s.payments.orderId} from ${s.payments} where ${s.payments.providerOperationId} = ${term})`
		: undefined;
	if (!withBuyer) return or(byReference, byOperation);
	const like = fold(sql`${pattern}`);
	const first = sql`(${s.orders.buyer} ->> 'firstName')`;
	const last = sql`(${s.orders.buyer} ->> 'lastName')`;
	const documents = documentSearch(term);
	const byDocument = documents.length
		? sql`${s.orders.contactId} in (select ${s.contactIdentifiers.contactId} from ${s.contactIdentifiers} where ${or(
				...documents.map((document) => and(eq(s.contactIdentifiers.documentType, document.type), eq(s.contactIdentifiers.documentNumber, document.number)))
			)})`
		: undefined;
	return or(
		byReference,
		byOperation,
		byDocument,
		sql`${fold(first)} like ${like}`,
		sql`${fold(last)} like ${like}`,
		sql`${fold(sql`${first} || ' ' || ${last}`)} like ${like}`,
		sql`${fold(sql`(${s.orders.buyer} ->> 'email')`)} like ${like}`
	);
}

const campaignPatch = z.object({
	title: z.string().trim().min(3).max(120).optional(),
	subtitle: z.string().trim().max(120).nullable().optional(),
	summary: z.string().trim().min(10).max(1200).optional(),
	streamUrl: httpsUrl.nullable().optional(),
	replayUrl: httpsUrl.nullable().optional(),
	/** Null clears a date, which only a campaign nobody sees yet may do (S5, owner feedback 2026-11-10). */
	opensAt: z.coerce.date().nullable().optional(),
	closesAt: z.coerce.date().nullable().optional(),
	drawAt: z.coerce.date().nullable().optional(),
	/** Presentation only, so it stays editable after the campaign opens (S9). */
	video: campaignVideoSchema.optional(),
	/** Products the campaign page shows; empty shows every active product. Presentation only too (2026-10-18b). */
	productIds: z
		.array(z.uuid())
		.max(50)
		.transform((ids) => [...new Set(ids)])
		.optional(),
	/** Which prize the first Quiniela match goes to (ADR 0014 §4, draw-room T2): an essential rule, frozen with the prizes. */
	awardOrder: z.enum(awardOrders).optional()
});

const approvalBody = z
	.object({
		status: z.enum(['pending', 'approved', 'rejected']),
		reference: z.string().trim().max(120).optional(),
		authority: z.string().trim().max(160).optional(),
		notes: z.string().trim().max(1000).optional()
	})
	.refine((value) => value.status !== 'approved' || (value.reference && value.authority), {
		message: 'Una aprobación necesita autoridad y número de referencia',
		path: ['reference']
	});

/** "Constancia en papel" (ADR 0015): the owner attests every required approval, or withdraws that statement. */
const paperAttestationBody = z.object({ attested: z.boolean() });

/** Approvals are decided before the campaign opens and stay fixed after that. */
function assertApprovalsEditable(status: CampaignStatus) {
	if (!['draft', 'review', 'published'].includes(status)) {
		throw new ApiError(409, 'approvals_locked', 'Las aprobaciones no se modifican con la campaña abierta');
	}
}

const rulesBody = z.object({
	/** Optional when a version exists: the chances table saves without retyping the text. */
	bodyMarkdown: z.string().trim().min(20).max(50_000).optional(),
	eligibility: z.object({ minAge: z.number().int().min(16).max(99), residency: z.string().max(120), excluded: z.array(z.string().max(200)).max(20) }).optional(),
	entriesPerUnit: z.record(z.uuid(), z.number().int().min(0).max(MAX_CHANCES_PER_UNIT)).optional(),
	maxEntriesPerIdentity: z.number().int().min(1).max(100_000).nullable().optional(),
	announcement: z.string().trim().max(2000).optional()
});

/** A new round after a vacancy (ADR 0014 §5): a new closing date and, optionally, a new draw or stream date. */
const reopenBody = z.object({
	closesAt: z.coerce.date('Indicá el nuevo cierre'),
	drawAt: z.coerce.date().nullable().optional()
});

const drawEventBody = z.object({
	kind: z.enum(['stream_scheduled', 'mechanism_recorded', 'act_published', 'result_published', 'note']),
	title: z.string().trim().min(3).max(160),
	detail: z.string().trim().max(4000).optional(),
	evidenceUrl: httpsUrl.optional(),
	occurredAt: z.coerce.date()
});

export async function adminRoutes(app: FastifyInstance) {
	const { deps } = app;

	app.get('/admin/session', async (request) => {
		const admin = await requireAdmin(request);
		return {
			user: { id: admin.identity.userId, email: admin.identity.email, alias: admin.identity.alias, assurance: admin.identity.assurance },
			role: admin.role,
			permissions: admin.permissions,
			// Platform staff, whatever role they also hold here: the panel links them to the platform console (checkout-insights S6).
			platformAdmin: admin.role === 'platform_superadmin' || (await isPlatformAdmin(request, admin.identity.userId)),
			organization: { id: admin.tenant.id, name: admin.tenant.name, slug: admin.tenant.slug, status: admin.tenant.status, timezone: admin.tenant.timezone, currency: admin.tenant.currency }
		};
	});

	/** Settings the organization edits itself (S5); the platform console edits the same values. */
	app.get('/admin/settings', async (request) => {
		const admin = await requireAdmin(request, 'settings.manage');
		const [org] = await deps.db.withTenant(admin.tenant.id, (tx) => tx.select({ settings: s.organizations.settings }).from(s.organizations));
		return { contact: publicContact(org!.settings.contact), social: publicSocial(org!.settings.social) };
	});

	app.put('/admin/settings/contact', async (request) => {
		const admin = await requireAdmin(request, 'settings.manage');
		const { whatsapp } = parse(z.object({ whatsapp: whatsappNumberSchema }), request.body);
		const contact = await deps.db.withTenant(admin.tenant.id, async (tx) => {
			const saved = await saveWhatsApp(tx, admin.tenant.id, whatsapp, deps.now());
			await audit(tx, { organizationId: admin.tenant.id, actorType: actorType(admin), actorId: admin.identity.userId, action: 'organization.contact_updated', targetType: 'organization', targetId: admin.tenant.id, metadata: { whatsapp: Boolean(whatsapp) } });
			return saved;
		});
		// The public site reads the contact from the cached tenant settings.
		app.tenants.invalidate();
		return { contact };
	});

	/** Social links shown on the public site (S8, 2026-10-18); an empty field removes that network. */
	app.put('/admin/settings/social', async (request) => {
		const admin = await requireAdmin(request, 'settings.manage');
		const links = parse(socialLinksSchema, request.body);
		const social = await deps.db.withTenant(admin.tenant.id, async (tx) => {
			const saved = await saveSocial(tx, admin.tenant.id, links, deps.now());
			await audit(tx, { organizationId: admin.tenant.id, actorType: actorType(admin), actorId: admin.identity.userId, action: 'organization.social_updated', targetType: 'organization', targetId: admin.tenant.id, metadata: { networks: Object.keys(saved) } });
			return saved;
		});
		app.tenants.invalidate();
		return { social };
	});

	/** Snapshot for the operations dashboard; the client re-requests it to resync (FR-OPS-01/02). */
	app.get('/admin/overview', async (request) => {
		const admin = await requireAdmin(request, 'dashboard.view');
		const { campaign } = parse(overviewQuery, request.query);
		return deps.db.withTenant(admin.tenant.id, (tx) => overview(tx, admin, deps.now(), campaign));
	});

	app.get('/admin/orders', async (request) => {
		const admin = await requireAdmin(request, 'orders.view');
		const query = parse(ordersQuery, request.query);
		const pageSize = 25;
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const filters = and(
				query.status ? eq(s.orders.status, query.status) : undefined,
				query.q ? orderSearch(query.q, admin.permissions.includes('orders.pii')) : undefined,
				dayRange(s.orders.createdAt, query.from, query.to, admin.tenant.timezone)
			);
			const [rows, [total]] = await Promise.all([
				tx
					.select()
					.from(s.orders)
					.where(filters)
					.orderBy(desc(s.orders.createdAt))
					.limit(pageSize)
					.offset((query.page - 1) * pageSize),
				tx.select({ value: count() }).from(s.orders).where(filters)
			]);
			// The owner deletes from the list (odd/tasks/owner-feedback-2026-11-27.md S1): one query tells the page's
			// rows that can go, and why an expired one stays. Mercado Pago is asked only when deleting.
			const blockers = admin.permissions.includes('orders.manage') ? await deletionBlockers(tx, rows) : null;
			return {
				orders: rows.map((order) => ({
					id: order.id,
					reference: order.reference,
					status: order.status,
					totalMinor: order.totalMinor,
					currency: order.currency,
					deliveryMethod: order.deliveryMethod,
					// Carrito or Enlace directo, and whether nothing could be sent for lack of an email (S6, S7).
					origin: order.origin,
					buyerEmailMissing: order.buyerEmailMissing,
					buyer: listedBuyer(order.buyer),
					email: listedEmail(order.buyer),
					// The province is coarse enough for lists; the city stays in the detail (S7).
					province: order.buyer?.province ?? null,
					createdAt: order.createdAt,
					paidAt: order.paidAt,
					...(blockers ? deletionFields(order.status, blockers.get(order.id) ?? null) : {})
				})),
				page: query.page,
				pageSize,
				total: total?.value ?? 0
			};
		});
	});

	app.get('/admin/orders/:id', async (request) => {
		const admin = await requireAdmin(request, 'orders.view');
		const { id } = parse(idParams, request.params);
		const showPii = admin.permissions.includes('orders.pii');
		// The purchase context (address, location, browser) is for platform staff only, never the organization's
		// roles, owners included (odd/tasks/checkout-insights.md S2, L3).
		const showContext = await isPlatformAdmin(request, admin.identity.userId);
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const [order] = await tx.select().from(s.orders).where(eq(s.orders.id, id));
			if (!order) throw notFound('Orden');
			const [items, payments, entries, [identifier], consents] = await Promise.all([
				tx.select().from(s.orderItems).where(eq(s.orderItems.orderId, id)),
				tx.select().from(s.payments).where(eq(s.payments.orderId, id)).orderBy(asc(s.payments.createdAt)),
				tx.select().from(s.participationEntries).where(eq(s.participationEntries.orderId, id)).orderBy(asc(s.participationEntries.entryNumber)),
				order.contactId ? tx.select().from(s.contactIdentifiers).where(eq(s.contactIdentifiers.contactId, order.contactId)) : [],
				// Every consent stored with the order, including a `winner_publicity` decision recorded before S3 (owner-feedback-2026-11-14).
				tx.select().from(s.contactConsents).where(eq(s.contactConsents.orderId, id))
			]);
			const [campaign] = order.campaignId
				? await tx.select({ entryDigits: s.campaigns.entryDigits, title: s.campaigns.title }).from(s.campaigns).where(eq(s.campaigns.id, order.campaignId))
				: [];
			const canResend = await resendable(tx, order);
			const deletionReason = admin.permissions.includes('orders.manage') ? await deletionBlocker(tx, order) : undefined;
			// The same person's other purchases identify them across receipts: buyer data (S13, ADR 0010).
			const person = showPii && order.contactId ? await personPurchases(tx, order.contactId, order.id) : null;
			if (showPii) {
				await audit(tx, { organizationId: admin.tenant.id, actorType: actorType(admin), actorId: admin.identity.userId, action: 'order.pii_viewed', targetType: 'order', targetId: id });
			}
			return {
				id: order.id,
				reference: order.reference,
				status: order.status,
				currency: order.currency,
				subtotalMinor: order.subtotalMinor,
				deliveryFeeMinor: order.deliveryFeeMinor,
				totalMinor: order.totalMinor,
				deliveryMethod: order.deliveryMethod,
				createdAt: order.createdAt,
				paidAt: order.paidAt,
				origin: order.origin,
				/** Paid without an email to send the purchase to: nothing was sent (S6). */
				buyerEmailMissing: order.buyerEmailMissing,
				piiVisible: showPii,
				/** A direct-link order waiting for its payment has none yet (S1); the owner sets a name only on one that has (S3). */
				hasBuyer: order.buyer !== null,
				// Where a direct-link name came from is no buyer data, so every admin sees it (odd/tasks/order-buyer-data.md S1).
				buyer: !order.buyer
					? { firstName: PENDING_BUYER_LABEL, lastName: '', email: '', phone: null, province: null, city: null, document: null, address: null }
					: showPii
						? {
								...order.buyer,
								nameSource: order.buyer.nameSource ?? null,
								email: order.buyer.email ?? '',
								province: order.buyer.province ?? null,
								city: order.buyer.city ?? null,
								document: identifier ? `${identifier.documentType} ${identifier.documentNumber}` : null,
								address: order.deliveryAddress
							}
						: {
								...maskedName(order.buyer),
								nameSource: order.buyer.nameSource ?? null,
								email: listedEmail(order.buyer),
								phone: null,
								province: order.buyer.province ?? null,
								city: null,
								document: identifier ? `${identifier.documentType} ${maskDocument(identifier.documentNumber)}` : null,
								address: null
							},
				items: items.map((item) => ({ name: item.name, kind: item.kind, quantity: item.quantity, unitPriceMinor: item.unitPriceMinor, lineTotalMinor: item.lineTotalMinor })),
				payments: payments.map((payment) => ({
					providerPaymentId: payment.providerPaymentId,
					/** The Mercado Pago operation number, to find the payment in the account's activity (S2); null until known. */
					operationId: payment.providerOperationId,
					status: payment.status,
					statusDetail: payment.statusDetail,
					amountMinor: payment.amountMinor,
					approvedAt: payment.approvedAt,
					updatedAt: payment.updatedAt
				})),
				entries: entries.map((entry) => ({ number: entry.entryNumber, status: entry.status })),
				entryDigits: campaign?.entryDigits ?? defaultEntryDigits,
				/** The campaign the coupons belong to (owner feedback 2026-11-11b, S9). */
				campaignTitle: campaign?.title ?? null,
				consents: consents.map((consent) => ({ purpose: consent.purpose, granted: consent.granted, policyVersion: consent.policyVersion, recordedAt: consent.recordedAt })),
				/** Whether its purchase email can be sent again, with `orders.resend` (odd/tasks/checkout-two-steps.md S5). */
				resendable: canResend,
				/** Whether the owner may delete it, or why not (odd/tasks/order-buyer-data.md S4); null without `orders.manage`. */
				deletion: deletionReason === undefined ? null : { allowed: deletionReason === null, reason: deletionReason },
				/** The buyer's other orders and every chance they hold, only with `orders.pii`; null otherwise (S13). */
				person,
				/** How the buyer reached the payment, only for platform admins; null otherwise or when not recorded (checkout-insights S2). */
				checkoutContext: showContext ? await checkoutContextView(tx, order.id) : null
			};
		});
	});

	/**
	 * The owner sets the buyer's first and last name by hand (odd/tasks/order-buyer-data.md S3): a direct-link
	 * payer Mercado Pago gave no name for, a card holder's name, or a typo on a cart order. Whoever writes
	 * the name sees it, so it takes `orders.pii` too. The order keeps `nameSource: 'manual'`, which nothing
	 * read from Mercado Pago replaces; the contact follows only when its name was this order's alone
	 * (`followContactName`). The audit records where the name came from before, never the names.
	 */
	app.patch('/admin/orders/:id/buyer-name', async (request) => {
		const admin = await requireAdmin(request, 'orders.manage');
		admin.assert('orders.pii');
		const { id } = parse(idParams, request.params);
		const name = parse(buyerNameSchema, request.body, (issues) => new ApiError(400, 'invalid_name', issues[0]?.message ?? 'Revisá el nombre y el apellido'));
		const now = deps.now();
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const [order] = await tx.select().from(s.orders).where(eq(s.orders.id, id)).for('update');
			if (!order) throw notFound('Orden');
			const { buyer, contactId } = order;
			if (!buyer || !contactId) {
				throw new ApiError(409, 'order_without_buyer', 'Este pedido todavía no tiene comprador: el nombre se carga cuando se acredita el pago.');
			}
			await tx
				.update(s.orders)
				.set({ buyer: { ...buyer, firstName: name.firstName, lastName: name.lastName, nameSource: 'manual' }, updatedAt: now })
				.where(eq(s.orders.id, order.id));
			const contactNameUpdated = await followContactName(tx, { id: order.id, contactId }, buyer, name, now);
			await audit(tx, {
				organizationId: admin.tenant.id,
				actorType: actorType(admin),
				actorId: admin.identity.userId,
				action: 'order.buyer_name_set',
				targetType: 'order',
				targetId: order.id,
				metadata: { previousSource: buyer.nameSource ?? null, contactNameUpdated }
			});
			await publishOpsEvent(tx, admin.tenant.id, 'order.updated', order.id);
			return { firstName: name.firstName, lastName: name.lastName, nameSource: 'manual' as const, contactNameUpdated };
		});
	});

	/**
	 * The owner deletes an expired order nothing depends on (odd/tasks/order-buyer-data.md S4, L3), with its
	 * items, tracking attributions and signed consents (odd/tasks/hotfix-2026-11-28.md S1), in one transaction.
	 * Anything that is evidence (a payment, coupons, a reconciliation difference, download links, a Consultar
	 * session) keeps it, and the refusal says which (`deletionBlocker`). Then Mercado Pago must say nobody
	 * tried to pay it (`assertNobodyPaid`), read outside the transaction; the deletion checks the database
	 * again under lock. Its audit events and Mercado Pago notifications stay; the audit counts the consents.
	 */
	app.delete('/admin/orders/:id', async (request) => {
		const admin = await requireAdmin(request, 'orders.manage');
		const { id } = parse(idParams, request.params);
		const checked = await deps.db.withTenant(admin.tenant.id, async (tx) => {
			const [order] = await tx.select().from(s.orders).where(eq(s.orders.id, id));
			if (!order) throw notFound('Orden');
			const reason = await deletionBlocker(tx, order);
			if (reason) throw new ApiError(409, 'order_not_deletable', reason);
			// An order whose Mercado Pago order was never created has nothing to ask about.
			return order.providerCheckoutId ? { checkoutId: order.providerCheckoutId, account: await accountOf(tx, admin.tenant.id, deps.keyRing, order) } : null;
		});
		if (checked) await assertNobodyPaid(deps.payments, checked.account, checked.checkoutId);
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			// Locked, so a late payment confirmation waits and then finds no order, or this finds its payment.
			const [order] = await tx.select().from(s.orders).where(eq(s.orders.id, id)).for('update');
			if (!order) throw notFound('Orden');
			const reason = await deletionBlocker(tx, order);
			if (reason) throw new ApiError(409, 'order_not_deletable', reason);
			if (order.providerCheckoutId !== (checked?.checkoutId ?? null)) {
				throw new ApiError(409, 'order_changed', 'El pedido cambió mientras lo revisábamos. Probá de nuevo.');
			}
			const { consentsDeleted } = await deleteOrder(tx, order.id);
			await audit(tx, {
				organizationId: admin.tenant.id,
				actorType: actorType(admin),
				actorId: admin.identity.userId,
				action: 'order.deleted',
				targetType: 'order',
				targetId: order.id,
				metadata: { reference: order.reference, origin: order.origin, createdAt: order.createdAt.toISOString(), consentsDeleted }
			});
			await publishOpsEvent(tx, admin.tenant.id, 'order.updated', order.id);
			return { deleted: true, reference: order.reference };
		});
	});

	app.get('/admin/campaigns', async (request) => {
		const admin = await requireAdmin(request, 'campaigns.view');
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const campaigns = await tx.select().from(s.campaigns).orderBy(desc(s.campaigns.createdAt));
			const entries = await tx
				.select({ campaignId: s.participationEntries.campaignId, value: count() })
				.from(s.participationEntries)
				.where(eq(s.participationEntries.status, 'eligible'))
				.groupBy(s.participationEntries.campaignId);
			return {
				campaigns: campaigns.map((campaign) => ({
					id: campaign.id,
					slug: campaign.slug,
					title: campaign.title,
					status: campaign.status,
					isDemo: campaign.isDemo,
					opensAt: campaign.opensAt,
					closesAt: campaign.closesAt,
					entries: entries.find((row) => row.campaignId === campaign.id)?.value ?? 0
				}))
			};
		});
	});

	/**
	 * A new campaign, always a draft that is neither open nor a demo (S5, owner
	 * feedback 2026-11-10). It is built like a client pack's (createCampaign):
	 * its approvals pending, version 1 of the rules in draft with the chances of
	 * the chosen products. Prizes are added afterwards; it opens only through
	 * the compliance gate, once it has dates.
	 */
	app.post('/admin/campaigns', async (request, reply) => {
		const admin = await requireAdmin(request, 'campaigns.manage');
		const body = parseCampaignCreate(request.body);
		const slugTaken = () => fieldError(409, 'slug_taken', 'slug', 'Ya hay una campaña con esa dirección');
		const detail = await deps.db.withTenant(admin.tenant.id, async (tx) => {
			const [taken] = await tx.select({ id: s.campaigns.id }).from(s.campaigns).where(eq(s.campaigns.slug, body.slug));
			if (taken) throw slugTaken();
			const productIds = Object.keys(body.chancesPerProduct);
			if (productIds.length > 0) {
				// RLS scopes the query to the tenant, so another organization's product is simply not found.
				const found = await tx.select({ id: s.products.id }).from(s.products).where(inArray(s.products.id, productIds));
				if (found.length !== productIds.length) throw fieldError(400, 'unknown_product', 'chancesPerProduct', 'Elegí productos de tu catálogo');
			}
			const variants = productIds.length
				? await tx.select({ id: s.productVariants.id, productId: s.productVariants.productId }).from(s.productVariants).where(inArray(s.productVariants.productId, productIds))
				: [];
			const id = await createCampaign(tx, admin.tenant.id, {
				slug: body.slug,
				title: body.title,
				subtitle: body.subtitle,
				summary: body.summary,
				status: 'draft',
				timezone: body.timezone ?? admin.tenant.timezone,
				opensAt: body.opensAt,
				closesAt: body.closesAt,
				drawAt: body.drawAt,
				isDemo: false,
				seo: body.seo,
				awardOrder: body.awardOrder,
				rulesMarkdown: body.rulesMarkdown,
				eligibility: { ...body.eligibility, excluded: [] },
				entriesPerUnit: Object.fromEntries(variants.map((variant) => [variant.id, body.chancesPerProduct[variant.productId]!]))
			});
			await audit(tx, {
				organizationId: admin.tenant.id,
				actorType: actorType(admin),
				actorId: admin.identity.userId,
				action: 'campaign.created',
				targetType: 'campaign',
				targetId: id,
				metadata: { slug: body.slug, dated: Boolean(body.opensAt && body.closesAt) }
			});
			await publishOpsEvent(tx, admin.tenant.id, 'campaign.updated', id);
			return campaignDetail(tx, id, deps.now(), deps.config.COMPLIANCE_DEMO);
		}).catch((error: unknown) => {
			// Two simultaneous creations both pass the check above; the unique index decides.
			throw violates(error, 'campaigns_slug_uq') ? slugTaken() : error;
		});
		return reply.status(201).send(detail);
	});

	app.get('/admin/campaigns/:id', async (request) => {
		const admin = await requireAdmin(request, 'campaigns.view');
		const { id } = parse(idParams, request.params);
		return deps.db.withTenant(admin.tenant.id, (tx) => campaignDetail(tx, id, deps.now(), deps.config.COMPLIANCE_DEMO));
	});

	app.patch('/admin/campaigns/:id', async (request) => {
		const admin = await requireAdmin(request, 'campaigns.manage');
		const { id } = parse(idParams, request.params);
		const parsed = parse(campaignPatch, request.body);
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const campaign = await loadCampaign(tx, id, true);
			// The award order is part of what the rules promise: it changes only while the prizes can (FR-CAMP-06; draw-room T2).
			const { awardOrder, ...rest } = parsed;
			const changesOrder = awardOrder !== undefined && awardOrder !== campaign.awardOrder;
			if (changesOrder && !prizesEditable(campaign.status)) {
				throw new ApiError(409, 'award_order_locked', 'El orden de adjudicación queda fijo cuando la campaña abre: forma parte de lo publicado en las bases');
			}
			const body = changesOrder ? { ...rest, awardOrder } : rest;
			if (body.video) await assertOwnMedia(tx, admin.tenant.id, body.video);
			if (body.productIds?.length) {
				const found = await tx.select({ id: s.products.id }).from(s.products).where(inArray(s.products.id, body.productIds));
				if (found.length !== body.productIds.length) throw new ApiError(400, 'unknown_product', 'Elegí productos de tu catálogo');
			}
			const changesSchedule = body.opensAt !== undefined || body.closesAt !== undefined;
			if (changesSchedule && !['draft', 'review', 'published'].includes(campaign.status)) {
				throw new ApiError(409, 'schedule_locked', 'Las fechas quedan fijas cuando la campaña abre. Publicá una nueva versión de las bases');
			}
			const opensAt = body.opensAt === undefined ? campaign.opensAt : body.opensAt;
			const closesAt = body.closesAt === undefined ? campaign.closesAt : body.closesAt;
			if ((!opensAt || !closesAt) && !(undatedStatuses as readonly CampaignStatus[]).includes(campaign.status)) {
				throw new ApiError(409, 'missing_schedule', 'Una campaña publicada necesita su apertura y su cierre');
			}
			if (opensAt && closesAt && closesAt <= opensAt) throw new ApiError(400, 'invalid_schedule', 'El cierre tiene que ser posterior a la apertura');
			await tx.update(s.campaigns).set({ ...body, updatedAt: deps.now() }).where(eq(s.campaigns.id, id));
			await audit(tx, { organizationId: admin.tenant.id, actorType: actorType(admin), actorId: admin.identity.userId, action: 'campaign.updated', targetType: 'campaign', targetId: id, metadata: { fields: Object.keys(body), ...videoChange(campaign.video, body.video) } });
			await publishOpsEvent(tx, admin.tenant.id, 'campaign.updated', id);
			return campaignDetail(tx, id, deps.now(), deps.config.COMPLIANCE_DEMO);
		});
	});

	app.post('/admin/campaigns/:id/transition', async (request) => {
		const admin = await requireAdmin(request, 'campaigns.manage');
		const { id } = parse(idParams, request.params);
		const { to } = parse(z.object({ to: z.enum(campaignStatuses) }), request.body);
		if (to === 'closed') throw new ApiError(400, 'use_close', 'Para cerrar la campaña usá la acción Cerrar y publicar manifiesto');
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const campaign = await loadCampaign(tx, id, true);
			const [gate, locked, latest, [prizeCount], manifests] = await Promise.all([
				campaignGate(tx, campaign, deps.config.COMPLIANCE_DEMO),
				lockedRuleVersion(tx, id),
				latestRuleVersion(tx, id),
				tx.select({ value: count() }).from(s.prizes).where(eq(s.prizes.campaignId, id)),
				// The current round's manifest: each round is awarded against its own (ADR 0014 §5).
				tx
					.select({ id: s.drawManifests.id })
					.from(s.drawManifests)
					.where(and(eq(s.drawManifests.campaignId, id), eq(s.drawManifests.round, campaign.currentRound)))
			]);
			const draftToLock = !locked && latest?.status === 'draft' ? latest : null;
			const result = canTransition(campaign.status, to, {
				gate,
				hasLockedRuleVersion: Boolean(locked ?? draftToLock),
				prizeCount: prizeCount?.value ?? 0,
				opensAt: campaign.opensAt,
				closesAt: campaign.closesAt,
				now: deps.now(),
				hasPublishedManifest: manifests.length > 0,
				unresolvedAwardSlots: to === 'fulfilled' ? await unresolvedAwardSlots(tx, id) : undefined,
				// Vacant units and Quiniela units whose winner was passed over: both are drawn in the app (draw-room T3, S5);
				// so are the units an `app` prize still has to draw (draw-room T8).
				vacantSlots: to === 'fulfilled' ? (await appDrawUnits(tx, id)).length + (await appPrizeUnits(tx, id)).length : undefined
			});
			if (!result.ok) {
				// A vacancy names its way forward: the in-app draw while it can still give a winner, else declaring the unit void (T13).
				const reason = result.reason === 'prizes_vacant' ? await vacancyReason(tx, campaign) : result.reason;
				throw new ApiError(409, result.reason, transitionMessage(reason), { missing: gate.missing, rejected: gate.rejected });
			}

			if (to === 'open' && draftToLock) {
				// Opening freezes the essential rules (FR-CAMP-06).
				await tx
					.update(s.campaignRuleVersions)
					.set({ status: 'locked', lockedAt: deps.now(), approvedBy: admin.identity.userId, contentHash: sha256Hex(draftToLock.bodyMarkdown) })
					.where(eq(s.campaignRuleVersions.id, draftToLock.id));
			}
			await tx.update(s.campaigns).set({ status: to, updatedAt: deps.now() }).where(eq(s.campaigns.id, id));
			if (to === 'open') {
				await tx.insert(s.drawEvents).values({ organizationId: admin.tenant.id, campaignId: id, kind: 'opened', title: 'Campaña abierta y bases bloqueadas', occurredAt: deps.now(), recordedBy: admin.identity.userId });
			}
			await audit(tx, { organizationId: admin.tenant.id, actorType: actorType(admin), actorId: admin.identity.userId, action: 'campaign.transition', targetType: 'campaign', targetId: id, metadata: { from: campaign.status, to } });
			await publishOpsEvent(tx, admin.tenant.id, 'campaign.updated', id);
			return campaignDetail(tx, id, deps.now(), deps.config.COMPLIANCE_DEMO);
		});
	});

	/**
	 * Reopens an awarding campaign for a new round when its Quiniela draw left a
	 * unit vacant (ADR 0014 §5). The same gate as opening, the locked rules as
	 * they are, a new closing date, and a public announcement of what is vacant.
	 */
	app.post('/admin/campaigns/:id/reopen', async (request) => {
		const admin = await requireAdmin(request, 'campaigns.manage');
		const { id } = parse(idParams, request.params);
		const body = parse(reopenBody, request.body);
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const campaign = await loadCampaign(tx, id, true);
			const now = deps.now();
			const [gate, locked, vacant, [draw], published] = await Promise.all([
				campaignGate(tx, campaign, deps.config.COMPLIANCE_DEMO),
				lockedRuleVersion(tx, id),
				vacantSlots(tx, id),
				tx
					.select({ id: s.quinielaDraws.id })
					.from(s.quinielaDraws)
					.where(and(eq(s.quinielaDraws.campaignId, id), eq(s.quinielaDraws.round, campaign.currentRound))),
				publishedRounds(tx, id)
			]);
			const drawAt = body.drawAt ?? null;
			const result = canReopen(campaign.status, {
				gate,
				hasLockedRuleVersion: Boolean(locked),
				roundDrawRecorded: Boolean(draw),
				// A round's results are published before the next one opens, so they stay attached to it.
				roundResultsPublished: published.has(campaign.currentRound),
				vacantSlots: vacant.length,
				now,
				closesAt: body.closesAt,
				drawAt
			});
			if (!result.ok) throw new ApiError(409, result.reason, reopenMessage(result.reason), { missing: gate.missing, rejected: gate.rejected });

			const round = campaign.currentRound + 1;
			// The previous draw date is behind us; only a newly announced one is kept.
			await tx.update(s.campaigns).set({ status: 'open', currentRound: round, closesAt: body.closesAt, drawAt, updatedAt: now }).where(eq(s.campaigns.id, id));
			const [day, time] = campaignDateTime(body.closesAt, campaign.timezone).split(' ');
			await tx.insert(s.drawEvents).values({
				organizationId: admin.tenant.id,
				campaignId: id,
				kind: 'round_opened',
				round,
				title: `Ronda ${round} abierta`,
				detail: `Cierra el ${day} a las ${time}. Premios vacantes que se sortean en esta ronda: ${vacantList(vacant)}.`,
				occurredAt: now,
				recordedBy: admin.identity.userId
			});
			await audit(tx, {
				organizationId: admin.tenant.id,
				actorType: actorType(admin),
				actorId: admin.identity.userId,
				action: 'campaign.reopened',
				targetType: 'campaign',
				targetId: id,
				metadata: { round, closesAt: body.closesAt.toISOString(), drawAt: drawAt?.toISOString() ?? null, vacant: vacant.map(({ prize, slot }) => ({ prize, slot })) }
			});
			await publishOpsEvent(tx, admin.tenant.id, 'campaign.updated', id);
			return campaignDetail(tx, id, now, deps.config.COMPLIANCE_DEMO);
		});
	});

	app.put('/admin/campaigns/:id/approvals/:kind', async (request) => {
		const admin = await requireAdmin(request, 'campaigns.approve');
		const { id, kind } = parse(z.object({ id: z.uuid(), kind: z.enum(['legal', 'psp']) }), request.params);
		const body = parse(approvalBody, request.body);
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const campaign = await loadCampaign(tx, id, true);
			assertApprovalsEditable(campaign.status);
			const values = {
				status: body.status,
				basis: 'document' as const,
				reference: body.reference ?? null,
				authority: body.authority ?? null,
				notes: body.notes ?? null,
				decidedAt: body.status === 'pending' ? null : deps.now(),
				decidedBy: body.status === 'pending' ? null : admin.identity.userId
			};
			await tx
				.insert(s.campaignApprovals)
				.values({ organizationId: admin.tenant.id, campaignId: id, kind, ...values })
				.onConflictDoUpdate({ target: [s.campaignApprovals.campaignId, s.campaignApprovals.kind], set: values });
			await audit(tx, { organizationId: admin.tenant.id, actorType: actorType(admin), actorId: admin.identity.userId, action: 'campaign.approval_recorded', targetType: 'campaign', targetId: id, metadata: { kind, status: body.status, reference: body.reference ?? null } });
			await publishOpsEvent(tx, admin.tenant.id, 'campaign.updated', id);
			return campaignDetail(tx, id, deps.now(), deps.config.COMPLIANCE_DEMO);
		});
	});

	/**
	 * ADR 0015: the owner states that the paper documentation of every required
	 * approval exists. Approvals already recorded with a reference stay as they
	 * are; the rest become approved on paper, with no reference or authority
	 * invented. Withdrawing the statement returns only the paper ones to pending.
	 */
	app.put('/admin/campaigns/:id/paper-attestation', async (request) => {
		const admin = await requireAdmin(request, 'campaigns.approve');
		const { id } = parse(idParams, request.params);
		const { attested } = parse(paperAttestationBody, request.body);
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const campaign = await loadCampaign(tx, id, true);
			assertApprovalsEditable(campaign.status);
			const approvals = await tx.select().from(s.campaignApprovals).where(eq(s.campaignApprovals.campaignId, id));
			const actor = { organizationId: admin.tenant.id, actorType: actorType(admin), actorId: admin.identity.userId, targetType: 'campaign', targetId: id } as const;
			if (attested) {
				const affected = campaign.requiredApprovals.filter((kind) => {
					const approval = approvals.find((candidate) => candidate.kind === kind);
					return !approval || (approval.basis !== 'paper' && !approvalSatisfied(approval));
				});
				if (affected.length > 0) {
					const values = { status: 'approved' as const, basis: 'paper' as const, decidedAt: deps.now(), decidedBy: admin.identity.userId };
					for (const kind of affected) {
						await tx
							.insert(s.campaignApprovals)
							.values({ organizationId: admin.tenant.id, campaignId: id, kind, ...values })
							.onConflictDoUpdate({ target: [s.campaignApprovals.campaignId, s.campaignApprovals.kind], set: values });
					}
					const previous = Object.fromEntries(affected.map((kind) => [kind, approvals.find((candidate) => candidate.kind === kind)?.status ?? 'pending']));
					await audit(tx, { ...actor, action: 'campaign.approvals_attested', metadata: { kinds: affected, previous } });
				}
			} else {
				const affected = approvals.filter((approval) => approval.basis === 'paper').map((approval) => approval.kind);
				if (affected.length > 0) {
					await tx
						.update(s.campaignApprovals)
						.set({ status: 'pending', basis: 'document', decidedAt: null, decidedBy: null })
						.where(and(eq(s.campaignApprovals.campaignId, id), eq(s.campaignApprovals.basis, 'paper')));
					await audit(tx, { ...actor, action: 'campaign.approvals_attestation_cleared', metadata: { kinds: [...affected].sort() } });
				}
			}
			await publishOpsEvent(tx, admin.tenant.id, 'campaign.updated', id);
			return campaignDetail(tx, id, deps.now(), deps.config.COMPLIANCE_DEMO);
		});
	});

	app.put('/admin/campaigns/:id/rules', async (request) => {
		const admin = await requireAdmin(request, 'campaigns.manage');
		const { id } = parse(idParams, request.params);
		const body = parse(rulesBody, request.body);
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const campaign = await loadCampaign(tx, id, true);
			const decision = decideRuleChange(campaign.status, { approvedBy: admin.identity.userId, announcement: body.announcement ?? null });
			if (!decision.allowed) {
				throw new ApiError(409, decision.reason, decision.reason === 'campaign_finished' ? 'La campaña terminó; sus bases ya no cambian' : 'Con la campaña abierta, un cambio necesita un anuncio público');
			}
			const latest = await latestRuleVersion(tx, id);
			const base = latest ?? null;
			const bodyMarkdown = body.bodyMarkdown ?? base?.bodyMarkdown;
			if (!bodyMarkdown) throw new ApiError(400, 'rules_body_required', 'Cargá el texto de las bases');
			if (body.entriesPerUnit) await assertOwnVariants(tx, Object.keys(body.entriesPerUnit));
			const entryRule = {
				mode: 'per_unit' as const,
				entriesPerUnit: body.entriesPerUnit ? entriesPerUnitFromInput(body.entriesPerUnit) : (base?.entryRule.entriesPerUnit ?? {}),
				maxEntriesPerIdentity: body.maxEntriesPerIdentity === undefined ? (base?.entryRule.maxEntriesPerIdentity ?? null) : body.maxEntriesPerIdentity
			};
			const eligibility = body.eligibility ?? base?.eligibility ?? { minAge: 18, residency: 'República Argentina', excluded: [] };

			if (decision.mode === 'edit_draft' && latest?.status === 'draft') {
				await tx
					.update(s.campaignRuleVersions)
					.set({ bodyMarkdown, eligibility, entryRule, contentHash: sha256Hex(bodyMarkdown) })
					.where(eq(s.campaignRuleVersions.id, latest.id));
			} else {
				if (decision.mode === 'new_version') {
					await tx
						.update(s.campaignRuleVersions)
						.set({ status: 'superseded' })
						.where(and(eq(s.campaignRuleVersions.campaignId, id), eq(s.campaignRuleVersions.status, 'locked')));
				}
				const version = (latest?.version ?? 0) + 1;
				await tx.insert(s.campaignRuleVersions).values({
					organizationId: admin.tenant.id,
					campaignId: id,
					version,
					status: decision.mode === 'new_version' ? 'locked' : 'draft',
					bodyMarkdown,
					eligibility,
					entryRule,
					contentHash: sha256Hex(bodyMarkdown),
					lockedAt: decision.mode === 'new_version' ? deps.now() : null,
					approvedBy: decision.mode === 'new_version' ? admin.identity.userId : null,
					announcement: body.announcement ?? null
				});
				if (decision.mode === 'new_version') {
					await tx.insert(s.drawEvents).values({
						organizationId: admin.tenant.id,
						campaignId: id,
						kind: 'rules_updated',
						title: `Nueva versión ${version} de las bases`,
						detail: body.announcement ?? null,
						occurredAt: deps.now(),
						recordedBy: admin.identity.userId
					});
				}
			}
			await audit(tx, { organizationId: admin.tenant.id, actorType: actorType(admin), actorId: admin.identity.userId, action: `campaign.rules_${decision.mode}`, targetType: 'campaign', targetId: id });
			await publishOpsEvent(tx, admin.tenant.id, 'campaign.updated', id);
			return campaignDetail(tx, id, deps.now(), deps.config.COMPLIANCE_DEMO);
		});
	});

	/**
	 * Close: freeze the eligible list, publish its manifest and SHA-256 before
	 * any selection happens (DRAW-INTEGRITY 3-4). Allowed only once every order
	 * created before the close could have settled.
	 */
	app.post('/admin/campaigns/:id/close', async (request) => {
		const admin = await requireAdmin(request, 'campaigns.manage');
		const { id } = parse(idParams, request.params);
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const campaign = await loadCampaign(tx, id, true);
			// An open campaign always has its dates (campaigns_schedule_check).
			if (campaign.status !== 'open' || !campaign.closesAt) throw new ApiError(409, 'invalid_transition', 'Solo se cierra una campaña abierta');
			const settleAt = new Date(campaign.closesAt.getTime() + ORDER_TTL_MINUTES * 60_000);
			if (deps.now() < settleAt) {
				throw new ApiError(409, 'payments_in_transit', `Se puede cerrar desde ${settleAt.toISOString()}, cuando vencen los pagos iniciados antes del cierre`);
			}
			const rule = await lockedRuleVersion(tx, id);
			const entries = await tx
				.select({ entryNumber: s.participationEntries.entryNumber, holder: s.participationEntries.holderPseudonym, status: s.participationEntries.status })
				.from(s.participationEntries)
				.where(eq(s.participationEntries.campaignId, id));
			// Every coupon of the campaign, from every round so far: they all keep playing (ADR 0014 §5).
			const round = campaign.currentRound;
			const manifest = buildManifest({ campaignId: id, round, ruleVersion: rule?.version ?? 0, entryDigits: campaign.entryDigits, closedAt: campaign.closesAt, entries });
			const content = serializeManifest(manifest);
			const hash = hashManifest(manifest);
			await tx.insert(s.drawManifests).values({
				organizationId: admin.tenant.id,
				campaignId: id,
				round,
				ruleVersion: manifest.header.ruleVersion,
				sha256: hash,
				content,
				eligibleCount: manifest.header.eligibleCount,
				voidCount: manifest.header.voidCount,
				closedAt: campaign.closesAt,
				publishedAt: deps.now()
			});
			await tx.update(s.campaigns).set({ status: 'closed', updatedAt: deps.now() }).where(eq(s.campaigns.id, id));
			await tx.insert(s.drawEvents).values({
				organizationId: admin.tenant.id,
				campaignId: id,
				kind: 'manifest_published',
				round,
				title: round > 1 ? `Lista de participaciones de la ronda ${round} congelada y publicada` : 'Lista de participaciones congelada y publicada',
				detail: `SHA-256 ${hash} · ${manifest.header.eligibleCount} participaciones válidas`,
				occurredAt: deps.now(),
				recordedBy: admin.identity.userId
			});
			await audit(tx, { organizationId: admin.tenant.id, actorType: actorType(admin), actorId: admin.identity.userId, action: 'campaign.closed', targetType: 'campaign', targetId: id, metadata: { sha256: hash, round } });
			await publishOpsEvent(tx, admin.tenant.id, 'campaign.updated', id);
			return campaignDetail(tx, id, deps.now(), deps.config.COMPLIANCE_DEMO);
		});
	});

	app.post('/admin/campaigns/:id/draw-events', async (request) => {
		const admin = await requireAdmin(request, 'campaigns.operate');
		const { id } = parse(idParams, request.params);
		const body = parse(drawEventBody, request.body);
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const campaign = await loadCampaign(tx, id);
			// Each entry belongs to the current round. After the first, results are published only once the round's draw is recorded (ADR 0014 §5).
			if (body.kind === 'result_published' && campaign.currentRound > 1) {
				const [draw] = await tx
					.select({ id: s.quinielaDraws.id })
					.from(s.quinielaDraws)
					.where(and(eq(s.quinielaDraws.campaignId, id), eq(s.quinielaDraws.round, campaign.currentRound)));
				if (!draw) throw new ApiError(409, 'draw_pending', 'Los resultados de esta ronda se publican después de registrar su sorteo de la Quiniela');
			}
			await tx.insert(s.drawEvents).values({
				organizationId: admin.tenant.id,
				campaignId: id,
				round: campaign.currentRound,
				kind: body.kind,
				title: body.title,
				detail: body.detail ?? null,
				evidenceUrl: body.evidenceUrl ?? null,
				occurredAt: body.occurredAt,
				recordedBy: admin.identity.userId
			});
			await audit(tx, { organizationId: admin.tenant.id, actorType: actorType(admin), actorId: admin.identity.userId, action: 'campaign.draw_event', targetType: 'campaign', targetId: id, metadata: { kind: body.kind } });
			await publishOpsEvent(tx, admin.tenant.id, 'campaign.updated', id);
			return campaignDetail(tx, id, deps.now(), deps.config.COMPLIANCE_DEMO);
		});
	});

	app.get('/admin/audit', async (request) => {
		const admin = await requireAdmin(request, 'audit.view');
		const query = parse(auditQuery, request.query);
		const filters = and(
			query.action ? eq(s.auditEvents.action, query.action) : undefined,
			query.actor ? eq(s.auditEvents.actorType, query.actor) : undefined,
			query.target ? eq(s.auditEvents.targetId, query.target) : undefined,
			dayRange(s.auditEvents.createdAt, query.from, query.to, admin.tenant.timezone)
		);
		return deps.db.withTenant(admin.tenant.id, async (tx) => {
			const [rows, [total], actions] = await Promise.all([
				tx
					.select()
					.from(s.auditEvents)
					.where(filters)
					// The id breaks ties between events written in the same instant, so pages never repeat or skip one.
					.orderBy(desc(s.auditEvents.createdAt), desc(s.auditEvents.id))
					.limit(query.limit)
					.offset((query.page - 1) * query.limit),
				tx.select({ value: count() }).from(s.auditEvents).where(filters),
				tx.selectDistinct({ action: s.auditEvents.action }).from(s.auditEvents).orderBy(asc(s.auditEvents.action))
			]);
			return {
				// Actor ids stay out of the list: it shows what happened, not who the person was.
				events: rows.map((row) => ({ action: row.action, actorType: row.actorType, targetType: row.targetType, targetId: row.targetId, metadata: row.metadata, createdAt: row.createdAt })),
				page: query.page,
				pageSize: query.limit,
				total: total?.value ?? 0,
				actions: actions.map((row) => row.action)
			};
		});
	});
}

/** A refusal tied to one form field, shaped like a validation error so the panel shows it next to the field. */
/** Like parse, but nested fields keep their full path (`eligibility.minAge`, `seo.title`) so the form shows each error next to its field. */
/** A list row's deletion fields: `deletable`, and `deletionReason` only for an expired order that stays (S1). */
function deletionFields(status: string, reason: string | null): { deletable: boolean; deletionReason?: string } {
	if (reason === null) return { deletable: true };
	return status === 'expired' ? { deletable: false, deletionReason: reason } : { deletable: false };
}

/** How many of a person's other orders an order's detail lists, newest first (S13). */
const LINKED_ORDERS = 50;

/**
 * The same contact's other orders, read-only with their lines and coupons, and every eligible chance
 * the contact holds per campaign across all their orders (odd/tasks/direct-raffle-checkout.md S13).
 * The same person is the same contact, found by its document identity; contacts are never merged (ADR 0027).
 */
async function personPurchases(tx: Tx, contactId: string, orderId: string) {
	const others = await tx
		.select()
		.from(s.orders)
		.where(and(eq(s.orders.contactId, contactId), ne(s.orders.id, orderId)))
		.orderBy(desc(s.orders.createdAt), desc(s.orders.id))
		.limit(LINKED_ORDERS + 1);
	const listed = others.slice(0, LINKED_ORDERS);
	const ids = listed.map((order) => order.id);
	const [items, entries, chances] = await Promise.all([
		ids.length ? tx.select({ orderId: s.orderItems.orderId, name: s.orderItems.name, quantity: s.orderItems.quantity }).from(s.orderItems).where(inArray(s.orderItems.orderId, ids)) : [],
		ids.length
			? tx
					.select({ orderId: s.participationEntries.orderId, number: s.participationEntries.entryNumber, status: s.participationEntries.status })
					.from(s.participationEntries)
					.where(inArray(s.participationEntries.orderId, ids))
					.orderBy(asc(s.participationEntries.entryNumber))
			: [],
		tx
			.select({ campaignId: s.participationEntries.campaignId, number: s.participationEntries.entryNumber })
			.from(s.participationEntries)
			.where(and(eq(s.participationEntries.contactId, contactId), eq(s.participationEntries.status, 'eligible')))
			.orderBy(asc(s.participationEntries.entryNumber))
	]);
	const campaignIds = [...new Set([...listed.flatMap((order) => (order.campaignId ? [order.campaignId] : [])), ...chances.map((entry) => entry.campaignId)])];
	const campaigns = campaignIds.length
		? await tx
				.select({ id: s.campaigns.id, title: s.campaigns.title, entryDigits: s.campaigns.entryDigits })
				.from(s.campaigns)
				.where(inArray(s.campaigns.id, campaignIds))
				.orderBy(desc(s.campaigns.createdAt))
		: [];
	const campaignOf = (id: string | null) => campaigns.find((campaign) => campaign.id === id);
	return {
		otherOrders: listed.map((order) => ({
			id: order.id,
			reference: order.reference,
			status: order.status,
			origin: order.origin,
			totalMinor: order.totalMinor,
			currency: order.currency,
			createdAt: order.createdAt,
			items: items.filter((item) => item.orderId === order.id).map((item) => ({ name: item.name, quantity: item.quantity })),
			entries: entries.filter((entry) => entry.orderId === order.id).map((entry) => ({ number: entry.number, status: entry.status })),
			entryDigits: campaignOf(order.campaignId)?.entryDigits ?? defaultEntryDigits,
			campaignTitle: campaignOf(order.campaignId)?.title ?? null
		})),
		otherOrdersTruncated: others.length > LINKED_ORDERS,
		chances: campaigns.flatMap((campaign) => {
			const numbers = chances.filter((entry) => entry.campaignId === campaign.id).map((entry) => entry.number);
			return numbers.length ? [{ campaignId: campaign.id, campaignTitle: campaign.title, entryDigits: campaign.entryDigits, count: numbers.length, numbers }] : [];
		})
	};
}

function parseCampaignCreate(value: unknown) {
	const result = campaignCreateSchema.safeParse(value);
	if (result.success) return result.data;
	const formErrors: string[] = [];
	const fieldErrors: Record<string, string[]> = {};
	for (const issue of result.error.issues) {
		if (issue.path.length === 0) formErrors.push(issue.message);
		else (fieldErrors[issue.path.map(String).join('.')] ??= []).push(issue.message);
	}
	throw new ApiError(400, 'invalid_request', 'Revisá los datos enviados', { formErrors, fieldErrors });
}

/** Whether a query failed on the named unique constraint (Drizzle wraps the driver error in `cause`). */
function violates(error: unknown, constraint: string): boolean {
	for (let current = error; current instanceof Error; current = current.cause) {
		const pg = current as Error & { code?: string; constraint_name?: string };
		if (pg.code === '23505' && pg.constraint_name === constraint) return true;
	}
	return false;
}

function fieldError(status: number, code: string, field: string, message: string) {
	return new ApiError(status, code, message, { formErrors: [], fieldErrors: { [field]: [message] } });
}

async function loadCampaign(tx: Tx, id: string, lock = false) {
	const query = tx.select().from(s.campaigns).where(eq(s.campaigns.id, id));
	const [campaign] = lock ? await query.for('update') : await query;
	if (!campaign) throw notFound('Campaña');
	return campaign;
}

/** Chances can name only this organization's variants (RLS scopes the query to the tenant). */
async function assertOwnVariants(tx: Tx, variantIds: string[]) {
	if (variantIds.length === 0) return;
	const found = await tx.select({ id: s.productVariants.id }).from(s.productVariants).where(inArray(s.productVariants.id, variantIds));
	if (found.length !== new Set(variantIds).size) {
		throw new ApiError(400, 'unknown_variant', 'Una de las variantes no existe en el catálogo de la organización');
	}
}

async function campaignDetail(tx: Tx, id: string, now: Date, complianceDemo: boolean) {
	const campaign = await loadCampaign(tx, id);
	const catalogProducts = await tx.select({ id: s.products.id, name: s.products.name, status: s.products.status }).from(s.products).where(eq(s.products.status, 'active')).orderBy(asc(s.products.position), asc(s.products.name));
	const [gate, payments, approvals, rules, prizes, events, manifests, [entryTotals], variants] = await Promise.all([
		campaignGate(tx, campaign, complianceDemo),
		demoPayments(tx, campaign.organizationId, complianceDemo),
		tx.select().from(s.campaignApprovals).where(eq(s.campaignApprovals.campaignId, id)),
		tx.select().from(s.campaignRuleVersions).where(eq(s.campaignRuleVersions.campaignId, id)).orderBy(desc(s.campaignRuleVersions.version)),
		tx.select().from(s.prizes).where(eq(s.prizes.campaignId, id)).orderBy(asc(s.prizes.position)),
		tx.select().from(s.drawEvents).where(eq(s.drawEvents.campaignId, id)).orderBy(asc(s.drawEvents.occurredAt)),
		tx.select().from(s.drawManifests).where(eq(s.drawManifests.campaignId, id)),
		tx
			.select({ eligible: count(), participants: countDistinct(s.participationEntries.contactId) })
			.from(s.participationEntries)
			.where(and(eq(s.participationEntries.campaignId, id), eq(s.participationEntries.status, 'eligible'))),
		tx
			.select({ variant: s.productVariants, product: s.products })
			.from(s.productVariants)
			.innerJoin(s.products, eq(s.products.id, s.productVariants.productId))
			.orderBy(asc(s.products.position), asc(s.products.name), asc(s.productVariants.createdAt))
	]);
	// The current round's manifest, or the last one published while a new round is open.
	const manifest = [...manifests].sort((a, b) => b.round - a.round)[0];
	const vacant = await vacantSlots(tx, id);
	const published = await publishedRounds(tx, id);
	const [roundDraw] = await tx
		.select({ id: s.quinielaDraws.id })
		.from(s.quinielaDraws)
		.where(and(eq(s.quinielaDraws.campaignId, id), eq(s.quinielaDraws.round, campaign.currentRound)));
	// The back office no longer offers reopening (L14): it draws the vacancies in the application. The API keeps it for campaigns already reopened.
	const reopenOffered = campaign.status === 'awarding' && Boolean(roundDraw) && vacant.length > 0;
	const appDraw = await appDrawState(tx, campaign);
	const resultsPending = reopenOffered && !published.has(campaign.currentRound);
	// Hidden variants stay listed while they grant chances: the table saves the whole map.
	const granted = rules[0]?.entryRule.entriesPerUnit ?? {};
	const chanceVariants = variants.filter(({ variant, product }) => (product.status === 'active' && variant.active) || (granted[variant.id] ?? 0) > 0);
	return {
		id: campaign.id,
		slug: campaign.slug,
		title: campaign.title,
		subtitle: campaign.subtitle,
		summary: campaign.summary,
		status: campaign.status,
		isDemo: campaign.isDemo,
		timezone: campaign.timezone,
		/** Which prize the first Quiniela match goes to (ADR 0014 §4); editable while the prizes are. */
		awardOrder: campaign.awardOrder,
		opensAt: campaign.opensAt,
		closesAt: campaign.closesAt,
		drawAt: campaign.drawAt,
		streamUrl: campaign.streamUrl,
		replayUrl: campaign.replayUrl,
		video: campaign.video,
		productIds: campaign.productIds,
		// The catalog the editor chooses from, in shop order.
		products: catalogProducts.map((product) => ({ id: product.id, name: product.name, status: product.status })),
		requiredApprovals: campaign.requiredApprovals,
		gate,
		/** What the demo waiver runs on, for the gate notice; null when no approval is waived (ADR 0013). */
		demoPayments: gate.demo ? payments : null,
		allowedTransitions: allowedTransitions(campaign.status).filter((status: CampaignStatus) => status !== 'closed'),
		canClose: campaign.status === 'open' && campaign.closesAt !== null && now >= new Date(campaign.closesAt.getTime() + ORDER_TTL_MINUTES * 60_000),
		/** ADR 0014 §5: the round being played, what is vacant, and whether a new round can start (dates and gate are checked on reopening). */
		currentRound: campaign.currentRound,
		vacantSlots: vacant.map(({ prize, slot }) => ({ prize, slot })),
		canReopen: reopenOffered && !resultsPending,
		/** Why a new round has to wait although a unit is vacant, shown next to the disabled action. */
		reopenBlocked: resultsPending ? reopenMessage('results_pending') : null,
		/** The in-app draw of this round's vacancies (ADR 0024): `ready`, `drawn`, or `unavailable` with the reason. */
		appDraw,
		approvals: approvals.map((approval) => ({
			kind: approval.kind,
			status: approval.status,
			basis: approval.basis,
			reference: approval.reference,
			authority: approval.authority,
			notes: approval.notes,
			decidedAt: approval.decidedAt
		})),
		rules: rules.map((rule) => ({
			id: rule.id,
			version: rule.version,
			status: rule.status,
			bodyMarkdown: rule.bodyMarkdown,
			eligibility: rule.eligibility,
			entryRule: rule.entryRule,
			contentHash: rule.contentHash,
			lockedAt: rule.lockedAt,
			announcement: rule.announcement
		})),
		prizes: prizes.map((prize) => ({
			id: prize.id,
			position: prize.position,
			kind: prize.kind,
			title: prize.title,
			declaredValueMinor: prize.declaredValueMinor,
			quantity: prize.quantity,
			alternatesCount: prize.alternatesCount,
			mechanism: prize.mechanism
		})),
		events: events.map((event) => ({ kind: event.kind, title: event.title, detail: event.detail, evidenceUrl: event.evidenceUrl, occurredAt: event.occurredAt })),
		manifest: manifest ? { round: manifest.round, sha256: manifest.sha256, eligibleCount: manifest.eligibleCount, voidCount: manifest.voidCount, publishedAt: manifest.publishedAt } : null,
		/** Variants on sale, plus any the latest rules grant chances to, for the chances table. */
		chanceVariants: chanceVariants.map(({ variant, product }) => ({
			id: variant.id,
			name: variant.name,
			active: variant.active,
			productId: product.id,
			productName: product.name,
			productStatus: product.status
		})),
		totals: { eligibleEntries: entryTotals?.eligible ?? 0, participants: entryTotals?.participants ?? 0 }
	};
}

function transitionMessage(reason: string): string {
	const messages: Record<string, string> = {
		invalid_transition: 'Ese cambio de estado no está permitido desde el estado actual',
		compliance_gate_closed: 'Faltan aprobaciones legales o del medio de pago. La campaña no puede abrir sin ellas',
		missing_rule_version: 'Cargá las bases antes de abrir la campaña',
		missing_prizes: 'La campaña necesita al menos un premio',
		missing_schedule: 'Definí la apertura y el cierre antes de publicar o abrir la campaña',
		invalid_schedule: 'Revisá las fechas: el cierre tiene que ser futuro y posterior a la apertura',
		manifest_required: 'Publicá el manifiesto de cierre antes de adjudicar',
		prizes_vacant: 'Hay premios vacantes: sortealos en la aplicación',
		prizes_vacant_void: 'Hay premios vacantes sin cupones para sortear: declaralos desiertos con «Declarar desierto» en Premios y entregas',
		awards_pending: 'Quedan premios sin entregar o con suplentes por decidir'
	};
	return messages[reason] ?? 'No se pudo cambiar el estado';
}

/** `prizes_vacant_void` once no coupon is left to draw; `prizes_vacant` (draw them) otherwise. */
async function vacancyReason(tx: Tx, campaign: { id: string }): Promise<string> {
	// The same rule as declaring a unit void: no coupon without a prize is left (canDeclareSlotVoid).
	return (await appDrawCandidateCount(tx, campaign.id)) === 0 ? 'prizes_vacant_void' : 'prizes_vacant';
}

function reopenMessage(reason: string): string {
	const messages: Record<string, string> = {
		invalid_transition: 'Solo se reabre una campaña en adjudicación',
		draw_pending: 'Primero registrá el sorteo de la Quiniela de esta ronda',
		no_vacancy: 'No hay premios vacantes: la campaña no necesita otra ronda',
		results_pending: 'Publicá los resultados de esta ronda antes de abrir la siguiente',
		invalid_schedule: 'Revisá las fechas: el nuevo cierre tiene que ser futuro y el sorteo, posterior al cierre',
		compliance_gate_closed: transitionMessage('compliance_gate_closed'),
		missing_rule_version: 'La campaña no tiene bases bloqueadas'
	};
	return messages[reason] ?? 'No se pudo reabrir la campaña';
}

/** "Moto", "$100.000 (unidades 2 y 3)": each vacant prize once, with its units when it has several. */
function vacantList(vacant: readonly { prizeId: string; prize: string; quantity: number; slot: number }[]): string {
	const byPrize = new Map<string, { prize: string; quantity: number; slots: number[] }>();
	for (const { prizeId, prize, quantity, slot } of vacant) {
		const entry = byPrize.get(prizeId) ?? { prize, quantity, slots: [] };
		entry.slots.push(slot);
		byPrize.set(prizeId, entry);
	}
	return [...byPrize.values()]
		.map(({ prize, quantity, slots }) =>
			quantity === 1 ? prize : `${prize} (${slots.length === 1 ? 'unidad' : 'unidades'} ${slots.slice(0, -1).join(', ')}${slots.length > 1 ? ' y ' : ''}${slots.at(-1)})`
		)
		.join(', ');
}

/**
 * The overview of the whole organization or of one campaign (odd/tasks/campaign-finance.md S1).
 * Scoped, every number counts only that campaign's orders, entries, prizes and expenses, and the
 * campaign balance comes along (S5, ADR 0025). Alerts stay organization-wide in both views, the
 * coupons running low of every open campaign among them (odd/tasks/limits-and-correction.md S4).
 */
async function overview(tx: Tx, admin: AdminContext, now: Date, campaignId?: string) {
	const timezone = admin.tenant.timezone;
	// Read first: anything committed later arrives as an event numbered above it.
	const lastEventId = await currentSequence(tx);
	const since = new Date(now.getTime() - 14 * 86_400_000);
	const campaignList = await tx
		.select({ id: s.campaigns.id, title: s.campaigns.title, status: s.campaigns.status })
		.from(s.campaigns)
		.orderBy(desc(s.campaigns.createdAt), asc(s.campaigns.title));
	const campaign = campaignId ? campaignList.find((candidate) => candidate.id === campaignId) : undefined;
	if (campaignId && !campaign) throw notFound('Campaña');
	const ordersInScope = campaign ? eq(s.orders.campaignId, campaign.id) : undefined;
	const [
		[sales],
		[charged],
		[refunds],
		[pending],
		[participation],
		prizeCosts,
		[delivered],
		[fees],
		expenseTotals,
		daily,
		recent,
		[mismatches],
		[oversold],
		[unreconciled]
	] = await Promise.all([
		tx.select({ total: sum(s.orders.totalMinor), orders: count() }).from(s.orders).where(and(eq(s.orders.status, 'paid'), ordersInScope)),
		// Every charged order: one refunded later is a sale whose refund is then subtracted once (L4).
		tx.select({ total: sum(s.orders.totalMinor) }).from(s.orders).where(and(inArray(s.orders.status, ['paid', 'refunded', 'charged_back']), ordersInScope)),
		tx.select({ total: sum(s.orders.totalMinor) }).from(s.orders).where(and(inArray(s.orders.status, ['refunded', 'charged_back']), ordersInScope)),
		tx.select({ value: count() }).from(s.orders).where(and(eq(s.orders.status, 'pending_payment'), gt(s.orders.expiresAt, now), ordersInScope)),
		tx
			.select({ entries: count(), participants: countDistinct(s.participationEntries.contactId) })
			.from(s.participationEntries)
			.where(and(eq(s.participationEntries.status, 'eligible'), campaign ? eq(s.participationEntries.campaignId, campaign.id) : undefined)),
		// Declared prizes per campaign; `prizesCount` decides which are a cost.
		tx
			.select({
				status: s.campaigns.status,
				publishedManifest: sql<boolean>`exists (select 1 from ${s.drawManifests} where ${s.drawManifests.campaignId} = ${s.campaigns.id} and ${s.drawManifests.publishedAt} is not null)`,
				total: sql<string>`sum(${s.prizes.declaredValueMinor} * ${s.prizes.quantity})`
			})
			.from(s.campaigns)
			.innerJoin(s.prizes, eq(s.prizes.campaignId, s.campaigns.id))
			.where(campaign ? eq(s.campaigns.id, campaign.id) : undefined)
			.groupBy(s.campaigns.id),
		tx
			.select({ total: sql<string>`coalesce(sum(${s.prizes.declaredValueMinor}), 0)` })
			.from(s.prizeFulfillments)
			.innerJoin(s.prizeAwards, eq(s.prizeAwards.id, s.prizeFulfillments.awardId))
			.innerJoin(s.prizes, eq(s.prizes.id, s.prizeAwards.prizeId))
			.where(and(eq(s.prizeFulfillments.status, 'delivered'), campaign ? eq(s.prizes.campaignId, campaign.id) : undefined)),
		// Fees Mercado Pago reported for the approved payments of charged orders, and for charged-back ones, whose fee it keeps;
		// a payment without one is pending (S5).
		tx
			.select({ total: sql<string>`coalesce(sum(${s.payments.feeMinor}), 0)`, pending: sql<number>`count(*) filter (where ${s.payments.feeMinor} is null)::int` })
			.from(s.payments)
			.innerJoin(s.orders, eq(s.orders.id, s.payments.orderId))
			.where(and(inArray(s.payments.status, ['approved', 'charged_back']), inArray(s.orders.status, ['paid', 'refunded', 'charged_back']), ordersInScope)),
		tx
			.select({ category: s.campaignExpenses.category, total: sql<string>`sum(${s.campaignExpenses.amountMinor})` })
			.from(s.campaignExpenses)
			.where(campaign ? eq(s.campaignExpenses.campaignId, campaign.id) : undefined)
			.groupBy(s.campaignExpenses.category),
		tx
			.select({
				day: sql<string>`to_char(date_trunc('day', ${s.orders.paidAt} at time zone ${timezone}), 'YYYY-MM-DD')`,
				total: sum(s.orders.totalMinor),
				orders: count()
			})
			.from(s.orders)
			.where(and(eq(s.orders.status, 'paid'), gt(s.orders.paidAt, since), ordersInScope))
			.groupBy(sql`1`)
			.orderBy(sql`1`),
		// Newest first by what last happened to each order, the time its row shows (S5).
		tx.select({ order: s.orders, at: activityAt }).from(s.orders).where(ordersInScope).orderBy(desc(activityAt), desc(s.orders.id)).limit(8),
		tx
			.select({ value: count() })
			.from(s.auditEvents)
			.where(and(eq(s.auditEvents.action, 'payment.rejected_mismatch'), gt(s.auditEvents.createdAt, new Date(now.getTime() - 7 * 86_400_000)))),
		tx.select({ value: count() }).from(s.auditEvents).where(eq(s.auditEvents.action, 'stock.oversold')),
		tx
			.select({ value: count() })
			.from(s.reconciliationItems)
			.where(and(eq(s.reconciliationItems.status, 'open'), eq(s.reconciliationItems.severity, 'critical')))
	]);
	const grossMinor = Number(sales?.total ?? 0);
	const salesMinor = Number(charged?.total ?? 0);
	const refundedMinor = Number(refunds?.total ?? 0);
	const prizesCommittedMinor = prizeCosts.reduce((total, row) => (prizesCount(row.status, row.publishedManifest) ? total + Number(row.total) : total), 0);
	const prizesDeliveredMinor = Number(delivered?.total ?? 0);
	const feesMinor = Number(fees?.total ?? 0);
	const feesPendingPayments = fees?.pending ?? 0;
	const expensesByCategory = expenseCategories.flatMap((category) => {
		const row = expenseTotals.find((candidate) => candidate.category === category);
		return row ? [{ category, totalMinor: Number(row.total) }] : [];
	});
	const expensesMinor = expensesByCategory.reduce((total, row) => total + row.totalMinor, 0);
	const resultMinor = campaignResult({ salesMinor, refundsMinor: refundedMinor, feesMinor, prizesMinor: prizesCommittedMinor, expensesMinor });
	return {
		generatedAt: now.toISOString(),
		lastEventId,
		scope: { campaign: campaign ?? null },
		campaigns: campaignList,
		kpis: {
			grossApprovedMinor: grossMinor,
			paidOrders: sales?.orders ?? 0,
			pendingOrders: pending?.value ?? 0,
			refundedMinor,
			participants: participation?.participants ?? 0,
			entries: participation?.entries ?? 0,
			prizesCommittedMinor,
			prizesDeliveredMinor,
			feesMinor,
			feesPendingPayments,
			expensesMinor,
			// What the sales leave before prizes and expenses: sales − refunds − fees.
			netSalesMinor: netSales({ salesMinor, refundsMinor: refundedMinor, feesMinor }),
			// The campaign result formula (S5); settlements are only known after reconciliation (FR-PAY-06).
			projectedNetMinor: resultMinor
		},
		balance: campaign
			? {
					salesMinor,
					refundsMinor: refundedMinor,
					feesMinor,
					feesPendingPayments,
					prizesCommittedMinor,
					prizesDeliveredMinor,
					expensesByCategory,
					expensesMinor,
					resultMinor,
					final: balanceIsFinal(campaign.status)
				}
			: null,
		daily: fillDays(daily.map((row) => ({ day: row.day, totalMinor: Number(row.total ?? 0), orders: row.orders })), now, timezone),
		recent: recent.map(({ order, at }) => ({
			id: order.id,
			reference: order.reference,
			status: order.status,
			totalMinor: order.totalMinor,
			buyer: listedBuyer(order.buyer),
			/** When its status happened: created, paid or expired; the last change for a failed, refunded or charged-back one. */
			at: new Date(at).toISOString()
		})),
		alerts: [
			...(await couponAlerts(tx, now)),
			...(mismatches?.value ? [{ kind: 'payment_mismatch', count: mismatches.value, message: 'Pagos rechazados por no coincidir con la orden en los últimos 7 días' }] : []),
			...(oversold?.value ? [{ kind: 'oversold', count: oversold.value, message: 'Órdenes pagadas sin stock suficiente' }] : []),
			...(unreconciled?.value ? [{ kind: 'reconciliation', count: unreconciled.value, message: 'Diferencias críticas de conciliación sin resolver' }] : [])
		]
	};
}

/**
 * The time a recent activity row tells (odd/tasks/order-buyer-data.md S5, L4): a pending order's creation,
 * a paid order's payment, an expired order's deadline, and the last change otherwise. `updated_at` alone
 * showed an expired order at the time the worker marked it, which the orders list (by creation) never shows.
 */
const activityAt = sql<string>`case ${s.orders.status}
	when 'pending_payment' then ${s.orders.createdAt}
	when 'paid' then coalesce(${s.orders.paidAt}, ${s.orders.updatedAt})
	when 'expired' then ${s.orders.expiresAt}
	else ${s.orders.updatedAt} end`;

/**
 * One alert per open campaign that used 80% of its coupons, allocated or reserved by orders that can
 * still be paid (odd/tasks/limits-and-correction.md S4). The message carries what remains, so no count.
 */
async function couponAlerts(tx: Tx, now: Date) {
	const open = await tx
		.select({ id: s.campaigns.id, title: s.campaigns.title, entryDigits: s.campaigns.entryDigits, nextEntryNumber: s.campaigns.nextEntryNumber })
		.from(s.campaigns)
		.where(eq(s.campaigns.status, 'open'))
		.orderBy(asc(s.campaigns.closesAt), asc(s.campaigns.id));
	const alerts = [];
	for (const campaign of open) {
		const message = couponsRunningLow({ ...campaign, reserved: await reservedCoupons(tx, campaign.id, now) });
		if (message) alerts.push({ kind: 'coupons_running_low', campaignId: campaign.id, count: null, message });
	}
	return alerts;
}

function fillDays(rows: { day: string; totalMinor: number; orders: number }[], now: Date, timezone: string) {
	const format = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
	const result: { day: string; totalMinor: number; orders: number }[] = [];
	for (let offset = 13; offset >= 0; offset--) {
		const day = format.format(new Date(now.getTime() - offset * 86_400_000));
		result.push(rows.find((row) => row.day === day) ?? { day, totalMinor: 0, orders: 0 });
	}
	return result;
}
