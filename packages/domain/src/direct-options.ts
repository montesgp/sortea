/**
 * The badges and contents of the /sorteo options (odd/tasks/raffle-upgrade-2026-12-23.md S2, L3). Every badge is
 * computed from the options themselves, so it is always true: the savings and the multiplier against the price of
 * the 1-chance option (the cheapest one when there are several; none without one), the best price on the single
 * lowest price per chance, and the most chosen on the single option with the most paid orders of the campaign.
 */

export interface BadgeInput {
	unitPriceMinor: number;
	chances: number;
	/** Paid orders of the campaign that bought this option. */
	paidOrders: number;
}

export interface OptionBadges {
	/** Whole percent cheaper per chance than the 1-chance option; null under 1. */
	savingsPercent: number | null;
	/** How many times the chances of the 1-chance option the same money buys, rounded down; null under 2. */
	multiplier: number | null;
	/** The single lowest price per chance (never with one option, nor on a tie). */
	bestPrice: boolean;
	/** The single option with strictly the most paid orders, once it has any. */
	mostChosen: boolean;
}

/**
 * The badges of each option, in the order given. Prices per chance are compared as fractions (price x chances of the
 * other), so an exact x3 is never rounded down to x2.
 */
export function optionBadges(options: readonly BadgeInput[]): OptionBadges[] {
	const valid = options.filter((option) => option.chances > 0);
	// a costs more per chance than b when a.price / a.chances > b.price / b.chances.
	const dearer = (a: BadgeInput, b: BadgeInput) => a.unitPriceMinor * b.chances - b.unitPriceMinor * a.chances;
	const base = valid
		.filter((option) => option.chances === 1)
		.reduce<BadgeInput | null>((lowest, option) => (!lowest || option.unitPriceMinor < lowest.unitPriceMinor ? option : lowest), null);
	const cheapest = valid.reduce<BadgeInput | null>((lowest, option) => (!lowest || dearer(option, lowest) < 0 ? option : lowest), null);
	const bestPrice = cheapest && valid.length > 1 && valid.filter((option) => dearer(option, cheapest) === 0).length === 1 ? cheapest : null;
	const most = Math.max(0, ...options.map((option) => option.paidOrders));
	const mostChosen = most > 0 && options.filter((option) => option.paidOrders === most).length === 1 ? options.find((option) => option.paidOrders === most)! : null;
	return options.map((option) => {
		if (!base || option.chances <= 0) return { savingsPercent: null, multiplier: null, bestPrice: option === bestPrice, mostChosen: option === mostChosen };
		// (1 - (price / chances) / (basePrice / baseChances)) x 100 and (basePrice / baseChances) / (price / chances), as integers.
		const own = option.unitPriceMinor * base.chances;
		const reference = base.unitPriceMinor * option.chances;
		const savings = Math.floor((100 * (reference - own)) / reference);
		const multiplier = own > 0 ? Math.floor(reference / own) : 0;
		return {
			savingsPercent: savings >= 1 ? savings : null,
			multiplier: multiplier >= 2 ? multiplier : null,
			bestPrice: option === bestPrice,
			mostChosen: option === mostChosen
		};
	});
}

/** The one price badge an option shows: the multiplier once it is x2 or more, else the savings. */
export function shownBadge(badges: OptionBadges): { kind: 'multiplier' | 'savings'; value: number } | null {
	if (badges.multiplier !== null) return { kind: 'multiplier', value: badges.multiplier };
	if (badges.savingsPercent !== null) return { kind: 'savings', value: badges.savingsPercent };
	return null;
}

const BUNDLE_ITEMS_MAX = 8;
const BUNDLE_LABEL_MAX = 60;

/**
 * What a bundle holds, for the option's miniature: the line of the product description that starts with "Incluye:",
 * items separated by commas and a final " y ", e.g. "Incluye: Manual técnico, Checklist de viaje y Calcomanía
 * digital." Empty without that line, or when an item is empty, longer than 60 characters, or there are more than 8.
 * The description is the product's own text, edited in the admin like any other.
 */
export function bundleContents(description: string): string[] {
	const line = description
		.split('\n')
		.map((entry) => entry.trim())
		.find((entry) => /^incluye:/i.test(entry));
	if (!line) return [];
	const list = line.slice('incluye:'.length).trim().replace(/\.$/, '');
	const items = list
		.split(/,\s*|\s+y\s+/)
		.map((item) => item.trim().replace(/\.$/, '').trim());
	if (items.length > BUNDLE_ITEMS_MAX || items.some((item) => item.length === 0 || item.length > BUNDLE_LABEL_MAX)) return [];
	return items;
}
