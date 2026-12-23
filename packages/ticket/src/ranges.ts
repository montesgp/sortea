import { padEntryNumber } from '@sortea/domain';

/**
 * Coupons as ranges of consecutive numbers (odd/tasks/raffle-upgrade-2026-12-23.md S3): a person who
 * buys again holds many coupons, and "0010 al 0160" says every one of them is included where a list
 * would not fit on the ticket.
 */

/** From and to, both included; a single coupon is a range of one. */
export type CouponRange = readonly [from: number, to: number];

/** The numbers as ascending ranges of consecutive coupons, in any order and counting a repeated one once. */
export function couponRanges(numbers: readonly number[]): CouponRange[] {
	const sorted = [...new Set(numbers)].sort((a, b) => a - b);
	const ranges: [number, number][] = [];
	for (const number of sorted) {
		const last = ranges[ranges.length - 1];
		if (last && number === last[1] + 1) last[1] = number;
		else ranges.push([number, number]);
	}
	return ranges;
}

/** "0010 al 0160", or "0005" for a single coupon, padded to the campaign's digits. */
export function formatCouponRange([from, to]: CouponRange, entryDigits: number): string {
	return from === to ? padEntryNumber(from, entryDigits) : `${padEntryNumber(from, entryDigits)} al ${padEntryNumber(to, entryDigits)}`;
}

/** Every range of the numbers, separated by " · ": "0001 al 0003 · 0007 · 0009 al 0010". */
export function formatCouponRanges(numbers: readonly number[], entryDigits: number): string {
	return couponRanges(numbers)
		.map((range) => formatCouponRange(range, entryDigits))
		.join(' · ');
}

/** How many coupons a range holds. */
export const rangeSize = ([from, to]: CouponRange) => to - from + 1;
