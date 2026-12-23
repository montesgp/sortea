/**
 * Reordering the link page editor's channel rows (odd/tasks/link-page.md S10): by drag and drop
 * or with "Subir"/"Bajar". The rows keep their "Orden" number fields, so the server reads the
 * new order as before and the numbers alone still work without JavaScript.
 */

/** The list with the row at `from` moved to `to`, clamped to the ends; an unknown row changes nothing. */
export function moveLink<T>(items: readonly T[], from: number, to: number): T[] {
	const next = [...items];
	if (from < 0 || from >= next.length) return next;
	const [moved] = next.splice(from, 1);
	next.splice(Math.min(Math.max(to, 0), next.length), 0, moved!);
	return next;
}

/**
 * Where a dragged row lands: after every other row whose middle is above the pointer.
 * `middles` are the rows' vertical centers in their current order, the dragged one included.
 */
export function dropIndex(middles: readonly number[], from: number, pointerY: number): number {
	return middles.filter((middle, index) => index !== from && middle < pointerY).length;
}

/** The "Orden" value of every row, from 1 in the given order. */
export function orderValues<T extends string>(items: readonly T[]): Record<T, string> {
	return Object.fromEntries(items.map((item, index) => [item, String(index + 1)])) as Record<T, string>;
}

/** What the live region says after a move. */
export const positionMessage = (label: string, index: number, total: number) => `${label}: posición ${index + 1} de ${total}`;
