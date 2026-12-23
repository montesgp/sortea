import { describe, expect, it } from 'vitest';
import { couponRanges, formatCouponRange, formatCouponRanges } from '../src/index';

// odd/tasks/raffle-upgrade-2026-12-23.md S3: the ticket shows every coupon a person holds as ranges of
// consecutive numbers, "numeros del 00010 al 000160", so it is clear all of them are included.

const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

describe('coupon ranges (raffle upgrade S3)', () => {
	it('joins consecutive numbers into one range, padded to the campaign digits', () => {
		expect(formatCouponRanges(span(10, 160), 4)).toBe('0010 al 0160');
	});

	it('keeps a single number alone and separates the ranges clearly', () => {
		expect(formatCouponRanges([1, 2, 3, 7, 9, 10], 4)).toBe('0001 al 0003 · 0007 · 0009 al 0010');
		expect(formatCouponRanges([5], 4)).toBe('0005');
	});

	it('reads the numbers in any order and counts a repeated one once', () => {
		expect(couponRanges([9, 1, 3, 2, 10, 7, 2])).toEqual([
			[1, 3],
			[7, 7],
			[9, 10]
		]);
		expect(couponRanges([])).toEqual([]);
	});

	it('formats one range with the campaign digits, from coupon 0 to the last of the pool', () => {
		expect(formatCouponRange([0, 9999], 4)).toBe('0000 al 9999');
		expect(formatCouponRange([42, 42], 6)).toBe('000042');
	});

	it('handles the whole pool of 10.000 coupons and every-other-number interleaving', () => {
		expect(couponRanges(span(0, 9999))).toEqual([[0, 9999]]);
		const interleaved = span(0, 9999).filter((number) => number % 2 === 0);
		const ranges = couponRanges(interleaved);
		expect(ranges).toHaveLength(5000);
		expect(ranges.every(([from, to]) => from === to)).toBe(true);
	});
});
