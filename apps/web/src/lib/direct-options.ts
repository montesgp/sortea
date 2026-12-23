import { shownBadge, type OptionBadges } from '@sortea/domain';

/**
 * One option of /sorteo as `GET /checkout/direct-options` lists it (odd/tasks/sorteo-route.md S4): one unit of a
 * product, its chances and price decided by the API. Since odd/tasks/raffle-upgrade-2026-12-23.md S2 it carries what a
 * bundle holds (`contents`) and its badges, both optional so an API without them still renders.
 */
export interface DirectOption {
	variantId: string;
	name: string;
	chances: number;
	unitPriceMinor: number;
	currency: string;
	imageUrl: string | null;
	contents?: string[];
	badges?: OptionBadges;
}

export interface BadgeLabel {
	kind: 'multiplier' | 'savings' | 'best' | 'popular';
	text: string;
}

/** The badges' copy (S2): one price badge (the multiplier from x2, else the savings), then the best price and the most chosen. */
export function badgeLabels(badges: OptionBadges | undefined): BadgeLabel[] {
	if (!badges) return [];
	const labels: BadgeLabel[] = [];
	const price = shownBadge(badges);
	if (price?.kind === 'multiplier') labels.push({ kind: 'multiplier', text: `x${price.value} chances` });
	else if (price?.kind === 'savings') labels.push({ kind: 'savings', text: `Ahorrás ${price.value}%` });
	if (badges.bestPrice) labels.push({ kind: 'best', text: 'Mejor precio por chance' });
	if (badges.mostChosen) labels.push({ kind: 'popular', text: 'La más elegida' });
	return labels;
}
