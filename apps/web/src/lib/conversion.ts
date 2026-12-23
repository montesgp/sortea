/**
 * Formatting of the platform console's conversion page (odd/tasks/checkout-insights.md S3).
 */

/** A time to pay as people say it: "45 s", "9 min 12 s", "1 h 5 min"; a dash without paid orders. */
export function durationLabel(seconds: number | null): string {
	if (seconds === null) return '—';
	if (seconds < 60) return `${seconds} s`;
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
	const rest = seconds % 60;
	return rest > 0 ? `${minutes} min ${rest} s` : `${minutes} min`;
}

/** The width of a row's conversion bar, from 0 to 100 %. */
export function conversionBarWidth(conversion: number | null): string {
	return `${Math.min(100, Math.max(0, conversion ?? 0))}%`;
}

const percent = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });

/** A conversion as "66,7 %"; a dash for a row without orders. */
export function percentLabel(conversion: number | null): string {
	return conversion === null ? '—' : `${percent.format(conversion)} %`;
}

/** The campaign selector's value for every order of the range, by dates only (S6). */
export const ALL_CAMPAIGNS = 'todas';

/**
 * The address of an organization's conversion page for a campaign (or «todas») and, optionally, a range
 * of typed days (dd/mm/aaaa), so a view can be shared (S6). An empty day is left out.
 */
export function conversionHref(organizationId: string, campaign: string, range: { from?: string; to?: string } = {}): string {
	const params = new URLSearchParams();
	if (campaign) params.set('campaign', campaign);
	if (range.from) params.set('from', range.from);
	if (range.to) params.set('to', range.to);
	const query = params.toString();
	return `/admin/plataforma/${organizationId}/conversion${query ? `?${query}` : ''}`;
}
