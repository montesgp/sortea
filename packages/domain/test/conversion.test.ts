import { describe, expect, it } from 'vitest';
import { campaignConversionDays, conversionKeyLabel, conversionPercent, conversionQuickRanges, conversionRange, NO_DATA_KEY } from '../src/conversion';

// The platform console's conversion report (odd/tasks/checkout-insights.md S3).
describe('conversionRange', () => {
	it('defaults to the last 30 days ending today, both inclusive', () => {
		expect(conversionRange(undefined, undefined, '2026-11-28')).toEqual({ ok: true, from: '2026-10-30', to: '2026-11-28' });
		expect(conversionRange('', '', '2026-03-01')).toEqual({ ok: true, from: '2026-01-31', to: '2026-03-01' });
	});

	it('takes the missing end from the other one', () => {
		expect(conversionRange('2026-11-01', undefined, '2026-11-28')).toEqual({ ok: true, from: '2026-11-01', to: '2026-11-28' });
		expect(conversionRange(undefined, '2026-06-30', '2026-11-28')).toEqual({ ok: true, from: '2026-06-01', to: '2026-06-30' });
	});

	it('accepts up to 366 days and refuses one more', () => {
		expect(conversionRange('2025-11-28', '2026-11-28', '2026-11-28')).toEqual({ ok: true, from: '2025-11-28', to: '2026-11-28' });
		expect(conversionRange('2025-11-27', '2026-11-28', '2026-11-28')).toEqual({ ok: false, code: 'range_too_long', message: 'El período puede tener hasta 366 días' });
	});

	it('refuses days that do not exist and a reversed range', () => {
		expect(conversionRange('2026-02-30', undefined, '2026-11-28')).toEqual({ ok: false, code: 'invalid_date', message: 'Ingresá fechas válidas (día, mes y año)' });
		expect(conversionRange(undefined, '28/11/2026', '2026-11-28')).toEqual({ ok: false, code: 'invalid_date', message: 'Ingresá fechas válidas (día, mes y año)' });
		expect(conversionRange('2026-11-10', '2026-11-09', '2026-11-28')).toEqual({ ok: false, code: 'invalid_date_range', message: 'La fecha "Desde" no puede ser posterior a la fecha "Hasta"' });
	});
});

// odd/tasks/checkout-insights.md S6: a campaign fills the dates with its opening and its closing, the closing
// capped at today, as local days of the organization.
describe('campaignConversionDays', () => {
	const timezone = 'America/Argentina/Buenos_Aires';

	it('is the local day of the opening to the local day of the closing', () => {
		// 00:30 UTC of 10 November is still 9 November in Buenos Aires; 02:00 UTC of 25 November is the 24th.
		expect(campaignConversionDays({ opensAt: '2026-11-10T00:30:00Z', closesAt: '2026-11-25T02:00:00Z' }, timezone, '2026-11-28')).toEqual({ from: '2026-11-09', to: '2026-11-24' });
		expect(campaignConversionDays({ opensAt: new Date('2026-11-10T03:00:00Z'), closesAt: new Date('2026-11-28T03:00:00Z') }, timezone, '2026-11-28')).toEqual({ from: '2026-11-10', to: '2026-11-28' });
	});

	it('caps the closing at today, and a campaign that has not opened yet is its opening day', () => {
		expect(campaignConversionDays({ opensAt: '2026-11-26T03:00:00Z', closesAt: '2026-12-31T03:00:00Z' }, timezone, '2026-11-28')).toEqual({ from: '2026-11-26', to: '2026-11-28' });
		expect(campaignConversionDays({ opensAt: '2026-12-05T03:00:00Z', closesAt: '2026-12-31T03:00:00Z' }, timezone, '2026-11-28')).toEqual({ from: '2026-12-05', to: '2026-12-05' });
		expect(campaignConversionDays({ opensAt: '2026-11-26T03:00:00Z', closesAt: null }, timezone, '2026-11-28')).toEqual({ from: '2026-11-26', to: '2026-11-28' });
	});

	it('is none for a campaign without its opening', () => {
		expect(campaignConversionDays({ opensAt: null, closesAt: null }, timezone, '2026-11-28')).toBeNull();
	});
});

describe('conversionQuickRanges', () => {
	it('is today, the last 7 days and the last 30 days, both ends inclusive', () => {
		expect(conversionQuickRanges('2026-11-28')).toEqual([
			{ label: 'Hoy', from: '2026-11-28', to: '2026-11-28' },
			{ label: 'Últimos 7 días', from: '2026-11-22', to: '2026-11-28' },
			{ label: 'Últimos 30 días', from: '2026-10-30', to: '2026-11-28' }
		]);
		expect(conversionQuickRanges('2026-03-02')[1]).toEqual({ label: 'Últimos 7 días', from: '2026-02-24', to: '2026-03-02' });
	});
});

describe('conversionPercent', () => {
	it('is paid over created as a percentage with one decimal, null without orders', () => {
		expect(conversionPercent(2, 7)).toBe(28.6);
		expect(conversionPercent(1, 3)).toBe(33.3);
		expect(conversionPercent(3, 3)).toBe(100);
		expect(conversionPercent(0, 5)).toBe(0);
		expect(conversionPercent(0, 0)).toBeNull();
	});
});

describe('conversionKeyLabel', () => {
	it('names each key in Spanish, and «Sin datos» for an order without that data', () => {
		expect(conversionKeyLabel('origin', 'cart')).toBe('Carrito');
		expect(conversionKeyLabel('origin', 'direct_link')).toBe('Enlace directo');
		expect(conversionKeyLabel('origin', 'raffle_picker')).toBe('Selección de chances');
		expect(conversionKeyLabel('client', 'app:instagram')).toBe('Instagram (navegador de la app)');
		expect(conversionKeyLabel('client', 'app:other')).toBe('Otra app (navegador de la app)');
		expect(conversionKeyLabel('client', 'browser:Chrome')).toBe('Chrome');
		expect(conversionKeyLabel('device', 'mobile')).toBe('Celular');
		expect(conversionKeyLabel('device', 'desktop')).toBe('Computadora');
		expect(conversionKeyLabel('province', 'AR|Córdoba')).toBe('Córdoba');
		expect(conversionKeyLabel('province', 'UY|Montevideo')).toBe('Montevideo (UY)');
		expect(conversionKeyLabel('hour', '0')).toBe('00 h');
		expect(conversionKeyLabel('hour', '21')).toBe('21 h');
		expect(conversionKeyLabel('page', 'enlaces')).toBe('/enlaces');
		expect(conversionKeyLabel('page', 'checkout')).toBe('Checkout del carrito');
		for (const dimension of ['client', 'device', 'province', 'page'] as const) expect(conversionKeyLabel(dimension, NO_DATA_KEY)).toBe('Sin datos');
	});
});
