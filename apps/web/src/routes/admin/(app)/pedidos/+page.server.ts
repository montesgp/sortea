import type { OrderOrigin } from '@sortea/domain';
import { fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { dev } from '$app/env';
import { adminApi, adminListLoad } from '#lib/server/admin.js';
import { listKeys, listQuery } from './list-return.js';
import type { Actions, PageServerLoad } from './$types';

interface OrdersPage {
	orders: { id: string; reference: string; status: string; totalMinor: number; currency: string; deliveryMethod: string; buyer: string; email: string; province: string | null; createdAt: string; paidAt: string | null;
		/** Carrito or Enlace directo, and a paid direct-link order nothing was sent to (odd/tasks/direct-raffle-checkout.md S6, S7). */
		origin: OrderOrigin;
		buyerEmailMissing: boolean;
		/** Only with `orders.manage`: whether the owner may delete it, and why an expired one stays (owner-feedback-2026-11-27 S1). */
		deletable?: boolean;
		deletionReason?: string;
	}[];
	page: number;
	pageSize: number;
	total: number;
}

const orderId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `?eliminado=<reference>` is where deleting an expired order lands (odd/tasks/order-buyer-data.md S4); anything else is ignored. */
const deletedReference = (value: string | null) => (value && /^[A-Z0-9-]{4,24}$/.test(value) ? value : null);

/**
 * The list's last filters and page, remembered by the browser (odd/tasks/owner-feedback-2026-11-29.md S2): only on
 * /admin/pedidos, for a working day, and only the list query `listQuery` rebuilds, so it can only ever restore this list.
 */
const REMEMBERED = 'sortea_orders_list';
const CLEAR = 'limpiar';

function remember(event: Pick<RequestEvent, 'cookies' | 'url'>, query: string) {
	event.cookies.set(REMEMBERED, query, { path: '/admin/pedidos', httpOnly: true, secure: !dev || event.url.protocol === 'https:', sameSite: 'lax', maxAge: 60 * 60 * 8 });
}

// Paid orders by default; "Todos" (`status=todos`) lists every status (owner-feedback-2026-11-17 S1).
// `listQuery` is the address's own filters and page, which each order's link carries back (hotfix-2026-11-28 S2).
// A filtered list is remembered; the bare address (the menu, the overview, "Volver a pedidos" without `volver`)
// opens the remembered one, and «Limpiar» (`?limpiar=1`) forgets it (owner-feedback-2026-11-29 S2). Any other
// address, such as a deletion notice from the default list, shows as it is.
export const load: PageServerLoad = async (event) => {
	const query = listQuery(event.url.searchParams);
	if (event.url.searchParams.has(CLEAR)) {
		event.cookies.delete(REMEMBERED, { path: '/admin/pedidos' });
		redirect(303, '/admin/pedidos');
	}
	if (query) remember(event, query);
	else if (!event.url.search) {
		const remembered = listQuery(new URLSearchParams(event.cookies.get(REMEMBERED) ?? ''));
		if (remembered) redirect(303, `/admin/pedidos?${remembered}`);
	}
	return {
		...(await adminListLoad<OrdersPage>(event, '/admin/orders', listKeys, { from: 'Desde', to: 'Hasta' }, { status: 'paid' })),
		deleted: deletedReference(event.url.searchParams.get('eliminado')),
		listQuery: query
	};
};

export const actions: Actions = {
	/**
	 * "Eliminar" in an order's row (odd/tasks/owner-feedback-2026-11-27.md S1), two steps without
	 * JavaScript: the first post asks for confirmation in that row, "Sí, eliminar" posts again with
	 * confirm=yes. The form posts to the list's own address, so the filters survive both steps; the API
	 * decides which orders may go (order-buyer-data S4) and says why not. A deletion reloads the same list
	 * with its notice.
	 */
	deleteOrder: async (event) => {
		const form = await event.request.formData();
		const id = String(form.get('id') ?? '');
		if (!orderId.test(id)) return fail(400, { action: 'deleteOrder' as const, ok: false, id: '', message: 'No encontramos ese pedido.' });
		if (form.get('confirm') !== 'yes') return { action: 'deleteOrder' as const, confirm: true, id };
		const result = await adminApi<{ deleted: boolean; reference: string }>(event, `/admin/orders/${id}`, { method: 'DELETE' });
		if (!result.ok) return fail(result.status, { action: 'deleteOrder' as const, ok: false, id, message: result.message });
		const params = new URLSearchParams();
		for (const key of listKeys) {
			const value = event.url.searchParams.get(key);
			if (value) params.set(key, value);
		}
		params.set('eliminado', result.data.reference);
		redirect(303, `/admin/pedidos?${params}`);
	}
};
