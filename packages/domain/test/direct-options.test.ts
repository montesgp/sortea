import { describe, expect, it } from 'vitest';
import { bundleContents, MAX_CHANCES_PER_UNIT, optionBadges, shownBadge } from '../src';

// odd/tasks/raffle-upgrade-2026-12-23.md S2, L3: the badges of the /sorteo options are computed from the
// options themselves, so each one is always true.

/** The approved table (S2): price in minor units, chances per unit. */
const table = [
	{ name: 'Calcomanía digital', unitPriceMinor: 550_000, chances: 1 },
	{ name: 'Checklist de viaje', unitPriceMinor: 1_500_000, chances: 3 },
	{ name: 'Pack Ruta', unitPriceMinor: 2_000_000, chances: 5 },
	{ name: 'Manual técnico', unitPriceMinor: 5_000_000, chances: 15 },
	{ name: 'Pack Taller', unitPriceMinor: 6_500_000, chances: 30 },
	{ name: 'Pack Completo', unitPriceMinor: 11_000_000, chances: 60 },
	{ name: 'Pack Fanático', unitPriceMinor: 17_000_000, chances: 100 },
	{ name: 'Pack Leyenda', unitPriceMinor: 22_500_000, chances: 150 }
];
const none = { savingsPercent: null, multiplier: null, bestPrice: false, mostChosen: false };

describe('MAX_CHANCES_PER_UNIT', () => {
	it('is 150 (S2)', () => {
		expect(MAX_CHANCES_PER_UNIT).toBe(150);
	});
});

describe('optionBadges (S2, L3)', () => {
	it('computes the S2 table against the 1-chance option', () => {
		const badges = optionBadges(table.map((option) => ({ ...option, paidOrders: 0 })));
		expect(badges).toEqual([
			none,
			{ ...none, savingsPercent: 9 },
			{ ...none, savingsPercent: 27 },
			{ ...none, savingsPercent: 39 },
			{ ...none, savingsPercent: 60, multiplier: 2 },
			// $1.833,33 a chance is exactly a third of $5.500: x3, computed without rounding errors.
			{ ...none, savingsPercent: 66, multiplier: 3 },
			{ ...none, savingsPercent: 69, multiplier: 3 },
			{ ...none, savingsPercent: 72, multiplier: 3, bestPrice: true }
		]);
		// What the page shows: the multiplier once it is x2 or more, else the savings.
		expect(badges.map(shownBadge)).toEqual([
			null,
			{ kind: 'savings', value: 9 },
			{ kind: 'savings', value: 27 },
			{ kind: 'savings', value: 39 },
			{ kind: 'multiplier', value: 2 },
			{ kind: 'multiplier', value: 3 },
			{ kind: 'multiplier', value: 3 },
			{ kind: 'multiplier', value: 3 }
		]);
	});

	it('marks the most chosen only on the option with strictly the most paid orders, once it has any', () => {
		const withOrders = (counts: number[]) => optionBadges(table.slice(0, 3).map((option, index) => ({ ...option, paidOrders: counts[index]! }))).map((badge) => badge.mostChosen);
		expect(withOrders([0, 0, 0])).toEqual([false, false, false]);
		expect(withOrders([2, 5, 1])).toEqual([false, true, false]);
		expect(withOrders([4, 4, 1])).toEqual([false, false, false]);
		expect(withOrders([0, 0, 1])).toEqual([false, false, true]);
	});

	it('shows no savings under 1 % and no multiplier under x2', () => {
		// $100 a chance against $99,50: 0,5 % cheaper, x1.
		const badges = optionBadges([
			{ unitPriceMinor: 10_000, chances: 1, paidOrders: 0 },
			{ unitPriceMinor: 19_900, chances: 2, paidOrders: 0 }
		]);
		expect(badges).toEqual([none, { ...none, bestPrice: true }]);
		expect(badges.map(shownBadge)).toEqual([null, null]);
	});

	it('gives the best price to no one when the lowest price per chance is shared, or there is one option', () => {
		const tie = optionBadges([
			{ unitPriceMinor: 10_000, chances: 1, paidOrders: 0 },
			{ unitPriceMinor: 15_000, chances: 2, paidOrders: 0 },
			{ unitPriceMinor: 30_000, chances: 4, paidOrders: 0 }
		]);
		expect(tie.map((badge) => badge.bestPrice)).toEqual([false, false, false]);
		expect(tie.map((badge) => badge.savingsPercent)).toEqual([null, 25, 25]);
		expect(optionBadges([{ unitPriceMinor: 10_000, chances: 1, paidOrders: 3 }])).toEqual([{ ...none, mostChosen: true }]);
		expect(optionBadges([])).toEqual([]);
	});

	it('measures savings against the 1-chance option, never giving it a savings badge', () => {
		// The checklist costs more per chance ($6.000) than the sticker: it saves nothing, and the sticker is the base.
		const badges = optionBadges([
			{ unitPriceMinor: 550_000, chances: 1, paidOrders: 0 },
			{ unitPriceMinor: 1_800_000, chances: 3, paidOrders: 0 },
			{ unitPriceMinor: 5_000_000, chances: 15, paidOrders: 0 }
		]);
		expect(badges).toEqual([none, none, { ...none, savingsPercent: 39, bestPrice: true }]);
	});

	it('uses the cheapest 1-chance option as the base, and shows no savings or multiplier without one', () => {
		const two = optionBadges([
			{ unitPriceMinor: 600_000, chances: 1, paidOrders: 0 },
			{ unitPriceMinor: 500_000, chances: 1, paidOrders: 0 },
			{ unitPriceMinor: 2_500_000, chances: 10, paidOrders: 0 }
		]);
		expect(two).toEqual([none, none, { ...none, savingsPercent: 50, multiplier: 2, bestPrice: true }]);
		const noSingle = optionBadges([
			{ unitPriceMinor: 1_500_000, chances: 3, paidOrders: 0 },
			{ unitPriceMinor: 5_000_000, chances: 15, paidOrders: 0 }
		]);
		expect(noSingle).toEqual([none, { ...none, bestPrice: true }]);
	});

	it('compares against the 1-chance option whatever the order of the options', () => {
		const badges = optionBadges([
			{ unitPriceMinor: 22_500_000, chances: 150, paidOrders: 0 },
			{ unitPriceMinor: 550_000, chances: 1, paidOrders: 0 }
		]);
		expect(badges).toEqual([{ ...none, savingsPercent: 72, multiplier: 3, bestPrice: true }, none]);
	});
});

describe('bundleContents (S2)', () => {
	it('reads the "Incluye:" line of a product description as short labels', () => {
		expect(bundleContents('Todo junto.\nIncluye: Manual técnico, Checklist de viaje, Calcomanía digital y Voucher 10% en mano de obra.\nVale hasta junio.')).toEqual([
			'Manual técnico',
			'Checklist de viaje',
			'Calcomanía digital',
			'Voucher 10% en mano de obra'
		]);
		expect(bundleContents('Incluye: Calcomanía digital y Checklist de viaje')).toEqual(['Calcomanía digital', 'Checklist de viaje']);
		expect(bundleContents('  incluye:   Manual técnico  ')).toEqual(['Manual técnico']);
	});

	it('is empty for a description without that line, or with an unusable one', () => {
		expect(bundleContents('Guía en PDF de mantenimiento preventivo. Incluye: checklists para usar en el taller.')).toEqual([]);
		expect(bundleContents('')).toEqual([]);
		expect(bundleContents('Incluye:')).toEqual([]);
		expect(bundleContents('Incluye: , y .')).toEqual([]);
		expect(bundleContents(`Incluye: ${'x'.repeat(61)}`)).toEqual([]);
		expect(bundleContents(`Incluye: ${Array.from({ length: 9 }, (_, index) => `Cosa ${index}`).join(', ')}`)).toEqual([]);
	});
});
