import { mapMercadoPagoStatus, minorToDecimalString, parseDecimalMinor } from '@sortea/domain';
import type { PaymentProvider, ProviderCredentials, ProviderPayer, ProviderPayment } from './provider';
import { isOrderId, isPublicHttpsUrl, ProviderError } from './provider';

const baseUrl = 'https://api.mercadopago.com';

/** The fields of a Mercado Pago order (Orders API) the platform reads. */
interface MercadoPagoOrder {
	id: string;
	status: string;
	status_detail?: string | null;
	external_reference?: string | null;
	total_amount: string;
	currency?: string | null;
	user_id?: string | number | null;
	last_updated_date?: string | null;
	/** Only the email, and only when someone set it (odd/tasks/direct-raffle-checkout.md L3). */
	payer?: { email?: string | null } | null;
	transactions?: {
		payments?: { id: string; status?: string | null; reference_id?: string | null; reference?: { id?: string | null } | null }[];
		refunds?: { id: string; amount?: string | null; status?: string | null }[];
		chargebacks?: { id: string; status?: string | null }[];
	} | null;
}

/** A phone as the Payments API reports it; Mercado Pago may send it with empty values (odd/tasks/order-buyer-data.md L2). */
interface MercadoPagoPhone {
	area_code?: string | number | null;
	number?: string | number | null;
}

/** The fields of a payment (`GET /v1/payments/{id}`) that state the money and who paid: the Orders API omits them. */
interface MercadoPagoPaymentMoney {
	payer?: {
		id?: string | number | null;
		email?: string | null;
		first_name?: string | null;
		last_name?: string | null;
		identification?: { type?: string | null; number?: string | null } | null;
		phone?: MercadoPagoPhone | null;
	} | null;
	/** What the checkout said about the payer; Checkout Pro usually leaves it empty. */
	additional_info?: { payer?: { first_name?: string | null; last_name?: string | null; phone?: MercadoPagoPhone | null } | null } | null;
	/** The card of a card payment: its holder's name is the last place a name can come from. */
	card?: { cardholder?: { name?: string | null } | null } | null;
	fee_details?: { type?: string | null; amount?: number | string | null; fee_payer?: string | null }[] | null;
	transaction_details?: { net_received_amount?: number | string | null } | null;
	money_release_date?: string | null;
	money_release_status?: string | null;
}

type PaymentMoney = Pick<ProviderPayment, 'feeMinor' | 'netMinor' | 'releaseDate' | 'releaseStatus'>;

const unknownMoney: PaymentMoney = { feeMinor: null, netMinor: null, releaseDate: null, releaseStatus: null };

/** What the payment read adds to the order: its money and who paid. */
type PaymentRead = PaymentMoney & Pick<ProviderPayment, 'payer'>;

const unknownRead: PaymentRead = { ...unknownMoney, payer: null };

/** Reports something worth a look without failing the read. Never pass credentials or personal data. */
export type ProviderWarning = (message: string, details: Record<string, unknown>) => void;

const warnOnStderr: ProviderWarning = (message, details) => console.warn(JSON.stringify({ level: 'warn', msg: message, ...details }));

function minor(value: string | null | undefined, field: string): number {
	const parsed = value === null || value === undefined ? null : parseDecimalMinor(value);
	if (parsed === null) throw new ProviderError(`Mercado Pago order has an unreadable ${field}`, 502);
	return parsed;
}

/** A Payments API amount (a JSON number like `61.5`, or a decimal string) in minor units, or null. */
function amountMinor(value: number | string | null | undefined): number | null {
	if (typeof value === 'number') return Number.isFinite(value) ? parseDecimalMinor(value.toFixed(2)) : null;
	return typeof value === 'string' ? parseDecimalMinor(value) : null;
}

/**
 * The money of a payment read from the Payments API:
 * - fee: the sum of `fee_details` the seller pays (`fee_payer: collector`); fees the buyer pays
 *   (financing) are not the seller's cost. A payment that lists none has a fee of zero;
 * - net: `transaction_details.net_received_amount`;
 * - release: `money_release_date` and `money_release_status`.
 * A field that is missing or unreadable stays unknown.
 */
export function paymentMoney(payment: MercadoPagoPaymentMoney): PaymentMoney {
	const fees = Array.isArray(payment.fee_details)
		? payment.fee_details.filter((fee) => fee.fee_payer === 'collector').map((fee) => amountMinor(fee.amount))
		: null;
	const releaseDate = payment.money_release_date ? new Date(payment.money_release_date) : null;
	return {
		feeMinor: fees === null || fees.some((fee) => fee === null) ? null : fees.reduce<number>((sum, fee) => sum + fee!, 0),
		netMinor: amountMinor(payment.transaction_details?.net_received_amount),
		releaseDate: releaseDate && !Number.isNaN(releaseDate.getTime()) ? releaseDate : null,
		releaseStatus: payment.money_release_status ?? null
	};
}

/** A reported text, trimmed; missing, blank or not text is null. A numeric id is text too. */
function reported(value: unknown): string | null {
	const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' ? value.trim() : '';
	return text === '' ? null : text;
}

/** A reported object, or an empty one: Mercado Pago sends null, empty objects or other shapes for what it does not know. */
function object<T extends object>(value: T | null | undefined): Partial<T> {
	return value && typeof value === 'object' ? value : {};
}

/** "11 23456789": the area code and the number when there is a number; an area code alone is none. */
function phoneOf(phone: MercadoPagoPhone | null | undefined): string | null {
	const { area_code: area, number } = object(phone);
	const digits = reported(number);
	return digits ? [reported(area), digits].filter(Boolean).join(' ') : null;
}

/**
 * The payer's name, from the first place that has one (odd/tasks/order-buyer-data.md S1, L2): `payer.first_name`
 * and `last_name`, else `additional_info.payer`'s, both the payer's; else the card holder's name, kept whole in
 * the first name because a card does not say which words are the last name.
 */
function nameOf(payment: MercadoPagoPaymentMoney): Pick<ProviderPayer, 'firstName' | 'lastName' | 'nameSource'> {
	for (const payer of [object(payment.payer), object(object(payment.additional_info).payer)]) {
		const [firstName, lastName] = [reported(payer.first_name), reported(payer.last_name)];
		if (firstName || lastName) return { firstName, lastName, nameSource: 'payer' };
	}
	const holder = reported(object(object(payment.card).cardholder).name)?.replace(/\s+/g, ' ');
	return holder ? { firstName: holder, lastName: '', nameSource: 'card' } : { firstName: null, lastName: null, nameSource: null };
}

/**
 * Who paid, as the payment read states it (odd/tasks/direct-raffle-checkout.md L3, L6; order-buyer-data.md S1):
 * `payer.id`, `payer.email` (else the order's `payer.email`), the name (`nameOf`), the phone (`payer.phone`,
 * else `additional_info.payer.phone`), and `payer.identification` when it has both a type and a number.
 * Mercado Pago guarantees none of them.
 */
export function paymentPayer(payment: MercadoPagoPaymentMoney, order: MercadoPagoOrder): ProviderPayer {
	const payer = object(payment.payer);
	const type = reported(payer.identification?.type);
	const number = reported(payer.identification?.number);
	return {
		id: reported(payer.id),
		email: reported(payer.email) ?? reported(order.payer?.email),
		...nameOf(payment),
		phone: phoneOf(payer.phone) ?? phoneOf(object(object(payment.additional_info).payer).phone),
		identification: type && number ? { type, number } : null
	};
}

/** Order statuses whose payment took money, so the Payments API can state its fees, net and release. */
const moneyStatuses = new Set(['approved', 'refunded', 'charged_back']);
/** Payment transaction statuses of the attempt that took the money. */
const chargedPayments = new Set(['processed', 'refunded', 'charged_back']);
/** The Payments API id is numeric; anything else is not read. */
const PAYMENT_ID = /^\d{1,20}$/;

/**
 * The Payments API id of the order's payment that took the money, or null when the order took none
 * (created, processing, failed, canceled, expired) and there is nothing to read. The id is the
 * payment transaction's reference (`reference_id`, or `reference.id`).
 */
export function chargedPaymentId(order: MercadoPagoOrder): string | null {
	if (!moneyStatuses.has(mapMercadoPagoStatus(order.status))) return null;
	const charged = (order.transactions?.payments ?? []).filter((payment) => payment.status && chargedPayments.has(payment.status));
	for (const payment of charged.reverse()) {
		const id = payment.reference_id ?? payment.reference?.id ?? null;
		if (id && PAYMENT_ID.test(id)) return id;
	}
	return null;
}

/**
 * One order as the payment the confirmation and reconciliation code use:
 * - status: the order status (see `mapMercadoPagoStatus` for the table); status detail as reported;
 * - amount: `total_amount`, the price the order was created with. It is not `total_paid_amount`,
 *   which includes the financing the buyer pays;
 * - merchant: the order's seller, `user_id`;
 * - approval: the last update of a processed order. The platform keeps the first one it saw;
 * - refunded: the processed refunds of `transactions.refunds[]`, or the whole amount for a
 *   refunded order that lists none;
 * - fees, net and release: the Orders API does not report them. `getOrder` reads them from the
 *   order's payment (`paymentMoney`); otherwise they stay unknown (ADR 0018);
 * - payer: unknown here; `getOrder` reads it from the same payment (`paymentPayer`);
 * - operation number: the payment that took the money (`chargedPaymentId`), known without reading it.
 */
export function orderToPayment(order: MercadoPagoOrder): ProviderPayment {
	const amountMinor = minor(order.total_amount, 'total_amount');
	const refunds = (order.transactions?.refunds ?? []).filter((refund) => refund.status === 'processed');
	const listed = refunds.reduce((sum, refund) => sum + minor(refund.amount, 'refund amount'), 0);
	const updatedAt = order.last_updated_date ? new Date(order.last_updated_date) : null;
	return {
		id: order.id,
		status: order.status,
		statusDetail: order.status_detail ?? null,
		externalReference: order.external_reference ?? null,
		amountMinor,
		// Checkout Pro orders of Argentine accounts are charged in pesos; the response says so.
		currency: order.currency ?? 'ARS',
		collectorId: order.user_id === null || order.user_id === undefined ? null : String(order.user_id),
		approvedAt: mapMercadoPagoStatus(order.status) === 'approved' ? updatedAt : null,
		refundedMinor: order.status === 'refunded' && listed === 0 ? amountMinor : listed,
		...unknownMoney,
		updatedAt,
		attempts: order.transactions?.payments?.length ?? 0,
		operationId: chargedPaymentId(order),
		payer: null
	};
}

/** The time left until `expiresAt` as an ISO 8601 duration ("PT59M30S"), at least a minute and never longer. */
export function expirationDuration(expiresAt: Date, now: Date): string {
	const total = Math.max(60, Math.floor((expiresAt.getTime() - now.getTime()) / 1000));
	const [hours, minutes, seconds] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
	return `PT${hours ? `${hours}H` : ''}${minutes ? `${minutes}M` : ''}${seconds ? `${seconds}S` : ''}`;
}

/** The longest item description sent; a longer one is cut with an ellipsis. */
export const ITEM_DESCRIPTION_MAX = 256;

/** An item description on one line, trimmed and at most `ITEM_DESCRIPTION_MAX` characters; null when blank. */
function itemDescription(value: string | undefined): string | null {
	const text = value?.replace(/\s+/g, ' ').trim();
	if (!text) return null;
	const characters = Array.from(text);
	return characters.length <= ITEM_DESCRIPTION_MAX ? text : `${characters.slice(0, ITEM_DESCRIPTION_MAX - 1).join('').trimEnd()}…`;
}

/** Mercado Pago Checkout Pro through the Orders API over plain HTTPS; no SDK so every field is explicit. */
export function createMercadoPagoProvider(
	fetchImpl: typeof fetch = fetch,
	now: () => Date = () => new Date(),
	warn: ProviderWarning = warnOnStderr
): PaymentProvider {
	async function call<T>(credentials: ProviderCredentials, path: string, init: RequestInit = {}): Promise<T> {
		const response = await fetchImpl(`${baseUrl}${path}`, {
			...init,
			headers: {
				authorization: `Bearer ${credentials.accessToken}`,
				'content-type': 'application/json',
				...init.headers
			},
			signal: AbortSignal.timeout(10_000)
		});
		if (!response.ok) {
			// The body may echo request data; keep only the status in the error.
			throw new ProviderError(`Mercado Pago ${init.method ?? 'GET'} ${path.split('?')[0]} failed`, response.status);
		}
		return (await response.json()) as T;
	}

	/**
	 * The fees, net, release and payer of the order's payment, read with the same account. One extra
	 * request, only for an order that took money. A failed read (404 included) leaves them unknown and
	 * never fails the order read: the confirmation keeps what it stored before, and retries a
	 * direct-link order that needs the payer (odd/tasks/direct-raffle-checkout.md L6).
	 */
	async function moneyOf(credentials: ProviderCredentials, order: MercadoPagoOrder): Promise<PaymentRead> {
		const paymentId = chargedPaymentId(order);
		if (!paymentId) return unknownRead;
		try {
			const payment = await call<MercadoPagoPaymentMoney | null>(credentials, `/v1/payments/${paymentId}`);
			return payment && typeof payment === 'object' ? { ...paymentMoney(payment), payer: paymentPayer(payment, order) } : unknownRead;
		} catch (error) {
			warn('Mercado Pago payment read failed; fees, net, release and payer stay unknown', {
				orderId: order.id,
				paymentId,
				status: error instanceof ProviderError ? error.status : null,
				error: error instanceof ProviderError ? 'provider' : error instanceof Error ? error.name : 'unknown'
			});
			return unknownRead;
		}
	}

	return {
		name: 'mercadopago',

		async createCheckout(credentials, request) {
			const totalMinor = request.items.reduce((sum, item) => sum + item.unitPriceMinor * item.quantity, 0);
			const body = {
				type: 'online',
				processing_mode: 'manual',
				total_amount: minorToDecimalString(totalMinor),
				external_reference: request.orderReference,
				expiration_time: expirationDuration(request.expiresAt, now()),
				// A test seller refuses real parties, so in sandbox mode the buyer's data stays
				// out and a Mercado Pago test buyer logs in to pay (spike L4). A direct-link order has no
				// payer: Mercado Pago tells who paid (odd/tasks/direct-raffle-checkout.md L3).
				...(request.sandbox || !request.payer
					? {}
					: {
							payer: {
								email: request.payer.email,
								first_name: request.payer.firstName,
								last_name: request.payer.lastName,
								identification: { type: request.payer.documentType, number: request.payer.documentNumber }
							}
						}),
				items: request.items.map((item) => {
					const description = itemDescription(item.description);
					return {
						// Mercado Pago refuses an item code over 30 characters; a variant UUID (36) loses its hyphens and tail.
						external_code: item.id.length <= 30 ? item.id : item.id.replace(/-/g, '').slice(0, 30),
						title: item.title,
						// What Checkout Pro may show of the product (checkout-insights L11); each only when known and usable.
						...(description ? { description } : {}),
						...(item.pictureUrl && isPublicHttpsUrl(item.pictureUrl) ? { picture_url: item.pictureUrl } : {}),
						...(item.categoryId ? { category_id: item.categoryId } : {}),
						quantity: item.quantity,
						unit_price: minorToDecimalString(item.unitPriceMinor)
					};
				}),
				config: {
					statement_descriptor: request.statementDescriptor.slice(0, 22),
					online: {
						success_url: request.returnUrls.success,
						failure_url: request.returnUrls.failure,
						pending_url: request.returnUrls.pending,
						auto_return: 'approved'
					}
				}
			};
			const created = await call<{ id: string; checkout_url: string }>(credentials, '/v1/orders', {
				method: 'POST',
				body: JSON.stringify(body),
				headers: { 'x-idempotency-key': request.idempotencyKey }
			});
			return { id: created.id, redirectUrl: created.checkout_url };
		},

		async getOrder(credentials, orderId) {
			// Anything else (an old numeric payment id, a crafted path) is no order of this account.
			if (!isOrderId(orderId)) throw new ProviderError('Not a Mercado Pago order id', 404);
			const order = await call<MercadoPagoOrder>(credentials, `/v1/orders/${orderId}`);
			// The order is mapped first, so an unreadable order fails before the payment is read.
			const payment = orderToPayment(order);
			return { ...payment, ...(await moneyOf(credentials, order)) };
		},

		async searchOrders(credentials, search) {
			const query = new URLSearchParams({
				begin_date: search.createdFrom.toISOString(),
				end_date: search.createdTo.toISOString(),
				offset: String(search.offset),
				limit: String(search.limit)
			});
			const page = await call<{ data?: MercadoPagoOrder[]; paging?: { total?: string | number } }>(credentials, `/v1/orders?${query}`);
			// No payment reads here: a search can bring thousands of orders, and the re-reads by id
			// (webhooks, reconciliation) bring the fees (ADR 0018).
			const results = (page.data ?? []).map((order) => orderToPayment(order));
			const reported = page.paging?.total;
			const total = reported === null || reported === undefined || reported === '' ? Number.NaN : Number(reported);
			if (Number.isFinite(total)) return { results, total };
			// Without a total, a full page means there may be more: the caller asks for the next one.
			return { results, total: search.offset + results.length + (results.length >= search.limit ? 1 : 0) };
		},

		async verifyAccount(credentials) {
			const me = await call<{ id: number; nickname?: string; tags?: unknown }>(credentials, '/users/me');
			// Test users carry the `test_user` tag, e.g. ["user_product_seller", "test_user", "normal"].
			const testUser = Array.isArray(me.tags) && me.tags.includes('test_user');
			return { collectorId: String(me.id), nickname: me.nickname ?? null, testUser };
		}
	};
}
