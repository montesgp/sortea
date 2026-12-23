/**
 * Payment provider port. The domain never talks to Mercado Pago directly; it
 * receives verified facts from here. Credentials are passed per call because
 * every organization has its own account (FR-ORG-03, FR-PAY-01).
 *
 * Checkout Pro runs through the Orders API (ADR 0018): one Mercado Pago order
 * per checkout. Its id (`ORD...`) is the provider payment id the platform
 * stores, so a checkout has one payment row however many attempts the buyer makes.
 */
export interface ProviderCredentials {
	readonly accessToken: string;
	readonly webhookSecret: string;
}

/**
 * One line Mercado Pago charges for. The picture, description and category only describe the product to
 * Checkout Pro, which decides whether to show them (odd/tasks/checkout-insights.md L11); each is optional.
 */
export interface ProviderCheckoutItem {
	readonly id: string;
	readonly title: string;
	readonly quantity: number;
	readonly unitPriceMinor: number;
	readonly currency: string;
	/** An absolute public https address (`isPublicHttpsUrl`); anything else is not sent. */
	readonly pictureUrl?: string;
	readonly description?: string;
	readonly categoryId?: 'virtual_goods' | 'others';
}

export interface ProviderCheckoutRequest {
	readonly orderReference: string;
	readonly idempotencyKey: string;
	readonly items: readonly ProviderCheckoutItem[];
	/** Absent on a direct-link order: Mercado Pago asks whoever pays (odd/tasks/direct-raffle-checkout.md S1). */
	readonly payer?: { email: string; firstName: string; lastName: string; documentType: string; documentNumber: string };
	/** The account is a sandbox (test) account; Mercado Pago refuses real buyers there. */
	readonly sandbox: boolean;
	readonly returnUrls: { success: string; failure: string; pending: string };
	readonly expiresAt: Date;
	readonly statementDescriptor: string;
}

export interface Checkout {
	/** The Mercado Pago order id. */
	readonly id: string;
	readonly redirectUrl: string;
}

/** What the provider reports for one checkout (a Mercado Pago order and its transactions). */
export interface ProviderPayment {
	readonly id: string;
	/** The provider's status word; `mapMercadoPagoStatus` turns it into the internal one. */
	readonly status: string;
	readonly statusDetail: string | null;
	readonly externalReference: string | null;
	readonly amountMinor: number;
	readonly currency: string;
	readonly collectorId: string | null;
	readonly approvedAt: Date | null;
	/** Money returned to the buyer so far; equals the amount after a full refund. */
	readonly refundedMinor: number;
	/** Fees charged to the merchant and the net it receives, when the provider reports them (FR-PAY-06). */
	readonly feeMinor: number | null;
	readonly netMinor: number | null;
	/** When the money becomes available to the merchant, and whether it already was. */
	readonly releaseDate: Date | null;
	readonly releaseStatus: string | null;
	readonly updatedAt: Date | null;
	/** Payment transactions in the order; 0 while the buyer has not tried to pay. */
	readonly attempts: number;
	/**
	 * The Mercado Pago operation number: the numeric Payments API id of the payment that took the money,
	 * the number the account's activity shows (odd/tasks/order-buyer-data.md S2). Null while the order took none.
	 */
	readonly operationId: string | null;
	/**
	 * Who paid, read with the fees (odd/tasks/direct-raffle-checkout.md L6). Null when it is unknown: the
	 * order took no money, it came from a search, or the payment read failed.
	 */
	readonly payer: ProviderPayer | null;
}

/** The payer as the provider reports it; any field it does not report is null. */
export interface ProviderPayer {
	readonly id: string | null;
	readonly email: string | null;
	readonly firstName: string | null;
	readonly lastName: string | null;
	/**
	 * Where the name came from (odd/tasks/order-buyer-data.md S1): the payer, or the card holder (`card`), whose
	 * whole name is the first name. Null when there is no name.
	 */
	readonly nameSource: 'payer' | 'card' | null;
	readonly phone: string | null;
	readonly identification: { readonly type: string; readonly number: string } | null;
}

export interface OrderSearch {
	/** Inclusive range over the order's creation time, the only date the Orders search filters by. */
	readonly createdFrom: Date;
	readonly createdTo: Date;
	readonly offset: number;
	readonly limit: number;
}

export interface OrderSearchPage {
	readonly results: readonly ProviderPayment[];
	/** Orders matching the search. When the provider does not state it, a full page counts one more, so the caller asks for the next page. */
	readonly total: number;
}

/**
 * Mercado Pago order ids are `ORD` plus letters and digits (`ORDTST...` for test orders,
 * `ORDSIM...` for the local simulator). Payments stored before the Orders API (ADR 0018)
 * hold numeric Payments API ids, which are not order ids.
 */
export const ORDER_ID = /^ORD[0-9A-Za-z]{1,60}$/;

export function isOrderId(id: string): boolean {
	return ORDER_ID.test(id);
}

/**
 * Whether Mercado Pago can fetch an address: https, a domain name with a dot, never a local name or an IP
 * literal (a product image is never served from a bare address, and a private one must not leave).
 */
export function isPublicHttpsUrl(value: string): boolean {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	if (url.protocol !== 'https:' || url.username || url.password) return false;
	const host = url.hostname.toLowerCase().replace(/\.$/, '');
	if (host.startsWith('[') || /^[\d.]+$/.test(host) || !host.includes('.')) return false;
	return !/(^|\.)(localhost|local|internal)$/.test(host);
}

/** The Orders search returns at most this many orders per page. */
export const ORDER_SEARCH_PAGE_SIZE = 50;

export interface ProviderAccount {
	readonly collectorId: string;
	readonly nickname: string | null;
	/** Mercado Pago reports a test user (`test_user` tag): its money is fictitious. The simulator's accounts are too. */
	readonly testUser: boolean;
	/** The account belongs to the local simulator. */
	readonly simulator?: true;
}

export interface PaymentProvider {
	readonly name: 'mercadopago';
	createCheckout(credentials: ProviderCredentials, request: ProviderCheckoutRequest): Promise<Checkout>;
	/** Reads one order of the credentials' own account; another account's order is a 404. */
	getOrder(credentials: ProviderCredentials, orderId: string): Promise<ProviderPayment>;
	/** Orders of the credentials' own account created in a time range (reconciliation). */
	searchOrders(credentials: ProviderCredentials, search: OrderSearch): Promise<OrderSearchPage>;
	verifyAccount(credentials: ProviderCredentials): Promise<ProviderAccount>;
}

export class ProviderError extends Error {
	constructor(
		message: string,
		readonly status: number | null
	) {
		super(message);
	}
}
