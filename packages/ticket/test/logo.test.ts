import { readFileSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fetchTicketImage } from '../src/index';

// The logo the ticket shows comes from the organization's own site (S9): only images resvg draws, and small.
describe('ticket logo', () => {
	const respond = (body: ConstructorParameters<typeof Response>[0], init: ConstructorParameters<typeof Response>[1]) => (async () => new Response(body, init)) as unknown as typeof fetch;
	const png = new Uint8Array(readFileSync(new URL('../../../apps/web/static/tenants/taller-demo/logo.png', import.meta.url)));
	/** A PNG header (signature and IHDR) of the given size, closed by IEND; enough to be told apart. */
	const pngOf = (width: number, height: number) => {
		const bytes = new Uint8Array(45);
		bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
		new DataView(bytes.buffer).setUint32(16, width);
		new DataView(bytes.buffer).setUint32(20, height);
		bytes.set([8, 6, 0, 0, 0], 24);
		bytes.set([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82], 33);
		return bytes;
	};
	/** A JPEG: SOI, an APP0 segment, a baseline SOF0 frame of the given size and EOI. */
	const jpegOf = (width: number, height: number) =>
		new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0, 11, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0, 0xff, 0xd9]);
	const svgOf = (attributes: string) => new TextEncoder().encode(`<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" ${attributes}><rect width="10" height="10"/></svg>`);
	const url = 'https://tallerdemo.example/media/x.png';

	it('takes a PNG, JPEG or SVG logo, telling the type from its bytes and not from the declared content type', async () => {
		const jpeg = jpegOf(640, 200);
		const svg = svgOf('width="640" height="200"');
		for (const [bytes, type, declared] of [
			[png, 'image/png', 'image/png'],
			[png, 'image/png', 'application/octet-stream'],
			[jpeg, 'image/jpeg', 'image/png'],
			[svg, 'image/svg+xml', 'image/svg+xml; charset=utf-8'],
			[svg, 'image/svg+xml', 'text/plain']
		] as const) {
			const image = await fetchTicketImage(url, respond(bytes, { status: 200, headers: { 'content-type': declared } }));
			expect(image, `${type} sent as ${declared}`).toEqual({ contentType: type, bytes });
		}
	});

	it('leaves out bytes that are no PNG, JPEG or SVG, whatever their declared type', async () => {
		const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
		for (const bytes of [webp, new TextEncoder().encode('<html><body>no</body></html>'), png.slice(0, 12), new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a]), new TextEncoder().encode('<svg <<< not xml')]) {
			expect(await fetchTicketImage(url, respond(bytes, { status: 200, headers: { 'content-type': 'image/png' } }))).toBeNull();
		}
	});

	it('leaves out a logo wider or taller than 4096 px', async () => {
		for (const bytes of [pngOf(4097, 100), pngOf(100, 4097), jpegOf(5000, 100), jpegOf(100, 5000), svgOf('width="5000" height="100"'), svgOf('viewBox="0 0 100 9000"')]) {
			expect(await fetchTicketImage(url, respond(bytes, { status: 200, headers: { 'content-type': 'image/png' } }))).toBeNull();
		}
		for (const bytes of [pngOf(4096, 4096), jpegOf(4096, 4096), svgOf('viewBox="0 0 4096 1000"')]) {
			expect(await fetchTicketImage(url, respond(bytes, { status: 200, headers: { 'content-type': 'image/png' } }))).not.toBeNull();
		}
	});

	it('leaves out an oversized or a missing logo, and one whose site does not answer', async () => {
		expect(await fetchTicketImage(url, respond(new Uint8Array(1_000_001), { status: 200, headers: { 'content-type': 'image/png' } }))).toBeNull();
		expect(await fetchTicketImage(url, respond('no', { status: 404, headers: { 'content-type': 'image/png' } }))).toBeNull();
		expect(await fetchTicketImage(url, (async () => Promise.reject(new Error('ENOTFOUND'))) as unknown as typeof fetch)).toBeNull();
	});

	it('stops reading a body without a length once it passes 1 MB', async () => {
		let pulled = 0;
		const endless = new ReadableStream<Uint8Array>({
			pull(controller) {
				pulled += 1;
				controller.enqueue(pulled === 1 ? pngOf(10, 10) : new Uint8Array(64 * 1024));
			}
		});
		expect(await fetchTicketImage(url, respond(endless, { status: 200, headers: { 'content-type': 'image/png' } }))).toBeNull();
		// 1 MB is 16 chunks of 64 KB: the reader stops right after the cap instead of draining the stream.
		expect(pulled).toBeLessThan(20);
	});

	describe('redirects', () => {
		const servers: Server[] = [];
		const hits: Record<string, string[]> = { site: [], other: [], files: [] };
		const origins: Record<string, string> = {};
		const listen = async (name: string, handler: (path: string, response: ServerResponse) => void) => {
			const server = createServer((request, response) => {
				hits[name]!.push(request.url!);
				handler(request.url!, response);
			});
			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
			servers.push(server);
			origins[name] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		};
		const image = (response: ServerResponse) => response.writeHead(200, { 'content-type': 'image/png' }).end(png);
		const redirect = (response: ServerResponse, location: string) => response.writeHead(302, { location }).end();

		beforeAll(async () => {
			await listen('other', (_path, response) => image(response));
			await listen('files', (path, response) => (path === '/again' ? redirect(response, `${origins.files}/logo.png`) : image(response)));
			await listen('site', (path, response) => {
				if (path === '/media/same') return redirect(response, '/logo.png');
				if (path === '/media/twice') return redirect(response, '/media/same');
				if (path === '/media/other') return redirect(response, `${origins.other}/logo.png`);
				if (path === '/media/files') return redirect(response, `${origins.files}/logo.png`);
				if (path === '/media/files-again') return redirect(response, `${origins.files}/again`);
				return image(response);
			});
		});
		afterAll(async () => {
			await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
		});

		it('follows one redirect on the same site', async () => {
			expect(await fetchTicketImage(`${origins.site}/media/same`)).toEqual({ contentType: 'image/png', bytes: png });
		});

		it('never contacts another origin a redirect points to', async () => {
			hits.other!.length = 0;
			hits.files!.length = 0;
			expect(await fetchTicketImage(`${origins.site}/media/other`)).toBeNull();
			// Without a files origin configured, the bucket is another origin too.
			expect(await fetchTicketImage(`${origins.site}/media/files`)).toBeNull();
			// A files origin on another port is another origin.
			expect(await fetchTicketImage(`${origins.site}/media/other`, fetch, origins.files)).toBeNull();
			expect(hits.other).toEqual([]);
			expect(hits.files).toEqual([]);
		});

		it('follows one redirect to the configured files origin (MEDIA_PUBLIC_ORIGIN), and no second one', async () => {
			expect(await fetchTicketImage(`${origins.site}/media/files`, fetch, origins.files)).toEqual({ contentType: 'image/png', bytes: png });
			hits.files!.length = 0;
			expect(await fetchTicketImage(`${origins.site}/media/files-again`, fetch, origins.files)).toBeNull();
			expect(hits.files).toEqual(['/again']);
			hits.site!.length = 0;
			expect(await fetchTicketImage(`${origins.site}/media/twice`)).toBeNull();
			expect(hits.site).toEqual(['/media/twice', '/media/same']);
		});
	});
});
