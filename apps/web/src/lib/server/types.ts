import type { LinksContent, PublicVideo, SocialLinks } from '@sortea/domain';

/** Shapes returned by the API, limited to what the web uses. */
export interface SiteData {
	organization: { name: string; slug: string; locale: string; timezone: string; currency: string };
	theme: { css: string; defaultMode: 'dark' | 'light' };
	content: {
		brand?: { logo: string | null; logoAlt: string; tagline: string; linksSubtitle?: string | null };
		home?: HomeContent;
		seo?: { title: string; description: string; image: string | null; shopImage?: string | null };
		announcement?: { enabled: boolean; text: string; linkUrl: string | null; linkLabel?: string | null; showClosingCampaign?: boolean; devices?: { desktop: boolean; tablet: boolean; phone: boolean } };
		gallery?: GalleryContent;
		/**
		 * The link page's featured link, badge, order and preview image (odd/tasks/link-page.md S7-S9); blocks saved before S9 have no image.
		 * An API older than the raffle link setting sends none: `raffleCheckoutOf` reads it as the shop (odd/tasks/direct-raffle-checkout.md S10).
		 */
		links?: Omit<LinksContent, 'image' | 'raffleCheckout' | 'checkoutLoader'> & { image?: string | null; raffleCheckout?: LinksContent['raffleCheckout']; checkoutLoader?: LinksContent['checkoutLoader'] };
		'legal.terms'?: LegalContent;
		'legal.privacy'?: LegalContent;
	};
	contact: { email?: string; phone?: string; whatsapp?: string; address?: string; city?: string; mapsUrl?: string };
	social: SocialLinks;
	delivery: { pickupEnabled: boolean; shippingEnabled: boolean; shippingFeeMinor: number; pickupNote?: string };
	legal: { termsVersion: string; privacyVersion: string };
	faqs: { id: string; question: string; answer: string }[];
	/** The compliance demo mode can waive approvals: it is on and the active account is a test account (ADR 0013). */
	complianceDemo: boolean;
	/** What the demo runs on: the local simulator or Mercado Pago test payments; null outside the demo. */
	demoPayments?: 'simulated' | 'mercadopago_test' | null;
	/** The campaign accepting participations that closes first, when the announcement bar shows it (S3). */
	closingCampaign?: ClosingCampaign | null;
	/** Whether a campaign takes participations now (odd/tasks/enlaces-via-sorteo.md S4); an older API sends none. */
	raffleOpen?: boolean;
	serverTime: string;
}

/** What the announcement bar needs of the campaign closing first (owner feedback 2026-11-15 S3). */
export interface ClosingCampaign {
	slug: string;
	title: string;
	closesAt: string;
}

export interface HomeContent {
	/** Signature treatments are opt-in per organization; `simple` is the default. */
	heroStyle?: 'garage' | 'simple';
	processStyle?: 'pistons' | 'list';
	heroTitle: string;
	heroLead: string;
	heroImage: string | null;
	heroImageAlt?: string | null;
	heroVideoUrl?: string | null;
	servicesTitle?: string | null;
	services: { title: string; body: string }[];
	processTitle?: string | null;
	process: { title: string; body: string }[];
	ctaTitle?: string | null;
	ctaBody?: string | null;
}

/** Photos by others carry their credit; the site shows it next to each photo. */
export interface GalleryCredit {
	author: string;
	license: string;
	sourceUrl: string;
}

export interface GalleryContent {
	enabled: boolean;
	/** The page can be live while the home teaser and the menu link stay off. */
	showOnHome?: boolean;
	showInMenu?: boolean;
	title: string;
	lead?: string | null;
	/** Shown near the top, e.g. to say the photos are examples. */
	note?: string | null;
	items: { image: string; alt: string; title: string; body?: string | null; credit?: GalleryCredit | null }[];
}

/** Written by the organization in the CMS; versioned because buyers accept a specific version. */
export interface LegalContent {
	version: string;
	sections: { title: string; body: string }[];
}

export interface CampaignSummary {
	slug: string;
	title: string;
	subtitle: string | null;
	summary: string;
	status: string;
	isDemo: boolean;
	opensAt: string;
	closesAt: string;
	drawAt: string | null;
	/** Resolved by the API: bucket URL of an upload or YouTube embed (S9). */
	video: PublicVideo | null;
	mainPrize: string | null;
	prizeCount: number;
	prizes: { position: number; kind: string; title: string; quantity: number; imageUrl: string | null; video: PublicVideo | null }[];
}

/** One photo or video of a prize gallery, as the browser loads it (owner-feedback-2026-11-14 S7). */
export interface GalleryMedia {
	kind: 'image' | 'video';
	url: string;
	alt: string;
}

export interface CampaignDetail {
	slug: string;
	/** Products its page shows; empty shows every active product. */
	productIds: string[];
	title: string;
	subtitle: string | null;
	summary: string;
	status: string;
	isDemo: boolean;
	timezone: string;
	opensAt: string;
	closesAt: string;
	drawAt: string | null;
	streamUrl: string | null;
	replayUrl: string | null;
	video: PublicVideo | null;
	modality: string | null;
	authority: string | null;
	seo: { title?: string; description?: string; image?: string };
	acceptingParticipations: boolean;
	/** The round being played; above 1 after a vacancy reopened the campaign (ADR 0014 §5). */
	round: number;
	/** Quiniela units earlier rounds left vacant, decided in this round. */
	carriedOver: { prize: string; slot: number }[];
	compliance: { allowed: boolean; demo: boolean; approvals: { kind: 'legal' | 'psp'; status: string; basis: 'document' | 'paper' | null; authority: string | null; reference: string | null; decidedAt: string | null }[] };
	rules: { version: number; status: string; body: string; eligibility: { minAge: number; residency: string; excluded: string[] }; contentHash: string | null; lockedAt: string | null } | null;
	qualifyingVariants: string[];
	/** From the locked rules only; empty until the campaign opens. */
	chancesPerUnit: Record<string, number>;
	maxChancesPerIdentity: number | null;
	/** Coupon pool (ADR 0014 §1): digits, what remains, and whether nothing does. */
	entryDigits: number;
	couponsRemaining: number;
	soldOut: boolean;
	prizes: { position: number; kind: string; title: string; description: string | null; declaredValueMinor: number; currency: string; quantity: number; conditions: string | null; imageUrl: string | null; video: PublicVideo | null; gallery: GalleryMedia[] }[];
	media: { kind: string; role: string; url: string; alt: string }[];
	faqs: { question: string; answer: string }[];
	/** Null until a round's results are published; identity only with the winner's consent (S5). */
	winners: PublicWinnersPrize[] | null;
	serverTime: string;
}

export interface PublicWinnersPrize {
	position: number;
	title: string;
	quantity: number;
	delivered: number;
	/** The person holding each awarded unit: the winner, or the alternate who took it. */
	units: {
		slot: number;
		round: number;
		role: 'winner' | 'alternate';
		/** `app_draw` is labelled "Sorteo en la app" (ADR 0024 §6). */
		source?: 'app_draw' | 'quiniela' | 'manual';
		entryNumber: number;
		delivered: boolean;
		/** Always sent: name and chances, never city (direct-raffle-checkout S25), document, address, email or phone (owner-feedback-2026-11-14 S3). */
		identity: { name: string; chances: number };
	}[];
}

export interface Transparency {
	slug: string;
	title: string;
	status: string;
	isDemo: boolean;
	closesAt: string;
	drawAt: string | null;
	streamUrl: string | null;
	replayUrl: string | null;
	entryDigits: number;
	/** The round being played (ADR 0014 §5). */
	round: number;
	totals: { eligibleEntries: number; participants: number; voidedEntries: number };
	ruleVersions: { version: number; status: string; lockedAt: string | null; contentHash: string | null; announcement: string | null }[];
	/** The latest published manifest. */
	manifest: PublishedManifest | null;
	/** Every published manifest, one per round. */
	manifests: PublishedManifest[];
	timeline: { round: number; kind: string; title: string; detail: string | null; evidenceUrl: string | null; occurredAt: string }[];
	/** Official Quiniela draws, one per round, public once recorded (ADR 0014 §3). */
	quinielaDraws: { round: number; source: string; drawnAt: string; extracts: number[]; evidenceUrl: string; manifestSha256: string; recordedAt: string }[];
	/**
	 * In-app draws of each round's vacancies (ADR 0024 §6): the candidate count and hash at
	 * once, the picks (null) until that round's results are published. The candidate list is
	 * a plain-text download (`candidateListHref`, T13), not part of this payload.
	 */
	appDraws?: {
		round: number;
		drawnAt: string;
		candidateCount: number;
		candidateSha256: string;
		picks: { prize: string; slot: number; role: 'winner' | 'alternate'; rank: number; entryNumber: string }[] | null;
	}[];
	/**
	 * Per-unit in-app tiradas (ADR 0024 §6, amended 2026-11-13): the count at once; the hash and
	 * the coupon drawn (null) until that round's results are published, since each list is the
	 * previous one minus its pick. Each tirada's candidate list is its own download (`tiradaListHref`).
	 */
	appUnitDraws?: {
		round: number;
		sequence: number;
		prize: string;
		slot: number;
		attempt: number;
		drawnAt: string;
		candidateCount: number;
		candidateSha256: string | null;
		entryNumber: string | null;
	}[];
	/**
	 * Drand-backed tiradas of `app` prizes (ADR 0026 §6; draw-room T9): what each committed to at
	 * once; the list hash, the round's beacon and the picks (null) until that round's results are
	 * published. Each candidate list is its own download (`prizeDrawListHref`).
	 */
	appPrizeDraws?: {
		round: number;
		sequence: number;
		prize: string;
		units: number[];
		attempt: number;
		committedAt: string;
		drandRound: number;
		drandRoundAt: string;
		candidateCount: number;
		candidateSha256: string | null;
		beacon: { signature: string; randomness: string; url: string } | null;
		picks: { slot: number; entryNumber: string }[] | null;
	}[];
	/** Only of the rounds whose results are published. */
	awards: {
		round: number;
		prize: string;
		slot: number;
		role: string;
		status: string;
		/** `app_draw` is labelled "Sorteo en la app" (ADR 0024 §6). */
		source?: 'app_draw' | 'quiniela' | 'manual';
		entryNumber: number | null;
		/** The extract (1-20) that matched a quiniela coupon; null for manual prizes. */
		extractPosition: number | null;
		fulfillment: { status: string; deliveredAt: string | null; evidenceUrl: string | null } | null;
	}[];
	/** Quiniela units each round's draw left without a match, once that round's results are published; not those declared void. */
	vacantSlots: { round: number; prize: string; slot: number }[];
	/** Units declared void ("Desierto") with their reason, once that round's results are published (T13). */
	voidSlots?: { round: number; prize: string; slot: number; reason: string; declaredAt: string }[];
}

export interface PublishedManifest {
	round: number;
	sha256: string;
	eligibleCount: number;
	voidCount: number;
	closedAt: string;
	publishedAt: string;
}

export interface Product {
	id: string;
	slug: string;
	name: string;
	description: string;
	kind: 'digital' | 'physical';
	imageUrl: string | null;
	variants: { id: string; name: string; priceMinor: number; currency: string; inStock: boolean; maxPerOrder: number }[];
	upsells: { variantId: string; pitch: string | null; title: string }[];
}

export interface Quote {
	ok: boolean;
	/** Why the API refuses the cart; `max` comes with `over_max_per_order`. */
	errors?: { code: string; variantId?: string; max?: number }[];
	currency?: string;
	lines?: { variantId: string; name: string; kind: 'digital' | 'physical'; quantity: number; unitPriceMinor: number; lineTotalMinor: number }[];
	subtotalMinor?: number;
	deliveryFeeMinor?: number;
	totalMinor?: number;
	requiresDelivery?: boolean;
	delivery?: SiteData['delivery'];
	/** Counted by the API with the locked rules; null when no campaign accepts participations. */
	chances?: {
		campaign: { slug: string; title: string };
		lines: { variantId: string; chances: number }[];
		total: number;
		maxPerIdentity: number | null;
		/** Coupons left in the campaign's pool; checkout refuses a cart whose total exceeds it. */
		remaining: number;
		/** Why checkout would refuse the cart (more chances than coupons left), or null while it fits (S3). */
		shortfall?: string | null;
	} | null;
}

export interface ApiErrorBody {
	error: { code: string; message: string; details?: unknown };
}
