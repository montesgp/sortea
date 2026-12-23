import { checkoutPageLabels, deviceTypeLabels, inAppLabels, type CheckoutPage, type DeviceType, type InAppApp } from './checkout-context';
import { isCalendarDate } from './dates';
import type { CampaignStatus } from './campaign';
import { orderOriginLabels, type OrderOrigin } from './payments';

/**
 * The conversion report of the platform console (odd/tasks/checkout-insights.md S3, ADR 0028): the orders
 * an organization created in a range of its local days, how many came back from Mercado Pago, were paid
 * or were abandoned, broken down by what the purchase context says. Only aggregates: no address, city,
 * user agent or buyer.
 */
export const CONVERSION_DEFAULT_DAYS = 30;
export const CONVERSION_MAX_DAYS = 366;

/** The breakdowns, in the order the page shows them. */
export const conversionDimensions = ['origin', 'client', 'device', 'province', 'hour', 'page'] as const;
export type ConversionDimension = (typeof conversionDimensions)[number];

/** The key of an order without that data: placed before the context existed, or the context did not tell. */
export const NO_DATA_KEY = 'none';
export const NO_DATA_LABEL = 'Sin datos';

export interface ConversionCounts {
	created: number;
	/** Came back from Mercado Pago to the result page at least once. */
	returned: number;
	/** Paid, including the ones refunded or charged back later. */
	paid: number;
	/** Expired or failed without any payment at Mercado Pago. */
	abandoned: number;
	/** `paid / created` as a percentage with one decimal; null without orders. */
	conversion: number | null;
}

export interface ConversionRow extends ConversionCounts {
	key: string;
	label: string;
}

export interface ConversionReport {
	organization: { id: string; name: string; timezone: string };
	range: { from: string; to: string };
	totals: ConversionCounts & {
		/** Expired or failed after a payment attempt that was not approved. */
		failed: number;
		/** Still waiting for their payment. */
		pending: number;
		/** Created before the purchase context was recorded, or without one. */
		withoutContext: number;
	};
	/** From the order's creation to its payment's approval, for the paid orders. */
	timeToPay: { orders: number; medianSeconds: number | null; p90Seconds: number | null };
	breakdowns: Record<ConversionDimension, ConversionRow[]>;
}

/** A campaign of the report's selector (S6); the instants as the API sends them. */
export interface ConversionCampaign {
	id: string;
	title: string;
	status: CampaignStatus;
	opensAt: string | null;
	closesAt: string | null;
}

/**
 * What `GET /platform/organizations/:id/conversion` answers (S3, S6): the report, the campaign it was
 * limited to (none: every order of the range), the organization's campaigns for the selector, newest
 * first, the one the page picks when none is chosen, and the organization's today for the quick ranges.
 */
export interface ConversionReportResponse extends ConversionReport {
	campaign: ConversionCampaign | null;
	campaigns: ConversionCampaign[];
	/** The campaign taking participations, else the latest; null without campaigns. */
	defaultCampaignId: string | null;
	today: string;
}

export type ConversionRangeResult = { ok: true; from: string; to: string } | { ok: false; code: 'invalid_date' | 'invalid_date_range' | 'range_too_long'; message: string };

const DAY = 86_400_000;
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/**
 * "Desde" and "Hasta" as whole local days, both inclusive. Without them the range is the last 30 days
 * ending `today`; with one of them the other follows from it.
 */
export function conversionRange(from: string | undefined, to: string | undefined, today: string): ConversionRangeResult {
	const days = { from: from?.trim() || undefined, to: to?.trim() || undefined };
	if ((days.from && !isCalendarDate(days.from)) || (days.to && !isCalendarDate(days.to))) {
		return { ok: false, code: 'invalid_date', message: 'Ingresá fechas válidas (día, mes y año)' };
	}
	const end = days.to ?? (days.from && days.from > today ? days.from : today);
	const start = days.from ?? shift(end, 1 - CONVERSION_DEFAULT_DAYS);
	if (start > end) return { ok: false, code: 'invalid_date_range', message: 'La fecha "Desde" no puede ser posterior a la fecha "Hasta"' };
	if ((Date.parse(end) - Date.parse(start)) / DAY + 1 > CONVERSION_MAX_DAYS) {
		return { ok: false, code: 'range_too_long', message: `El período puede tener hasta ${CONVERSION_MAX_DAYS} días` };
	}
	return { ok: true, from: start, to: end };
}

/** The YYYY-MM-DD day an instant falls on in the time zone. */
export function localDay(instant: Date | string, timezone: string): string {
	return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instant));
}

/**
 * The days a campaign fills the report with (S6): the local day of its opening to the local day of its
 * closing, the closing capped at today and never before the opening. None while it has no opening.
 */
export function campaignConversionDays(
	campaign: { opensAt: Date | string | null; closesAt: Date | string | null },
	timezone: string,
	today: string
): { from: string; to: string } | null {
	if (!campaign.opensAt) return null;
	const from = localDay(campaign.opensAt, timezone);
	const closing = campaign.closesAt ? localDay(campaign.closesAt, timezone) : today;
	const to = closing < today ? closing : today;
	return { from, to: to < from ? from : to };
}

/** The quick ranges of the conversion page (S6), each ending today. */
export function conversionQuickRanges(today: string): { label: string; from: string; to: string }[] {
	return [
		{ label: 'Hoy', from: today, to: today },
		{ label: 'Últimos 7 días', from: shift(today, -6), to: today },
		{ label: 'Últimos 30 días', from: shift(today, 1 - CONVERSION_DEFAULT_DAYS), to: today }
	];
}

export function conversionPercent(paid: number, created: number): number | null {
	return created === 0 ? null : Math.round((paid * 1000) / created) / 10;
}

/**
 * What a breakdown row is called. Keys: an origin; `app:<in-app app>` or `browser:<family>`; a device
 * type; `<country>|<region>`, the country shown when it is not Argentina; an hour from 0 to 23; a page.
 */
export function conversionKeyLabel(dimension: ConversionDimension, key: string): string {
	if (key === NO_DATA_KEY) return NO_DATA_LABEL;
	switch (dimension) {
		case 'origin':
			return orderOriginLabels[key as OrderOrigin] ?? key;
		case 'client': {
			if (key.startsWith('app:')) return `${inAppLabels[key.slice(4) as InAppApp] ?? key.slice(4)} (navegador de la app)`;
			return key.startsWith('browser:') ? key.slice(8) : key;
		}
		case 'device':
			return deviceTypeLabels[key as DeviceType] ?? key;
		case 'province': {
			const [country, region] = key.split('|') as [string, string | undefined];
			if (!region) return key;
			return country === 'AR' || !country ? region : `${region} (${country})`;
		}
		case 'hour':
			return `${key.padStart(2, '0')} h`;
		case 'page':
			return checkoutPageLabels[key as CheckoutPage] ?? key;
	}
}
