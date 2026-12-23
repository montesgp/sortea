/**
 * The photo a shared campaign link shows (owner feedback 2026-11-15c S1): the image set for
 * sharing in the campaign's SEO, then the main prize photo, then the first photo of its gallery,
 * then the hero image; an empty value counts as none. Previews need an absolute URL; library images and pack files are site paths.
 */
export interface ShareableCampaign {
	seo: { image?: string };
	prizes: readonly { imageUrl: string | null; gallery?: readonly { kind: string; url: string }[] }[];
	media: readonly { kind: string; role: string; url: string }[];
}

export function campaignShareImage(campaign: ShareableCampaign, origin: string): string | null {
	const main = campaign.prizes[0];
	const image =
		campaign.seo.image ||
		main?.imageUrl ||
		main?.gallery?.find((item) => item.kind === 'image' && item.url)?.url ||
		campaign.media.find((item) => item.role === 'hero' && item.kind === 'image' && item.url)?.url ||
		null;
	return image ? new URL(image, origin).href : null;
}

/**
 * The photo a shared shop or /sorteo link shows (owner feedback 2026-11-15d S4, 2026-12-04): the site's
 * shop photo, then the campaign's (`campaignShareImage`), then the site's own; both pages share one.
 */
export function shopShareImage(seo: { image?: string | null; shopImage?: string | null } | null | undefined, campaignImage: string | null, origin: string): string | null {
	if (seo?.shopImage) return new URL(seo.shopImage, origin).href;
	return campaignImage ?? (seo?.image ? new URL(seo.image, origin).href : null);
}
