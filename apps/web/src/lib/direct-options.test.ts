import { describe, expect, it } from 'vitest';
import { badgeLabels } from './direct-options';

// odd/tasks/raffle-upgrade-2026-12-23.md S2, L3: the badges' copy on /sorteo, from the badges the API computed.
const none = { savingsPercent: null, multiplier: null, bestPrice: false, mostChosen: false };

describe('badgeLabels', () => {
	it('names the multiplier once it is x2 or more, else the savings, then the best price and the most chosen', () => {
		expect(badgeLabels({ ...none, savingsPercent: 9 })).toEqual([{ kind: 'savings', text: 'Ahorrás 9%' }]);
		expect(badgeLabels({ ...none, savingsPercent: 60, multiplier: 2 })).toEqual([{ kind: 'multiplier', text: 'x2 chances' }]);
		expect(badgeLabels({ savingsPercent: 72, multiplier: 3, bestPrice: true, mostChosen: true })).toEqual([
			{ kind: 'multiplier', text: 'x3 chances' },
			{ kind: 'best', text: 'Mejor precio por chance' },
			{ kind: 'popular', text: 'La más elegida' }
		]);
		expect(badgeLabels({ ...none, mostChosen: true })).toEqual([{ kind: 'popular', text: 'La más elegida' }]);
	});

	it('shows nothing without badges, or for an option the API sent without them', () => {
		expect(badgeLabels(none)).toEqual([]);
		expect(badgeLabels(undefined)).toEqual([]);
	});
});
