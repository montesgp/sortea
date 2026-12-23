import { fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { paymentRedirect } from '#lib/payment-redirect.js';
import { api } from '#lib/server/api.js';
import { purchaseContext } from '#lib/server/purchase-context.js';
import { saveReceipt } from '#lib/server/receipt.js';
import { trackingAttribution } from '#lib/server/tracking.js';

/**
 * The raffle button's action with the direct payment on (odd/tasks/direct-raffle-checkout.md S1, L4),
 * shared by /enlaces and /sorteo (odd/tasks/sorteo-route.md S2): a form POST, so a preview or a
 * prefetch never creates an order. The API decides whether the setting is on, the product and its
 * price; this keeps the receipt like the cart's checkout, so the return page shows the purchase the
 * same way (S4), and follows only the checked payment address. /sorteo's picker sends the option the
 * buyer chose (odd/tasks/sorteo-route.md S4, S6): only its id goes on, the API checks and prices it.
 * The purchase context (odd/tasks/checkout-insights.md S2) names the page the button is on.
 */
export async function directRaffleCheckout(event: RequestEvent) {
	const form = await event.request.formData().catch(() => null);
	const variantId = chosenOption(form);
	const page = event.url.pathname.startsWith('/sorteo') ? 'sorteo' : 'enlaces';
	const result = await api<{ reference: string; accessCode: string; redirectUrl: string }>(event, '/checkout/direct-orders', {
		method: 'POST',
		// The links this browser came through (tracking-links S3); the API keeps only the valid ones.
		body: { attribution: trackingAttribution(event.cookies), ...(variantId ? { variantId } : {}), context: purchaseContext(event.request, form, page) }
	});
	if (!result.ok) return fail(result.status, { raffle: { message: result.message } });

	saveReceipt(event.cookies, { reference: result.data.reference, accessCode: result.data.accessCode });
	// Mercado Pago is another origin; only the payment URL checked here may be followed.
	const payment = paymentRedirect(result.data.redirectUrl, event.url.origin);
	if (!payment) return fail(502, { raffle: { message: 'No pudimos iniciar el pago. Probá de nuevo en unos minutos' } });
	redirect(303, payment.location, { external: payment.external });
}

/** The `variantId` field of /sorteo's form; /enlaces posts none (and possibly no body at all). */
function chosenOption(form: FormData | null): string | null {
	const value = form?.get('variantId');
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}
