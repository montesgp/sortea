import { describe, expect, it } from 'vitest';
import { MIX_LANES, MIX_NOTE, MIX_PER_LANE, mixAnnouncement, mixAvailability, mixDeck, nextMix, urnCoupons, type UrnCouponsPayload } from './draw-urn';

// odd/tasks/raffle-upgrade-2026-12-23.md T4 (S5): "Mezclar" shows the coupons in play passing
// through an urn, as the reel and the bases show them, and decides nothing.

const payload = (count: number, names = ['Ju*** P.', 'Ma*** G.']): UrnCouponsPayload => ({
	campaign: { id: 'c1', round: 1, entryDigits: 4 },
	candidateCount: count,
	names,
	coupons: Array.from({ length: count }, (_, index): [number, number] => [index * 3, index % names.length])
});

describe('the coupons in play', () => {
	it('decodes the compact list into the coupon in full and the abbreviated name, as the reel shows them', () => {
		expect(urnCoupons(payload(3))).toEqual([
			{ entryNumber: '0000', maskedName: 'Ju*** P.' },
			{ entryNumber: '0003', maskedName: 'Ma*** G.' },
			{ entryNumber: '0006', maskedName: 'Ju*** P.' }
		]);
	});

	it('pads to the campaign digits and never invents a name', () => {
		const coupons = urnCoupons({ campaign: { id: 'c1', round: 1, entryDigits: 5 }, candidateCount: 1, names: [], coupons: [[42, 7]] });
		expect(coupons).toEqual([{ entryNumber: '00042', maskedName: '***' }]);
	});
});

describe('each mix', () => {
	const size = MIX_LANES * MIX_PER_LANE;

	it('shows a batch split into lanes, every coupon once, from a display-only shuffle', () => {
		const coupons = urnCoupons(payload(100));
		const deck = mixDeck(coupons.length, 'seed');
		const mix = nextMix(coupons, deck, 0);
		expect(mix.lanes).toHaveLength(MIX_LANES);
		const shown = mix.lanes.flat();
		expect(shown).toHaveLength(size);
		expect(new Set(shown.map((coupon) => coupon.entryNumber)).size).toBe(size);
		expect(new Set(shown)).toEqual(new Set(deck.slice(0, size).map((index) => coupons[index])));
		expect(mix.lanes[0]![0]).toEqual(coupons[deck[0]!]);
		expect(mix.lanes[1]![0]).toEqual(coupons[deck[1]!]);
		expect(mix.cursor).toBe(size);
	});

	it('cycles through the whole list over repeated mixes, so everyone passes in turn', () => {
		const coupons = urnCoupons(payload(50));
		const deck = mixDeck(coupons.length, 'seed');
		const seen = new Set<string>();
		let cursor = 0;
		for (let mix = 0; mix < Math.ceil(50 / size); mix++) {
			const next = nextMix(coupons, deck, cursor);
			for (const coupon of next.lanes.flat()) seen.add(coupon.entryNumber);
			cursor = next.cursor;
		}
		expect(seen.size).toBe(50);
		// The cursor wraps around: mixing is repeatable as many times as wanted.
		expect(nextMix(coupons, deck, cursor).lanes.flat()).toHaveLength(size);
	});

	it('with fewer coupons than a batch shows each one once, and nothing with none', () => {
		const few = urnCoupons(payload(4));
		const mix = nextMix(few, mixDeck(4, 'x'), 0);
		expect(mix.lanes.flat().map((coupon) => coupon.entryNumber).sort()).toEqual(['0000', '0003', '0006', '0009']);
		expect(nextMix([], [], 0)).toEqual({ lanes: [], cursor: 0 });
	});

	it('stays cheap with 10.000 coupons: one batch, never the whole list', () => {
		const coupons = urnCoupons(payload(10_000));
		const deck = mixDeck(coupons.length, 'big');
		expect(new Set(deck).size).toBe(10_000);
		expect(nextMix(coupons, deck, 9_995).lanes.flat()).toHaveLength(size);
	});

	it('words what it does for the live region', () => {
		expect(mixAnnouncement(1)).toBe('Mezclando el único cupón en juego.');
		expect(mixAnnouncement(1234)).toBe('Mezclando los 1.234 cupones en juego.');
	});
});

describe('when "Mezclar" is available', () => {
	const view = (overrides: { status?: string; publishedAt?: string | null; candidateCount?: number | null; manifest?: boolean } = {}) => ({
		campaign: { status: overrides.status ?? 'awarding' },
		manifest: overrides.manifest === false ? null : { publishedAt: overrides.publishedAt === undefined ? '2026-11-29T01:00:00Z' : overrides.publishedAt },
		appPrizes: { candidateCount: overrides.candidateCount === undefined ? 12 : overrides.candidateCount }
	});

	it('before and between tiradas, with the campaign awarding and the manifest published', () => {
		expect(mixAvailability(view(), false)).toEqual({ enabled: true, reason: null });
	});

	it('not while a tirada is on screen', () => {
		expect(mixAvailability(view(), true)).toEqual({ enabled: false, reason: 'Se mezcla antes o después de cada tirada, no durante.' });
	});

	it('not before the close and the published manifest', () => {
		expect(mixAvailability(view({ status: 'open' }), false)).toEqual({ enabled: false, reason: 'Se mezcla con la campaña en adjudicación, con el manifiesto publicado.' });
		expect(mixAvailability(view({ manifest: false }), false).enabled).toBe(false);
		expect(mixAvailability(view({ publishedAt: null }), false).enabled).toBe(false);
	});

	it('not with no coupon left in play', () => {
		expect(mixAvailability(view({ candidateCount: 0 }), false)).toEqual({ enabled: false, reason: 'No quedan cupones en juego para mezclar.' });
	});

	it('says to the operator that it decides nothing', () => {
		expect(MIX_NOTE).toBe('Mezclar es solo para mostrar: no cambia el resultado, los cupones en juego ni el número de drand comprometido, y no guarda nada.');
	});
});
