import { defaultLinkOrder, type CmsBlockKey } from '@sortea/domain';

/**
 * Maps the site editor forms to block content and back. The API validates the
 * content; this only collects fields, so an invalid value reaches the API and
 * comes back with a message about the right field.
 */

export interface Row {
	title: string;
	body: string;
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
const optional = (form: FormData, key: string) => text(form, key) || null;

/** Rows named `<prefix>.<n>.title|body`; fully empty rows are dropped. */
function rows(form: FormData, prefix: string): Row[] {
	const indexes = new Set<number>();
	for (const key of form.keys()) {
		const match = key.match(new RegExp(`^${prefix}\\.(\\d+)\\.(?:title|body)$`));
		if (match) indexes.add(Number(match[1]));
	}
	return [...indexes]
		.sort((a, b) => a - b)
		.map((index) => ({ title: text(form, `${prefix}.${index}.title`), body: text(form, `${prefix}.${index}.body`) }))
		.filter((row) => row.title || row.body);
}

export interface GalleryRow {
	image: string;
	alt: string;
	title: string;
	body?: string | null;
	credit?: { author: string; license: string; sourceUrl: string } | null;
}

const galleryFields = ['image', 'alt', 'title', 'body', 'author', 'license', 'sourceUrl'] as const;

/** Photos named `items.<n>.<field>`; fully empty rows are dropped and a credit with no part filled in is none. */
function galleryRows(form: FormData): GalleryRow[] {
	const indexes = new Set<number>();
	for (const key of form.keys()) {
		const match = key.match(/^items\.(\d+)\.\w+$/);
		if (match) indexes.add(Number(match[1]));
	}
	return [...indexes]
		.sort((a, b) => a - b)
		.map((index) => Object.fromEntries(galleryFields.map((field) => [field, text(form, `items.${index}.${field}`)])) as Record<(typeof galleryFields)[number], string>)
		.filter((row) => galleryFields.some((field) => row[field]))
		.map(({ image, alt, title, body, author, license, sourceUrl }) => ({
			image,
			alt,
			title,
			body: body || null,
			credit: author || license || sourceUrl ? { author, license, sourceUrl } : null
		}));
}

/**
 * The link page's channels by their "Orden" number (`order.<channel>`); ties and empty or
 * invalid numbers keep the default order, the empty ones last (odd/tasks/link-page.md S8).
 */
function linkOrder(form: FormData) {
	const number = (channel: string) => {
		const value = text(form, `order.${channel}`);
		return value && Number.isFinite(Number(value)) ? Number(value) : Infinity;
	};
	return [...defaultLinkOrder].sort((a, b) => number(a) - number(b) || defaultLinkOrder.indexOf(a) - defaultLinkOrder.indexOf(b));
}

/**
 * Where the raffle link of /enlaces goes (odd/tasks/direct-raffle-checkout.md S3, S10): the shop, or the
 * direct payment of the chosen product, which the API checks, straight or through /sorteo
 * (odd/tasks/enlaces-via-sorteo.md S1). A form without the choice sends none, which the API reads as the shop.
 */
function raffleCheckout(form: FormData) {
	const mode = text(form, 'raffleCheckoutMode');
	if (mode === 'direct') return { raffleCheckout: { mode, variantId: text(form, 'raffleVariantId') } };
	if (mode === 'sorteo') return { raffleCheckout: { mode: 'direct', variantId: text(form, 'raffleVariantId'), via: 'sorteo' } };
	return mode ? { raffleCheckout: { mode: 'shop' } } : {};
}

/** The animation on the way to Mercado Pago (odd/tasks/checkout-loader.md S2); a form without it sends none, read as the simple one. */
function checkoutLoader(form: FormData) {
	const loader = text(form, 'checkoutLoader');
	return loader ? { checkoutLoader: loader } : {};
}

export function blockContentFromForm(key: CmsBlockKey, form: FormData): Record<string, unknown> {
	switch (key) {
		case 'brand':
			return { logo: optional(form, 'logo'), logoAlt: text(form, 'logoAlt'), tagline: text(form, 'tagline'), linksSubtitle: optional(form, 'linksSubtitle') };
		case 'home':
			return {
				heroStyle: text(form, 'heroStyle') || 'simple',
				processStyle: text(form, 'processStyle') || 'list',
				heroTitle: text(form, 'heroTitle'),
				heroLead: text(form, 'heroLead'),
				heroImage: optional(form, 'heroImage'),
				heroImageAlt: optional(form, 'heroImageAlt'),
				heroVideoUrl: optional(form, 'heroVideoUrl'),
				servicesTitle: optional(form, 'servicesTitle'),
				services: rows(form, 'services'),
				processTitle: optional(form, 'processTitle'),
				process: rows(form, 'process'),
				ctaTitle: optional(form, 'ctaTitle'),
				ctaBody: optional(form, 'ctaBody'),
				productIds: form.getAll('productId').map(String)
			};
		case 'seo':
			return { title: text(form, 'title'), description: text(form, 'description'), image: optional(form, 'image'), shopImage: optional(form, 'shopImage') };
		case 'announcement':
			return {
				enabled: form.get('enabled') === 'on',
				text: text(form, 'text'),
				linkUrl: optional(form, 'linkUrl'),
				linkLabel: optional(form, 'linkLabel'),
				showClosingCampaign: form.get('showClosingCampaign') === 'on',
				// One checkbox per device (owner feedback 2026-11-15b S5); none checked hides the bar everywhere.
				devices: {
					desktop: form.getAll('device').includes('desktop'),
					tablet: form.getAll('device').includes('tablet'),
					phone: form.getAll('device').includes('phone')
				}
			};
		case 'gallery':
			return {
				enabled: form.get('enabled') === 'on',
				showOnHome: form.get('showOnHome') === 'on',
				showInMenu: form.get('showInMenu') === 'on',
				title: text(form, 'title'),
				lead: optional(form, 'lead'),
				note: optional(form, 'note'),
				items: galleryRows(form)
			};
		case 'links':
			// "Ninguno" sends an empty featured channel.
			return { featured: optional(form, 'featured'), badge: optional(form, 'badge'), order: linkOrder(form), image: optional(form, 'image'), ...raffleCheckout(form), ...checkoutLoader(form) };
		case 'legal.terms':
		case 'legal.privacy':
			return { version: text(form, 'version'), sections: rows(form, 'sections') };
	}
}

export interface AdminProductRow {
	id: string;
	name: string;
	status: string;
	activeVariants: number;
}

/**
 * The home's product checkboxes: the products for sale (active, with an active
 * variant, as in the shop), the stored ones checked. When the list could not be
 * loaded (`null`), the stored choice is `kept` as hidden fields, so saving the
 * rest of the home does not clear it.
 */
export function homeProductPicker(products: AdminProductRow[] | null, stored: string[] | undefined) {
	const chosen = stored ?? [];
	if (!products) return { choices: [], kept: chosen };
	return {
		choices: products.filter((product) => product.status === 'active' && product.activeVariants > 0).map(({ id, name }) => ({ id, name, checked: chosen.includes(id) })),
		kept: []
	};
}

/** Existing photos plus two empty rows to add more, without passing the block's limit. */
export function editableGalleryRows(existing: GalleryRow[] | undefined, max: number): GalleryRow[] {
	const current = existing ?? [];
	const empty = Math.max(0, Math.min(2, max - current.length));
	return [...current, ...Array.from({ length: empty }, () => ({ image: '', alt: '', title: '', body: null, credit: null }))];
}

/** Existing rows plus two empty ones to add more, without passing the block's limit. */
export function editableRows(existing: Row[] | undefined, max: number): Row[] {
	const current = existing ?? [];
	const empty = Math.max(0, Math.min(2, max - current.length));
	return [...current, ...Array.from({ length: empty }, () => ({ title: '', body: '' }))];
}

/**
 * The editor counts FAQs from 1 while the API stores a 0-based position, so
 * the "Orden" field shows `position + 1` and saves the typed number minus one.
 */
export const faqOrder = (position: number) => position + 1;

/** The order offered for a new FAQ: right after the last one, so it is listed last. */
export function nextFaqOrder(faqs: { position: number }[]): number {
	return faqs.length ? faqOrder(Math.max(...faqs.map((faq) => faq.position))) + 1 : 1;
}

/** The 0-based position from the "Orden" field; an empty one goes first. */
export function faqPositionFromForm(form: FormData): number {
	const order = text(form, 'position');
	return order ? Number(order) - 1 : 0;
}

const fieldLabels: Record<string, string> = {
	logo: 'Logo',
	logoAlt: 'Texto alternativo del logo',
	tagline: 'Bajada',
	linksSubtitle: 'Subtítulo de la página de enlaces',
	heroTitle: 'Título principal',
	heroLead: 'Texto principal',
	heroImage: 'Imagen principal',
	heroImageAlt: 'Descripción de la imagen',
	heroVideoUrl: 'Video',
	servicesTitle: 'Título de servicios',
	services: 'Servicios',
	processTitle: 'Título del proceso',
	process: 'Proceso',
	ctaTitle: 'Título del cierre',
	ctaBody: 'Texto del cierre',
	title: 'Título',
	description: 'Descripción',
	image: 'Imagen',
	text: 'Texto',
	linkUrl: 'Enlace',
	linkLabel: 'Texto del enlace',
	version: 'Versión',
	sections: 'Secciones',
	lead: 'Bajada',
	note: 'Aclaración',
	items: 'Fotos',
	featured: 'Destacado',
	badge: 'Etiqueta del destacado',
	order: 'Orden',
	raffleCheckout: 'Destino del link del sorteo',
	checkoutLoader: 'Animación al ir al pago'
};

/** The part of a row the API rejected, by the last segment of its path. */
const partLabels: Record<string, string> = {
	title: 'título',
	body: 'texto',
	image: 'imagen',
	alt: 'descripción',
	author: 'autor',
	license: 'licencia',
	sourceUrl: 'fuente'
};

/** First content problem reported by the API, named in the editor's terms. */
export function contentIssue(details: unknown, fallback: string): string {
	const issue = (details as { issues?: { path: string; message: string }[] } | undefined)?.issues?.[0];
	if (!issue) return fallback;
	const [field = '', row, ...rest] = issue.path.split('.');
	const part = rest.at(-1);
	let label = fieldLabels[field] ?? field;
	if (row !== undefined && /^\d+$/.test(row)) label += `, fila ${Number(row) + 1}${part ? ` (${partLabels[part] ?? part})` : ''}`;
	return label ? `${label}: ${issue.message}` : issue.message;
}
