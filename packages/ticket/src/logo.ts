import { readTicketImage, type TicketImage } from './ticket';

const LOGO_MAX_BYTES = 1_000_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** The body, read until it ends or passes `max` bytes; null when it passes or is empty. */
async function readCapped(response: Response, max: number): Promise<Uint8Array | null> {
	const reader = response.body?.getReader();
	if (!reader) return null;
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > max) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	return total > 0 ? new Uint8Array(Buffer.concat(chunks)) : null;
}

/** A redirect is followed only to the same origin as the logo, or to the files origin when one is configured. */
function redirectTarget(response: Response, from: string, filesOrigin: string | null): string | null {
	const location = response.headers.get('location');
	if (!location) return null;
	try {
		const target = new URL(location, from);
		if (target.username || target.password || !['https:', 'http:'].includes(target.protocol)) return null;
		const allowed = [new URL(from).origin, ...(filesOrigin ? [new URL(filesOrigin).origin] : [])];
		return allowed.includes(target.origin) ? target.href : null;
	} catch {
		return null;
	}
}

/**
 * The organization's logo from its own site, for the ticket. Only PNG, JPEG and SVG, the formats
 * resvg draws (a WebP logo leaves the ticket with the organization's name), told by their bytes,
 * up to 1 MB and within a 3 second budget. At most one redirect is followed, and only to the same
 * origin or to `filesOrigin`; any other target is never contacted.
 */
export async function fetchTicketImage(url: string, fetchImpl: typeof fetch = fetch, filesOrigin: string | null = null): Promise<TicketImage | null> {
	try {
		const signal = AbortSignal.timeout(3_000);
		let response = await fetchImpl(url, { signal, redirect: 'manual' });
		if (REDIRECTS.has(response.status)) {
			await response.body?.cancel().catch(() => {});
			const target = redirectTarget(response, url, filesOrigin);
			if (!target) return null;
			response = await fetchImpl(target, { signal, redirect: 'manual' });
		}
		if (!response.ok || Number(response.headers.get('content-length') ?? 0) > LOGO_MAX_BYTES) {
			await response.body?.cancel().catch(() => {});
			return null;
		}
		const bytes = await readCapped(response, LOGO_MAX_BYTES);
		return bytes ? await readTicketImage(bytes) : null;
	} catch {
		return null;
	}
}
