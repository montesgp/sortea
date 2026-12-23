import { describe, expect, it } from 'vitest';
import { dropIndex, moveLink, orderValues, positionMessage } from './link-order';

// odd/tasks/link-page.md S10: the link page editor reorders its channel rows by drag and drop
// or with "Subir"/"Bajar", and rewrites the "Orden" numbers the server already reads.

const order = ['raffle', 'facebook', 'instagram', 'youtube'] as const;

describe('moveLink (S10)', () => {
	it('moves a channel up and down one place', () => {
		expect(moveLink(order, 2, 1)).toEqual(['raffle', 'instagram', 'facebook', 'youtube']);
		expect(moveLink(order, 1, 2)).toEqual(['raffle', 'instagram', 'facebook', 'youtube']);
	});

	it('moves a channel to any place, the others keeping their order', () => {
		expect(moveLink(order, 3, 0)).toEqual(['youtube', 'raffle', 'facebook', 'instagram']);
		expect(moveLink(order, 0, 3)).toEqual(['facebook', 'instagram', 'youtube', 'raffle']);
	});

	it('keeps the first and the last in place past the ends, and ignores an unknown row', () => {
		expect(moveLink(order, 0, -1)).toEqual(order);
		expect(moveLink(order, 3, 4)).toEqual(order);
		expect(moveLink(order, 7, 0)).toEqual(order);
	});

	it('never changes the list it was given', () => {
		const list = [...order];
		moveLink(list, 0, 3);
		expect(list).toEqual(order);
	});
});

describe('dropIndex (S10)', () => {
	// Rows 40 px tall from y = 0: their middles are at 20, 60, 100 and 140.
	const middles = [20, 60, 100, 140];

	it('drops a dragged row where the pointer is, past the middle of the rows above it', () => {
		expect(dropIndex(middles, 3, 0)).toBe(0);
		expect(dropIndex(middles, 3, 59)).toBe(1);
		expect(dropIndex(middles, 0, 61)).toBe(1);
		expect(dropIndex(middles, 0, 101)).toBe(2);
	});

	it('keeps the row in place until the pointer passes a neighbour, and clamps to the ends', () => {
		expect(dropIndex(middles, 1, 50)).toBe(1);
		expect(dropIndex(middles, 1, 70)).toBe(1);
		expect(dropIndex(middles, 0, -500)).toBe(0);
		expect(dropIndex(middles, 0, 900)).toBe(3);
	});
});

describe('orderValues and positionMessage (S10)', () => {
	it('numbers every channel from 1 in the new order, as the "Orden" fields send it', () => {
		expect(orderValues(moveLink(order, 3, 0))).toEqual({ youtube: '1', raffle: '2', facebook: '3', instagram: '4' });
	});

	it('announces the new place in Spanish', () => {
		expect(positionMessage('Instagram', 1, 9)).toBe('Instagram: posición 2 de 9');
	});
});
