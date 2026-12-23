import { describe, expect, it } from 'vitest';
import { conversionBarWidth, conversionHref, durationLabel, percentLabel } from './conversion';

// odd/tasks/checkout-insights.md S3: the console's conversion page writes the time to pay and draws a bar per row.
describe('durationLabel', () => {
	it('writes seconds, minutes and hours the way people say them', () => {
		expect(durationLabel(0)).toBe('0 s');
		expect(durationLabel(45)).toBe('45 s');
		expect(durationLabel(60)).toBe('1 min');
		expect(durationLabel(360)).toBe('6 min');
		expect(durationLabel(552)).toBe('9 min 12 s');
		expect(durationLabel(3600)).toBe('1 h');
		expect(durationLabel(3_900)).toBe('1 h 5 min');
		expect(durationLabel(90_061)).toBe('25 h 1 min');
	});

	it('is a dash without paid orders', () => {
		expect(durationLabel(null)).toBe('—');
	});
});

describe('conversionBarWidth', () => {
	it('is the conversion as a width from 0 to 100, none without orders', () => {
		expect(conversionBarWidth(66.7)).toBe('66.7%');
		expect(conversionBarWidth(0)).toBe('0%');
		expect(conversionBarWidth(140)).toBe('100%');
		expect(conversionBarWidth(null)).toBe('0%');
	});
});

describe('percentLabel', () => {
	it('writes the conversion with a decimal comma, a dash without orders', () => {
		expect(percentLabel(66.7)).toBe('66,7 %');
		expect(percentLabel(40)).toBe('40 %');
		expect(percentLabel(0)).toBe('0 %');
		expect(percentLabel(null)).toBe('—');
	});
});

// odd/tasks/checkout-insights.md S6: the page's address carries the campaign and the days, so a view can be shared.
describe('conversionHref', () => {
	it('names the campaign and the typed days, leaving out an empty one', () => {
		expect(conversionHref('o1', 'c1')).toBe('/admin/plataforma/o1/conversion?campaign=c1');
		expect(conversionHref('o1', 'todas', { from: '22/11/2026', to: '28/11/2026' })).toBe('/admin/plataforma/o1/conversion?campaign=todas&from=22%2F11%2F2026&to=28%2F11%2F2026');
		expect(conversionHref('o1', 'c1', { from: '', to: '28/11/2026' })).toBe('/admin/plataforma/o1/conversion?campaign=c1&to=28%2F11%2F2026');
		expect(conversionHref('o1', '')).toBe('/admin/plataforma/o1/conversion');
	});
});
