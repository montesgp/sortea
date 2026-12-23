import { and, count, eq, inArray, publishOpsEvent, schema as s, sql, type BuyerSnapshot, type Tx } from '@sortea/db';
import {
	acceptsParticipations,
	applyPaymentToOrder,
	computeEntryAllocation,
	isDirectOrigin,
	mapMercadoPagoStatus,
	matchPaymentToOrder,
	normalizeEmail,
	ofPaidOrder,
	payerIdentity,
	remainingCoupons,
	type OrderStatus
} from '@sortea/domain';
import { holderPseudonym } from '@sortea/domain/server';
import { audit } from '../lib/audit';
import { campaignGate, reservedCoupons, testAccountKind } from '../lib/campaign-state';
import { ApiError } from '../lib/errors';
import { enqueue } from '../lib/outbox';
import type { ProviderPayer, ProviderPayment } from './provider';

export type ConfirmationOutcome =
	/** A Mercado Pago order nobody tried to pay yet (its creation is notified too): nothing to apply. */
	| 'no_payment'
	| 'unknown_order'
	| 'reference_mismatch'
	| 'amount_mismatch'
	| 'currency_mismatch'
	| 'merchant_mismatch'
	/** The provider payment id is already stored for another platform order: neither order changes. */
	| 'payment_order_mismatch'
	| 'no_change'
	| OrderStatus;

export interface ConfirmationContext {
	readonly organizationId: string;
	/** The account that notified and returned the payment, and its merchant. */
	readonly paymentAccountId: string | null;
	readonly expectedCollectorId: string | null;
	readonly pseudonymPepper: string;
	/** The API's COMPLIANCE_DEMO setting (ADR 0013). */
	readonly complianceDemo: boolean;
	readonly now: Date;
}

/**
 * The approved payment of a direct-link order whose payer could not be read (odd/tasks/direct-raffle-checkout.md
 * L6): nothing is written and the caller answers non-2xx, so Mercado Pago (or a person) retries, instead
 * of confirming a purchase nobody can be found for.
 */
export class PayerUnavailableError extends ApiError {
	constructor() {
		super(503, 'payer_unavailable', 'Mercado Pago todavía no informó quién pagó. Probá de nuevo en unos minutos');
	}
}

/**
 * Applies a payment that was read from the provider API (never from a
 * webhook body or a browser redirect) to its order, inside one transaction:
 * payment row, order status, participations, stock and outbox (FR-PAY-03).
 *
 * Idempotency has three layers: the order row is locked, the payment row is
 * unique per provider id, and entry allocation is unique per order. Ten copies
 * of the same webhook therefore confirm the order exactly once (AC-01).
 * A payment row only ever updates for its own order: a provider id already
 * stored for another order is recorded as a mismatch and changes nothing.
 *
 * A direct-link order gets its buyer and contact from the payer before its chances
 * (odd/tasks/direct-raffle-checkout.md S5, L6); without a readable payer it throws
 * `PayerUnavailableError` and the transaction writes nothing.
 */
export async function applyVerifiedPayment(tx: Tx, context: ConfirmationContext, payment: ProviderPayment): Promise<ConfirmationOutcome> {
	if (payment.attempts === 0) return 'no_payment';
	if (!payment.externalReference) return 'unknown_order';
	const [order] = await tx
		.select()
		.from(s.orders)
		.where(eq(s.orders.reference, payment.externalReference))
		.for('update');
	if (!order) return 'unknown_order';

	const match = matchPaymentToOrder(
		{ externalReference: payment.externalReference, amountMinor: payment.amountMinor, currency: payment.currency, collectorId: payment.collectorId },
		{ reference: order.reference, totalMinor: order.totalMinor, currency: order.currency, paymentAccountId: order.paymentIntegrationId },
		context.expectedCollectorId,
		context.paymentAccountId
	);
	if (!match.ok) {
		await audit(tx, {
			organizationId: context.organizationId,
			actorType: 'provider',
			action: 'payment.rejected_mismatch',
			targetType: 'order',
			targetId: order.id,
			metadata: {
				reason: match.reason,
				providerPaymentId: payment.id,
				amountMinor: payment.amountMinor,
				currency: payment.currency,
				paymentAccountId: context.paymentAccountId,
				orderAccountId: order.paymentIntegrationId
			}
		});
		// The dashboard counts these as an alert.
		await publishOpsEvent(tx, context.organizationId, 'order.updated', order.id);
		return match.reason;
	}

	const status = mapMercadoPagoStatus(payment.status);
	const latest = { status, statusDetail: payment.statusDetail, approvedAt: payment.approvedAt, ...providerFinancials(payment) };
	const stored = await tx
		.insert(s.payments)
		.values({
			organizationId: context.organizationId,
			orderId: order.id,
			provider: 'mercadopago',
			providerPaymentId: payment.id,
			amountMinor: payment.amountMinor,
			currency: payment.currency,
			collectorId: payment.collectorId,
			providerOperationId: payment.operationId,
			...latest,
			updatedAt: context.now
		})
		.onConflictDoUpdate({
			target: [s.payments.organizationId, s.payments.provider, s.payments.providerPaymentId],
			// The first approval stays: a refunded or charged-back order reports none (ADR 0018). Fees, net,
			// release and the operation number stay too when this read brings none (the payment read failed).
			set: {
				...latest,
				approvedAt: sql`coalesce(${s.payments.approvedAt}, excluded.approved_at)`,
				providerOperationId: sql`coalesce(excluded.provider_operation_id, ${s.payments.providerOperationId})`,
				feeMinor: sql`coalesce(excluded.fee_minor, ${s.payments.feeMinor})`,
				netMinor: sql`coalesce(excluded.net_minor, ${s.payments.netMinor})`,
				releaseDate: sql`coalesce(excluded.release_date, ${s.payments.releaseDate})`,
				releaseStatus: sql`coalesce(excluded.release_status, ${s.payments.releaseStatus})`,
				updatedAt: context.now
			},
			// Checked by the upsert itself, so two orders confirming the same id at once cannot overwrite each other.
			setWhere: sql`${s.payments.orderId} = excluded.order_id`
		})
		.returning({ id: s.payments.id });
	if (stored.length === 0) {
		const [other] = await tx
			.select({ orderId: s.payments.orderId })
			.from(s.payments)
			.where(and(eq(s.payments.organizationId, context.organizationId), eq(s.payments.provider, 'mercadopago'), eq(s.payments.providerPaymentId, payment.id)));
		await audit(tx, {
			organizationId: context.organizationId,
			actorType: 'provider',
			action: 'payment.rejected_mismatch',
			targetType: 'order',
			targetId: order.id,
			metadata: { reason: 'payment_order_mismatch', providerPaymentId: payment.id, storedOrderId: other?.orderId ?? null }
		});
		await publishOpsEvent(tx, context.organizationId, 'order.updated', order.id);
		return 'payment_order_mismatch';
	}

	const transition = applyPaymentToOrder(order.status, status);
	if (!transition.changed) return 'no_change';

	// A direct-link or chance-selection order (odd/tasks/checkout-insights.md S1) gets its buyer from the payer.
	const needsBuyer = transition.effect === 'confirm' && isDirectOrigin(order.origin) && order.contactId === null;
	if (needsBuyer && payment.payer === null) throw new PayerUnavailableError();
	const payer = needsBuyer ? await buyerFromPayer(tx, context, order, payment.payer!) : null;

	const approvedAt = payment.approvedAt ?? context.now;
	await tx
		.update(s.orders)
		.set({ status: transition.status, paidAt: transition.effect === 'confirm' ? approvedAt : order.paidAt, ...payer, updatedAt: context.now })
		.where(eq(s.orders.id, order.id));

	if (transition.effect === 'confirm') {
		const entries = await allocateEntries(tx, context, payer ? { ...order, ...payer } : order, approvedAt, payment.id);
		await decrementStock(tx, context, order.id);
		await enqueue(tx, context.organizationId, 'order.paid', `order.paid:${order.id}`, { orderId: order.id, entries });
	}
	if (transition.effect === 'revoke') {
		const voided = await voidEntries(tx, context, order.id, transition.status);
		await enqueue(tx, context.organizationId, 'order.revoked', `order.revoked:${order.id}`, { orderId: order.id, voided });
	}
	await audit(tx, {
		organizationId: context.organizationId,
		actorType: 'provider',
		action: `order.${transition.status}`,
		targetType: 'order',
		targetId: order.id,
		metadata: { providerPaymentId: payment.id }
	});
	await publishOpsEvent(tx, context.organizationId, 'order.updated', order.id);
	return transition.status;
}

/** Fees, net, refunds and release as the provider reports them (FR-PAY-06). */
export function providerFinancials(payment: ProviderPayment) {
	return {
		feeMinor: payment.feeMinor,
		netMinor: payment.netMinor,
		refundedMinor: payment.refundedMinor,
		releaseDate: payment.releaseDate,
		releaseStatus: payment.releaseStatus,
		providerUpdatedAt: payment.updatedAt
	};
}

/**
 * The provider financials a read states, to update a stored payment: fees, net and release the
 * read does not know (null, the payment read failed) are left out, so the stored values stay.
 */
export function knownProviderFinancials(payment: ProviderPayment) {
	const { feeMinor, netMinor, releaseDate, releaseStatus, ...always } = providerFinancials(payment);
	return {
		...always,
		...(feeMinor === null ? {} : { feeMinor }),
		...(netMinor === null ? {} : { netMinor }),
		...(releaseDate === null ? {} : { releaseDate }),
		...(releaseStatus === null ? {} : { releaseStatus })
	};
}

type OrderRow = typeof s.orders.$inferSelect;

/**
 * The buyer of a direct-link order, from whoever Mercado Pago says paid (odd/tasks/direct-raffle-checkout.md
 * S1, S5, S6, L6): the contact of its identity (`payerIdentity`), created when new, with the payer's name and
 * email; an existing contact keeps its email, like the cart's, and gets this one only when it had none (L7).
 * Without an identity the contact is created without identifier and audited: the purchase still
 * participates. A missing email is recorded on the order. The buyer keeps where its name came from and
 * the payer's phone (odd/tasks/order-buyer-data.md S1); a new contact gets the phone too.
 */
async function buyerFromPayer(
	tx: Tx,
	context: ConfirmationContext,
	order: OrderRow,
	payer: ProviderPayer
): Promise<{ contactId: string; buyer: BuyerSnapshot; buyerEmailMissing: boolean }> {
	const email = payer.email ? normalizeEmail(payer.email) : null;
	const buyer: BuyerSnapshot = {
		firstName: payer.firstName ?? '',
		lastName: payer.lastName ?? '',
		email,
		phone: payer.phone,
		...(payer.nameSource ? { nameSource: payer.nameSource } : {})
	};
	const identity = payerIdentity(payer);
	const existing = identity ? await contactByIdentity(tx, identity) : null;
	if (existing) {
		await fillMissingEmail(tx, existing, email, context.now);
		return { contactId: existing, buyer, buyerEmailMissing: email === null };
	}

	const [contact] = await tx
		.insert(s.contacts)
		.values({ organizationId: context.organizationId, firstName: buyer.firstName, lastName: buyer.lastName, email, phone: buyer.phone, createdAt: context.now })
		.returning({ id: s.contacts.id });
	if (!identity) {
		await audit(tx, {
			organizationId: context.organizationId,
			actorType: 'provider',
			action: 'order.payer_unidentified',
			targetType: 'order',
			targetId: order.id,
			metadata: { contactId: contact!.id }
		});
		return { contactId: contact!.id, buyer, buyerEmailMissing: email === null };
	}
	const inserted = await tx
		.insert(s.contactIdentifiers)
		.values({ organizationId: context.organizationId, contactId: contact!.id, documentType: identity.type, documentNumber: identity.number })
		.onConflictDoNothing()
		.returning({ contactId: s.contactIdentifiers.contactId });
	if (inserted.length > 0) return { contactId: contact!.id, buyer, buyerEmailMissing: email === null };
	// A concurrent payment or checkout registered the same identity first: the purchase joins that contact, and
	// the one created here, which nothing references yet, goes, so no payer data is kept without a purchase
	// (odd/tasks/cleanup-2026-11-28.md S3).
	await tx.delete(s.contacts).where(eq(s.contacts.id, contact!.id));
	const contactId = (await contactByIdentity(tx, identity))!;
	await fillMissingEmail(tx, contactId, email, context.now);
	return { contactId, buyer, buyerEmailMissing: email === null };
}

/** Filling a missing email is not replacing one: a contact with an email keeps it (odd/tasks/direct-raffle-checkout.md L7). */
async function fillMissingEmail(tx: Tx, contactId: string, email: string | null, now: Date): Promise<void> {
	if (email === null) return;
	await tx
		.update(s.contacts)
		.set({ email, updatedAt: now })
		.where(and(eq(s.contacts.id, contactId), sql`${s.contacts.email} is null`));
}

async function contactByIdentity(tx: Tx, identity: NonNullable<ReturnType<typeof payerIdentity>>): Promise<string | null> {
	const [identifier] = await tx
		.select({ contactId: s.contactIdentifiers.contactId })
		.from(s.contactIdentifiers)
		.where(and(eq(s.contactIdentifiers.documentType, identity.type), eq(s.contactIdentifiers.documentNumber, identity.number)));
	return identifier?.contactId ?? null;
}

async function allocateEntries(tx: Tx, context: ConfirmationContext, order: OrderRow, approvedAt: Date, providerPaymentId: string): Promise<number> {
	if (!order.campaignId || !order.ruleVersionId) return 0;
	const [campaign] = await tx.select().from(s.campaigns).where(eq(s.campaigns.id, order.campaignId)).for('update');
	if (!campaign) return 0;

	// Payments that settle after the close or outside an authorized, open
	// campaign keep the purchase but create no participations (published rule).
	const gate = await campaignGate(tx, campaign, context.complianceDemo);
	if (!acceptsParticipations(campaign.status, gate, campaign, approvedAt)) {
		await audit(tx, {
			organizationId: context.organizationId,
			actorType: 'system',
			action: 'entries.not_allocated',
			targetType: 'order',
			targetId: order.id,
			metadata: { campaignStatus: campaign.status, gateAllowed: gate.allowed }
		});
		return 0;
	}
	// Waived approvals cover fictitious money only: the order's account and the one that confirmed
	// the payment must both be test accounts, whatever the active account is now (ADR 0013).
	if (gate.demo && !(await testAccountsOnly(tx, [order.paymentIntegrationId, context.paymentAccountId]))) {
		await audit(tx, {
			organizationId: context.organizationId,
			actorType: 'system',
			action: 'entries.not_allocated',
			targetType: 'order',
			targetId: order.id,
			metadata: { reason: 'demo_requires_test_account', orderAccountId: order.paymentIntegrationId, paymentAccountId: context.paymentAccountId }
		});
		return 0;
	}

	const [rule] = await tx
		.select()
		.from(s.campaignRuleVersions)
		.where(and(eq(s.campaignRuleVersions.id, order.ruleVersionId), eq(s.campaignRuleVersions.status, 'locked')));
	if (!rule) {
		// The rules the order was placed under were superseded by an announced version (AC-08).
		await audit(tx, {
			organizationId: context.organizationId,
			actorType: 'system',
			action: 'entries.not_allocated',
			targetType: 'order',
			targetId: order.id,
			metadata: { reason: 'rule_superseded', ruleVersionId: order.ruleVersionId }
		});
		return 0;
	}

	// The coupons go to the buyer's contact: a direct-link order gets it from its payment before this (odd/tasks/direct-raffle-checkout.md S5).
	const contactId = ofPaidOrder(order.contactId);
	const items = await tx.select().from(s.orderItems).where(eq(s.orderItems.orderId, order.id));
	const [already] = await tx
		.select({ value: count() })
		.from(s.participationEntries)
		.where(
			and(
				eq(s.participationEntries.campaignId, campaign.id),
				eq(s.participationEntries.contactId, contactId),
				eq(s.participationEntries.status, 'eligible')
			)
		);
	const entryCount = computeEntryAllocation(rule.entryRule, items, already?.value ?? 0);
	if (entryCount === 0) return 0;

	// The order is no longer pending, so its own reservation is not counted here; others still are.
	const remaining = remainingCoupons({
		entryDigits: campaign.entryDigits,
		nextEntryNumber: campaign.nextEntryNumber,
		reserved: await reservedCoupons(tx, campaign.id, context.now)
	});
	if (entryCount > remaining) {
		await flagPoolExhausted(tx, context, order, providerPaymentId, entryCount, remaining);
		return 0;
	}

	const allocated = await tx
		.insert(s.entryAllocations)
		.values({ organizationId: context.organizationId, campaignId: campaign.id, orderId: order.id, ruleVersionId: rule.id, entryCount })
		.onConflictDoNothing({ target: s.entryAllocations.orderId })
		.returning({ id: s.entryAllocations.id });
	if (allocated.length === 0) return 0;

	const first = campaign.nextEntryNumber;
	await tx
		.update(s.campaigns)
		.set({ nextEntryNumber: sql`${s.campaigns.nextEntryNumber} + ${entryCount}` })
		.where(eq(s.campaigns.id, campaign.id));
	const pseudonym = holderPseudonym(context.pseudonymPepper, campaign.id, contactId);
	const entries = await tx
		.insert(s.participationEntries)
		.values(
			Array.from({ length: entryCount }, (_, index) => ({
				organizationId: context.organizationId,
				campaignId: campaign.id,
				entryNumber: first + index,
				contactId,
				orderId: order.id,
				holderPseudonym: pseudonym
			}))
		)
		.returning({ id: s.participationEntries.id });
	await tx.insert(s.entryLedgerEvents).values(
		entries.map((entry) => ({
			organizationId: context.organizationId,
			campaignId: campaign.id,
			entryId: entry.id,
			event: 'allocated' as const,
			reason: `Pago aprobado de la orden ${order.reference}`,
			orderId: order.id
		}))
	);
	return entryCount;
}

/** Every named account exists and is a test account; an order without any account is not covered. */
async function testAccountsOnly(tx: Tx, accountIds: readonly (string | null)[]): Promise<boolean> {
	const ids = [...new Set(accountIds.filter((id): id is string => id !== null))];
	if (ids.length === 0) return false;
	const rows = await tx
		.select({ publicConfig: s.organizationIntegrations.publicConfig })
		.from(s.organizationIntegrations)
		.where(inArray(s.organizationIntegrations.id, ids));
	return rows.length === ids.length && rows.every((row) => testAccountKind(row.publicConfig) !== null);
}

/**
 * A paid order that no longer fits in the pool (its reservation expired, ADR 0014 §1): the
 * purchase stands, no number outside the pool is ever allocated, and finance gets a critical
 * reconciliation item to refund it.
 */
async function flagPoolExhausted(tx: Tx, context: ConfirmationContext, order: OrderRow, providerPaymentId: string, requested: number, remaining: number) {
	await audit(tx, {
		organizationId: context.organizationId,
		actorType: 'system',
		action: 'entries.pool_exhausted',
		targetType: 'order',
		targetId: order.id,
		metadata: { campaignId: order.campaignId, requested, remaining, providerPaymentId }
	});
	await tx
		.insert(s.reconciliationItems)
		.values({
			organizationId: context.organizationId,
			kind: 'pool_exhausted',
			severity: 'critical',
			fingerprint: `pool_exhausted:${order.id}`,
			providerPaymentId,
			orderReference: order.reference,
			orderId: order.id,
			expected: { entries: requested, amountMinor: order.totalMinor },
			observed: { remaining },
			firstSeenAt: context.now,
			lastSeenAt: context.now
		})
		.onConflictDoNothing();
	await publishOpsEvent(tx, context.organizationId, 'reconciliation.updated', order.id);
}

async function voidEntries(tx: Tx, context: ConfirmationContext, orderId: string, reason: string): Promise<number> {
	const voided = await tx
		.update(s.participationEntries)
		.set({ status: 'void' })
		.where(and(eq(s.participationEntries.orderId, orderId), eq(s.participationEntries.status, 'eligible')))
		.returning({ id: s.participationEntries.id, campaignId: s.participationEntries.campaignId });
	if (voided.length > 0) {
		await tx.insert(s.entryLedgerEvents).values(
			voided.map((entry) => ({
				organizationId: context.organizationId,
				campaignId: entry.campaignId,
				entryId: entry.id,
				event: 'voided' as const,
				reason: reason === 'refunded' ? 'Pago reintegrado' : 'Contracargo del pago',
				orderId
			}))
		);
	}
	return voided.length;
}

async function decrementStock(tx: Tx, context: ConfirmationContext, orderId: string): Promise<void> {
	const items = await tx.select().from(s.orderItems).where(eq(s.orderItems.orderId, orderId));
	for (const item of items) {
		const updated = await tx
			.update(s.productVariants)
			.set({ stock: sql`${s.productVariants.stock} - ${item.quantity}` })
			.where(and(eq(s.productVariants.id, item.variantId), sql`${s.productVariants.stock} is not null`, sql`${s.productVariants.stock} >= ${item.quantity}`))
			.returning({ id: s.productVariants.id });
		const [variant] = await tx.select({ stock: s.productVariants.stock }).from(s.productVariants).where(eq(s.productVariants.id, item.variantId));
		if (updated.length === 0 && variant?.stock !== null && variant?.stock !== undefined) {
			// Paid but no stock left: the money is real, so the order stands and a human resolves it.
			await audit(tx, {
				organizationId: context.organizationId,
				actorType: 'system',
				action: 'stock.oversold',
				targetType: 'order',
				targetId: orderId,
				metadata: { variantId: item.variantId, quantity: item.quantity }
			});
		}
	}
}
