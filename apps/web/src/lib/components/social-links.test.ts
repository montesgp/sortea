import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import SocialLinks from './SocialLinks.svelte';

// odd/tasks/link-page.md S3: YouTube Shorts shows wherever the networks show, right after YouTube,
// with an icon of its own.

const text = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const icon = (html: string, name: string) =>
	[...html.matchAll(/<a [^>]*>([\s\S]*?)<\/a>/g)]
		.map((match) => match[1]!)
		.find((inner) => text(inner) === name)
		?.match(/<svg[\s\S]*<\/svg>/)?.[0];

describe('social links', () => {
	it('shows YouTube Shorts after YouTube, with its own icon, opening in a new tab', () => {
		const html = render(SocialLinks, {
			props: {
				social: {
					facebook: 'https://www.facebook.com/tallerdemo.ejemplo',
					youtubeShorts: 'https://www.youtube.com/@TallerDemoEjemplo/shorts',
					youtube: 'https://www.youtube.com/@TallerDemoEjemplo',
					instagram: 'https://www.instagram.com/tallerdemo.ejemplo/'
				}
			}
		}).body;
		expect(text(html)).toBe('Instagram YouTube YouTube Shorts Facebook');
		expect(html).toMatch(/<a href="https:\/\/www\.youtube\.com\/@TallerDemoEjemplo\/shorts" rel="noopener noreferrer" target="_blank"/);
		expect(icon(html, 'YouTube Shorts')).toBeTruthy();
		expect(icon(html, 'YouTube Shorts')).not.toBe(icon(html, 'YouTube'));
	});

	it('shows nothing for a network that is not set', () => {
		expect(text(render(SocialLinks, { props: { social: { youtube: 'https://www.youtube.com/@TallerDemoEjemplo' } } }).body)).toBe('YouTube');
	});
});
