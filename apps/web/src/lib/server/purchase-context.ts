import { SECONDS_ON_PAGE_MAX, USER_AGENT_MAX, type CheckoutContextInput, type CheckoutPage } from '@sortea/domain';

/** The hidden fields `PurchaseContextFields` adds to a purchase form. */
export const CONTEXT_FIELDS = { referrer: 'ctxReferrer', seconds: 'ctxSeconds' } as const;

/**
 * The purchase context the web sends with a new order (odd/tasks/checkout-insights.md S2): the page,
 * the referrer host and the seconds on the page that the page's script put in its hidden fields
 * (empty without JavaScript), and the browser's user agent. The API checks each field again and adds
 * the client address the web relays; nothing here can refuse an order.
 */
export function purchaseContext(request: Request, form: FormData | null, page: CheckoutPage): CheckoutContextInput {
	const referrer = form?.get(CONTEXT_FIELDS.referrer);
	const seconds = form?.get(CONTEXT_FIELDS.seconds);
	const counted = typeof seconds === 'string' && /^\d{1,6}$/.test(seconds) ? Number(seconds) : null;
	return {
		page,
		referrerHost: typeof referrer === 'string' && referrer !== '' && referrer.length <= 260 ? referrer : null,
		secondsOnPage: counted !== null && counted <= SECONDS_ON_PAGE_MAX ? counted : null,
		userAgent: request.headers.get('user-agent')?.slice(0, USER_AGENT_MAX) || null
	};
}
