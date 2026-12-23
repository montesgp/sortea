import { randomUUID } from 'node:crypto';
import { buyerNameSchema, orderEmailSchema, type CheckoutContextView, type OrderOrigin } from '@sortea/domain';
import { fail, redirect } from '@sveltejs/kit';
import { adminApi, adminLoad } from '#lib/server/admin.js';
import { backHref, listQuery, orderNotice } from '../list-return.js';
import type { Actions, PageServerLoad } from './$types';

interface OrderDetail {
	id: string;
	reference: string;
	status: string;
	currency: string;
	subtotalMinor: number;
	deliveryFeeMinor: number;
	totalMinor: number;
	deliveryMethod: string;
	createdAt: string;
	paidAt: string | null;
	/** Carrito, Enlace directo (odd/tasks/direct-raffle-checkout.md S7) or Selección de chances (odd/tasks/checkout-insights.md S1). */
	origin: OrderOrigin;
	/** Paid without an email from Mercado Pago: the purchase was not sent (S6). */
	buyerEmailMissing: boolean;
	piiVisible: boolean;
	/** A direct-link order waiting for its payment has no buyer yet (odd/tasks/order-buyer-data.md S3). */
	hasBuyer?: boolean;
	buyer: {
		firstName: string;
		lastName: string;
		/** Where a direct-link name came from (odd/tasks/order-buyer-data.md S1); null on cart orders. */
		nameSource?: 'payer' | 'card' | 'manual' | null;
		email: string;
		phone: string | null;
		province: string | null;
		city: string | null;
		document: string | null;
		address: Record<string, string> | null;
	};
	items: { name: string; kind: string; quantity: number; unitPriceMinor: number; lineTotalMinor: number }[];
	/** `operationId`: the Mercado Pago operation number, null until Mercado Pago reports it (S2). */
	payments: { providerPaymentId: string; operationId?: string | null; status: string; statusDetail: string | null; amountMinor: number; approvedAt: string | null; updatedAt: string }[];
	entries: { number: number; status: string }[];
	/** Coupon digits of the order's campaign (ADR 0014 §1). */
	entryDigits: number;
	/** The campaign the coupons belong to (S9, owner feedback 2026-11-11b). */
	campaignTitle: string | null;
	/** Every consent stored with the order, a `winner_publicity` decision recorded before S3 (owner-feedback-2026-11-14) included. */
	consents: { purpose: string; granted: boolean; policyVersion: string; recordedAt: string }[];
	/** Paid, with a purchase email that can be sent again (odd/tasks/checkout-two-steps.md S5). */
	resendable: boolean;
	/** The same buyer's other orders and every chance they hold; only with `orders.pii` (odd/tasks/direct-raffle-checkout.md S13). */
	person?: {
		otherOrders: {
			id: string;
			reference: string;
			status: string;
			origin: OrderOrigin;
			totalMinor: number;
			currency: string;
			createdAt: string;
			items: { name: string; quantity: number }[];
			entries: { number: number; status: string }[];
			entryDigits: number;
			campaignTitle: string | null;
		}[];
		/** More orders exist than the most recent ones listed. */
		otherOrdersTruncated: boolean;
		/** Eligible chances across all the person's orders, per campaign. */
		chances: { campaignId: string; campaignTitle: string; entryDigits: number; count: number; numbers: number[] }[];
	} | null;
	/** How the buyer reached the payment; the API sends it only to platform admins (odd/tasks/checkout-insights.md S2). */
	checkoutContext?: CheckoutContextView | null;
}

/** The list this order was opened from (`?volver=`, hotfix-2026-11-28 S2): only the list's filters and page. */
const backQuery = (url: URL) => listQuery(new URLSearchParams(url.searchParams.get('volver') ?? ''));

/**
 * `?reenvio=listo` is where a resend lands and `?nombre=listo` a saved name: the notice survives the
 * redirect, and a reload posts nothing. `back` is where "Volver a pedidos" goes, always the orders list.
 */
export const load: PageServerLoad = async (event) => ({
	order: await adminLoad<OrderDetail>(event, `/admin/orders/${event.params.id}`),
	resent: event.url.searchParams.get('reenvio') === 'listo',
	named: event.url.searchParams.get('nombre') === 'listo',
	back: backHref(backQuery(event.url)),
	backQuery: backQuery(event.url)
});

export const actions: Actions = {
	/**
	 * "Reenviar la compra" (S5), two steps without JavaScript: the first post checks the optional
	 * corrected email and asks for confirmation with a fresh request id; "Sí, enviar" posts again with
	 * confirm=yes. The API decides who may, which orders, the limit and the email itself; the id makes
	 * a repeated post send once, and success redirects (303) so a reload does not post again.
	 */
	resend: async (event) => {
		const form = await event.request.formData();
		const typed = String(form.get('email') ?? '').trim();
		const email = typed ? orderEmailSchema.safeParse(typed) : null;
		if (email && !email.success) return fail(400, { action: 'resend', ok: false, email: typed, message: 'Ingresá un email válido' });
		const corrected = email?.data ?? '';
		if (form.get('confirm') !== 'yes') return { action: 'resend', confirm: true, email: corrected, requestId: randomUUID() };

		const requestId = String(form.get('requestId') ?? '');
		const result = await adminApi<{ to: string; emailCorrected: boolean; resendsLeft: number }>(event, `/admin/orders/${event.params.id}/resend`, {
			method: 'POST',
			body: { requestId, ...(corrected ? { email: corrected } : {}) }
		});
		if (!result.ok) return fail(result.status, { action: 'resend', ok: false, email: corrected, message: result.message });
		redirect(303, orderNotice(event.params.id, 'reenvio=listo', backQuery(event.url)));
	},

	/**
	 * "Editar nombre" (odd/tasks/order-buyer-data.md S3): the owner sets the buyer's first and last name.
	 * The names are checked here as the API checks them, so a slip comes back with what was typed; the
	 * API decides who may (orders.manage and orders.pii) and which orders.
	 */
	buyerName: async (event) => {
		const form = await event.request.formData();
		const typed = { firstName: String(form.get('firstName') ?? '').trim(), lastName: String(form.get('lastName') ?? '').trim() };
		const name = buyerNameSchema.safeParse(typed);
		if (!name.success) return fail(400, { action: 'buyerName', ok: false, ...typed, message: name.error.issues[0]?.message ?? 'Revisá el nombre y el apellido' });
		const result = await adminApi(event, `/admin/orders/${event.params.id}/buyer-name`, { method: 'PATCH', body: name.data });
		if (!result.ok) return fail(result.status, { action: 'buyerName', ok: false, ...typed, message: result.message });
		redirect(303, orderNotice(event.params.id, 'nombre=listo', backQuery(event.url)));
	}
};
