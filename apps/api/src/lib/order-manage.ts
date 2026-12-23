import { and, eq, inArray, ne, schema as s, sql, type BuyerSnapshot, type Tx } from '@sortea/db';
import type { KeyRing } from '@sortea/domain/server';
import { loadMercadoPagoAccounts, type MercadoPagoAccount } from '../payments/integrations';
import { isOrderId, ProviderError, type PaymentProvider } from '../payments/provider';
import { ApiError } from './errors';

type OrderRow = typeof s.orders.$inferSelect;

/**
 * Why an order may not be deleted, or null when it may (odd/tasks/order-buyer-data.md S4, L3). Only an
 * expired order is deleted, and only when nothing that is evidence points to it: a payment, coupons
 * (entries, their allocation and ledger), a reconciliation difference, download links or a Consultar
 * session. Its items, tracking attributions and signed consents (odd/tasks/hotfix-2026-11-28.md S1: an
 * abandoned cart's consents record nothing that happened) go with it; audit events and Mercado Pago
 * notifications have no foreign key and stay.
 */
export async function deletionBlocker(tx: Tx, order: Pick<OrderRow, 'id' | 'status'>): Promise<string | null> {
	return (await deletionBlockers(tx, [order])).get(order.id) ?? null;
}

/**
 * `deletionBlocker` for several orders in one query, as the orders list asks for its page
 * (odd/tasks/owner-feedback-2026-11-27.md S1): every order's id maps to why it stays, or null.
 */
export async function deletionBlockers(tx: Tx, orders: readonly Pick<OrderRow, 'id' | 'status'>[]): Promise<Map<string, string | null>> {
	const result = new Map<string, string | null>(orders.map((order) => [order.id, order.status === 'expired' ? null : 'Solo se eliminan pedidos vencidos.']));
	const expired = orders.filter((order) => order.status === 'expired').map((order) => order.id);
	if (expired.length === 0) return result;
	// Qualified by hand: inside a select's own fields drizzle writes the outer column as a bare "id", which the subquery would read as its own.
	const outerId = sql`${s.orders}.${sql.identifier('id')}`;
	const exists = (table: (typeof dependents)[number]) => sql<boolean>`exists (select 1 from ${table} where ${table.orderId} = ${outerId})`;
	const found = await tx
		.select({
			id: s.orders.id,
			payments: exists(s.payments),
			coupons: sql<boolean>`${exists(s.participationEntries)} or ${exists(s.entryAllocations)} or ${exists(s.entryLedgerEvents)}`,
			reconciliation: exists(s.reconciliationItems),
			downloads: exists(s.downloadGrants),
			lookups: exists(s.lookupSessions)
		})
		.from(s.orders)
		.where(inArray(s.orders.id, expired));
	for (const row of found) {
		const reason = (Object.keys(reasons) as (keyof typeof reasons)[]).find((key) => row[key]);
		result.set(row.id, reason ? reasons[reason] : null);
	}
	return result;
}

const dependents = [
	s.payments,
	s.participationEntries,
	s.entryAllocations,
	s.entryLedgerEvents,
	s.reconciliationItems,
	s.downloadGrants,
	s.lookupSessions
] as const;

/** In the order they are checked: the first that applies is the one the owner reads. */
const reasons = {
	payments: 'Tiene pagos registrados: queda como registro.',
	coupons: 'Tiene cupones: queda como registro.',
	reconciliation: 'Tiene diferencias de conciliación: queda como registro.',
	downloads: 'Tiene enlaces de descarga emitidos: queda como registro.',
	lookups: 'Quien compró lo abrió desde Consultar: queda como registro.'
} as const;

/** Mercado Pago statuses of an order nobody tried to pay: still open, or closed without a payment. */
const UNPAID_STATUSES = new Set(['created', 'expired', 'canceled']);

/**
 * The account an order was created with, to ask Mercado Pago about it; the active one for orders placed
 * before accounts were recorded. Null when the organization has none left.
 */
export async function accountOf(tx: Tx, organizationId: string, keyRing: KeyRing, order: Pick<OrderRow, 'paymentIntegrationId'>): Promise<MercadoPagoAccount | null> {
	const accounts = await loadMercadoPagoAccounts(tx, organizationId, keyRing);
	const own = order.paymentIntegrationId ? accounts.find((account) => account.id === order.paymentIntegrationId) : undefined;
	return own ?? (order.paymentIntegrationId ? null : (accounts.find((account) => account.isActive) ?? null));
}

/**
 * Asks Mercado Pago whether anybody tried to pay an expired order before it is deleted (S4): a cash
 * payment (Pago Fácil, Rapipago) can be approved days after the order expired, and a late approval still
 * confirms it, so deleting it would leave money without an order. Any attempt, or a status other than
 * created, expired or canceled, keeps it (409); Mercado Pago not answering, or no account to ask with,
 * refuses too (503). An order of the previous payment system (a Preferences API id, not `ORD...`) cannot
 * be asked about with the Orders API, so it stays for good (409) instead of a retry that never works.
 * Called outside any transaction: no lock waits on the provider.
 */
export async function assertNobodyPaid(provider: PaymentProvider, account: MercadoPagoAccount | null, checkoutId: string): Promise<void> {
	if (!isOrderId(checkoutId)) {
		throw new ApiError(409, 'order_not_deletable', 'Este pedido es del sistema de pago anterior: no se puede confirmar con Mercado Pago que nadie lo pagó, así que queda como registro.');
	}
	const unreadable = () => new ApiError(503, 'provider_unavailable', 'No pudimos confirmar con Mercado Pago que nadie lo pagó. Probá de nuevo en unos minutos.');
	if (!account) throw unreadable();
	let order;
	try {
		order = await provider.getOrder(account.credentials, checkoutId);
	} catch (error) {
		// Mercado Pago discards an order that expired with no payment attempt: asked with the account it was
		// created with, a 404 means there is nothing paid or payable there (odd/tasks/hotfix-2026-11-28.md S3).
		if (error instanceof ProviderError && error.status === 404) return;
		throw unreadable();
	}
	if (order.attempts > 0 || !UNPAID_STATUSES.has(order.status)) {
		throw new ApiError(409, 'order_not_deletable', 'Mercado Pago tiene un intento de pago de este pedido: queda como registro.');
	}
}

/**
 * Deletes an order that `deletionBlocker` allows, with its items, tracking attributions and signed consents,
 * and returns how many consents went with it. `contact_consents` is append-only except for the consents of
 * the order named by the transaction-local `app.deleting_order` marker, and only while that order is
 * expired and has no payment row (migration 0037): the database checks the order again, not only this code.
 */
export async function deleteOrder(tx: Tx, orderId: string): Promise<{ consentsDeleted: number }> {
	await tx.execute(sql`select set_config('app.deleting_order', ${orderId}, true)`);
	const consents = await tx.delete(s.contactConsents).where(eq(s.contactConsents.orderId, orderId)).returning({ id: s.contactConsents.id });
	await tx.execute(sql`select set_config('app.deleting_order', '', true)`);
	await tx.delete(s.orderAttributions).where(eq(s.orderAttributions.orderId, orderId));
	await tx.delete(s.orderItems).where(eq(s.orderItems.orderId, orderId));
	await tx.delete(s.orders).where(eq(s.orders.id, orderId));
	return { consentsDeleted: consents.length };
}

/**
 * Gives the order's contact the name set by hand when its name was only this order's (S3): the contact
 * had no name, or had exactly this order's previous name and no other order of the contact carries that
 * name. A name another order backs stays, so a typo corrected on one purchase never renames the person
 * another purchase spelled right, and a slip on the correction itself cannot spread. Returns whether it moved.
 */
export async function followContactName(tx: Tx, order: { id: string; contactId: string }, previous: BuyerSnapshot, next: { firstName: string; lastName: string }, now: Date): Promise<boolean> {
	const [contact] = await tx.select().from(s.contacts).where(eq(s.contacts.id, order.contactId)).for('update');
	if (!contact) return false;
	const empty = !contact.firstName.trim() && !contact.lastName.trim();
	const fromThisOrder = contact.firstName === previous.firstName && contact.lastName === previous.lastName;
	if (!empty && !fromThisOrder) return false;
	if (!empty) {
		const [elsewhere] = await tx
			.select({ id: s.orders.id })
			.from(s.orders)
			.where(
				and(
					eq(s.orders.contactId, order.contactId),
					ne(s.orders.id, order.id),
					eq(sql`${s.orders.buyer}->>'firstName'`, previous.firstName),
					eq(sql`${s.orders.buyer}->>'lastName'`, previous.lastName)
				)
			)
			.limit(1);
		if (elsewhere) return false;
	}
	if (contact.firstName === next.firstName && contact.lastName === next.lastName) return false;
	await tx.update(s.contacts).set({ firstName: next.firstName, lastName: next.lastName, updatedAt: now }).where(eq(s.contacts.id, contact.id));
	return true;
}
