import { and, asc, eq, inArray, schema as s, sql, type BuyerSnapshot, type DatabaseHandle, type Tx } from '@sortea/db';
import { isDirectOrigin } from '@sortea/domain';
import type { KeyRing } from '@sortea/domain/server';
import { audit } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { loadMercadoPagoAccounts, requireMercadoPago, type MercadoPagoAccount } from './integrations';
import { isOrderId, type PaymentProvider, type ProviderPayer } from './provider';

/**
 * Re-reads Mercado Pago for the paid orders of one organization (odd/tasks/order-buyer-data.md T1, S1, S2):
 * - every payment without an operation number gets the one Mercado Pago reports. A payment stored with a
 *   numeric Payments API id (before the Orders API, ADR 0018) is its own operation number, without a read;
 * - a direct-link buyer gets the payer's name, with its source, only when it has none and was not set by
 *   hand (`manual`), and the payer's phone only when it has none. Its contact gets the name only when the
 *   contact has none either. A cart buyer, typed at checkout, is never touched.
 * Paid, refunded and charged-back orders are read, each with the account it was created with (else the
 * active one). Running it again changes nothing more. Every change is audited (actor `system`) with what
 * was filled, never the values. A backfill is no activity: the orders' and payments' update times stay.
 */
export interface BackfillDeps {
	readonly db: DatabaseHandle;
	readonly payments: PaymentProvider;
	readonly keyRing: KeyRing;
}

/** What the backfill changed, or would change without `apply`. Counts only: no names, documents or numbers. */
export interface BackfillCounts {
	/** Payments with something missing, read (or looked at) this run. */
	orders: number;
	/** Payments Mercado Pago did not answer for; they stay as they were. */
	unreadable: number;
	operationIds: number;
	/** Buyer names filled, and how many of them are the card holder's. */
	names: number;
	cardNames: number;
	phones: number;
	contactNames: number;
}

/** A refusal with what to do, printed without a stack trace. */
export class BackfillRefusedError extends Error {}

const usage = 'Usage: node dist/backfill-payments.js <organization-slug> [--apply]';

export function parseBackfillArgs(argv: readonly string[]): { organizationSlug: string; apply: boolean } {
	const positional = argv.filter((arg) => !arg.startsWith('-'));
	const flags = argv.filter((arg) => arg.startsWith('-'));
	const unknown = flags.find((flag) => flag !== '--apply');
	if (unknown) throw new BackfillRefusedError(`Unexpected argument ${unknown}. ${usage}`);
	if (positional.length !== 1) throw new BackfillRefusedError(usage);
	return { organizationSlug: positional[0]!, apply: flags.includes('--apply') };
}

const paidStatuses = ['paid', 'refunded', 'charged_back'] as const;
const PAYMENT_ID = /^\d{1,20}$/;

type OrderRow = typeof s.orders.$inferSelect;

/** The buyer of a direct order (direct link or chance selection) still lacks a name it may get: none, and not set by hand. */
function needsName(order: Pick<OrderRow, 'origin' | 'buyer'>): order is Pick<OrderRow, 'origin'> & { buyer: BuyerSnapshot } {
	const buyer = order.buyer;
	return isDirectOrigin(order.origin) && buyer !== null && buyer.nameSource !== 'manual' && !buyer.firstName && !buyer.lastName;
}

function needsPhone(order: Pick<OrderRow, 'origin' | 'buyer'>): boolean {
	return isDirectOrigin(order.origin) && order.buyer !== null && !order.buyer.phone;
}

export async function backfillPayments(deps: BackfillDeps, organizationSlug: string, options: { apply: boolean }): Promise<BackfillCounts> {
	const [organization] = await deps.db.withPlatform((db) => db.select({ id: s.organizations.id }).from(s.organizations).where(eq(s.organizations.slug, organizationSlug)));
	if (!organization) throw new BackfillRefusedError(`No organization with the slug ${organizationSlug}`);
	const organizationId = organization.id;

	const { accounts, candidates } = await deps.db.withTenant(organizationId, async (tx) => {
		try {
			await requireMercadoPago(tx, organizationId, deps.keyRing);
		} catch (error) {
			if (error instanceof ApiError) throw new BackfillRefusedError(`${organizationSlug} has no active Mercado Pago account`);
			throw error;
		}
		const rows = await tx
			.select({
				paymentId: s.payments.id,
				providerPaymentId: s.payments.providerPaymentId,
				providerOperationId: s.payments.providerOperationId,
				orderId: s.orders.id,
				origin: s.orders.origin,
				buyer: s.orders.buyer,
				accountId: s.orders.paymentIntegrationId
			})
			.from(s.payments)
			.innerJoin(s.orders, eq(s.orders.id, s.payments.orderId))
			.where(and(eq(s.payments.organizationId, organizationId), inArray(s.orders.status, [...paidStatuses])))
			.orderBy(asc(s.orders.createdAt), asc(s.payments.createdAt));
		return {
			accounts: await loadMercadoPagoAccounts(tx, organizationId, deps.keyRing),
			candidates: rows.filter((row) => row.providerOperationId === null || needsName(row) || needsPhone(row))
		};
	});

	const counts: BackfillCounts = { orders: 0, unreadable: 0, operationIds: 0, names: 0, cardNames: 0, phones: 0, contactNames: 0 };
	const active = accounts.find((account) => account.isActive)!;
	for (const candidate of candidates) {
		counts.orders++;
		const read = await readPayment(deps.payments, accounts.find((account) => account.id === candidate.accountId) ?? active, candidate.providerPaymentId);
		if (!read) {
			counts.unreadable++;
			continue;
		}
		const filled = await deps.db.withTenant(organizationId, (tx) => fill(tx, organizationId, candidate, read, options.apply));
		counts.operationIds += Number(filled.operationId);
		counts.names += Number(filled.name !== null);
		counts.cardNames += Number(filled.name === 'card');
		counts.phones += Number(filled.phone);
		counts.contactNames += Number(filled.contactName);
	}
	return counts;
}

interface PaymentRead {
	readonly operationId: string | null;
	readonly payer: ProviderPayer | null;
}

/** What Mercado Pago reports for one stored payment, or null when it does not answer. */
async function readPayment(provider: PaymentProvider, account: MercadoPagoAccount, providerPaymentId: string): Promise<PaymentRead | null> {
	if (!isOrderId(providerPaymentId)) return PAYMENT_ID.test(providerPaymentId) ? { operationId: providerPaymentId, payer: null } : null;
	try {
		const payment = await provider.getOrder(account.credentials, providerPaymentId);
		return { operationId: payment.operationId, payer: payment.payer };
	} catch {
		// The error may carry the provider's words; the counts say enough.
		return null;
	}
}

type Filled = { operationId: boolean; name: 'payer' | 'card' | null; phone: boolean; contactName: boolean };

/**
 * Fills what is still missing. Applying, it re-reads under lock so a confirmation running meanwhile is never
 * overwritten; a dry run takes no lock, so it never makes a live confirmation wait.
 */
async function fill(
	tx: Tx,
	organizationId: string,
	candidate: { paymentId: string; orderId: string },
	read: PaymentRead,
	apply: boolean
): Promise<Filled> {
	const orderQuery = tx.select().from(s.orders).where(eq(s.orders.id, candidate.orderId));
	const paymentQuery = tx.select({ providerOperationId: s.payments.providerOperationId }).from(s.payments).where(eq(s.payments.id, candidate.paymentId));
	const [order] = apply ? await orderQuery.for('update') : await orderQuery;
	const [payment] = apply ? await paymentQuery.for('update') : await paymentQuery;
	const payer = read.payer;
	const operationId = payment!.providerOperationId === null && read.operationId !== null;
	const name = payer?.nameSource && needsName(order!) ? payer.nameSource : null;
	const phone = Boolean(payer?.phone) && needsPhone(order!);
	const [contact] = name && order!.contactId ? await tx.select().from(s.contacts).where(eq(s.contacts.id, order!.contactId)) : [];
	const contactName = Boolean(contact && !contact.firstName && !contact.lastName);
	const filled: Filled = { operationId, name, phone, contactName };
	if (!apply || (!operationId && !name && !phone)) return filled;

	if (operationId) await tx.update(s.payments).set({ providerOperationId: read.operationId }).where(eq(s.payments.id, candidate.paymentId));
	if (name || phone) {
		const buyer: BuyerSnapshot = {
			...order!.buyer!,
			...(name ? { firstName: payer!.firstName ?? '', lastName: payer!.lastName ?? '', nameSource: name } : {}),
			...(phone ? { phone: payer!.phone } : {})
		};
		await tx.update(s.orders).set({ buyer }).where(eq(s.orders.id, order!.id));
	}
	if (contactName) {
		await tx
			.update(s.contacts)
			.set({ firstName: payer!.firstName ?? '', lastName: payer!.lastName ?? '' })
			.where(and(eq(s.contacts.id, contact!.id), sql`${s.contacts.firstName} = ''`, sql`${s.contacts.lastName} = ''`));
	}
	await audit(tx, { organizationId, actorType: 'system', action: 'order.payment_backfilled', targetType: 'order', targetId: order!.id, metadata: filled });
	return filled;
}
