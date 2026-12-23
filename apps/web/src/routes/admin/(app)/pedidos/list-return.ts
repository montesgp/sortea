/**
 * Going back from an order to the list it was opened from (odd/tasks/hotfix-2026-11-28.md S2). The list's
 * row links carry its query as `?volver=`; the detail rebuilds the back target from it, keeping only the
 * list's filters and page under the fixed `/admin/pedidos` path, so `volver` can never point anywhere else.
 */
export const listKeys = ['status', 'q', 'from', 'to', 'page'] as const;

const LIST = '/admin/pedidos';

/** The list's own query: only its filters and page, each trimmed and at most 100 characters. */
export function listQuery(params: URLSearchParams): string {
	const query = new URLSearchParams();
	for (const key of listKeys) {
		const value = params.get(key)?.trim();
		if (value && value.length <= 100) query.set(key, value);
	}
	return String(query);
}

/** Where "Volver a pedidos" goes: the orders list with the filters `volver` names, or the default list. */
export function backHref(volver: string | null): string {
	const query = volver ? listQuery(new URLSearchParams(volver)) : '';
	return query ? `${LIST}?${query}` : LIST;
}

const volver = (query: string) => `volver=${encodeURIComponent(query)}`;

/** An order's detail, carrying the list query it was opened from. */
export function orderHref(id: string, query: string): string {
	return query ? `${LIST}/${id}?${volver(query)}` : `${LIST}/${id}`;
}

/** A detail form's action: posts to the order itself, keeping the list query. */
export function orderAction(name: string, query: string): string {
	return query ? `?${volver(query)}&/${name}` : `?/${name}`;
}

/** Where a detail action lands: the order with its notice, keeping the list query. */
export function orderNotice(id: string, notice: string, query: string): string {
	return `${LIST}/${id}?${notice}${query ? `&${volver(query)}` : ''}`;
}

/**
 * Whether the page the browser came from is that same list: then "Volver a pedidos" goes back in the
 * browser's history, which also restores where the list was scrolled to.
 */
export function isSameList(from: URL | null | undefined, back: string): boolean {
	return Boolean(from) && from!.pathname === LIST && backHref(from!.search) === back;
}

/**
 * Whether a click on "Volver a pedidos" is a plain one (odd/tasks/cleanup-2026-11-28.md S1): with a modifier key
 * or another button than the primary one the browser opens the link itself (a new tab or window).
 */
export function isPlainClick(event: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'defaultPrevented'>): boolean {
	return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && !event.defaultPrevented;
}

/**
 * The list's address without its deletion notice (`eliminado`), or null when it has none: once shown, the list
 * drops it, so coming back to it does not show the notice again (odd/tasks/cleanup-2026-11-28.md S2).
 */
export function withoutNotice(url: URL): URL | null {
	if (!url.searchParams.has('eliminado')) return null;
	const clean = new URL(url);
	clean.searchParams.delete('eliminado');
	return clean;
}
