<script lang="ts" module>
	import type { SocialNetwork } from '@sortea/domain';

	/** Every channel the site links with an icon: the social networks, WhatsApp, the map place, the raffle and the site. */
	export type Channel = SocialNetwork | 'whatsapp' | 'maps' | 'raffle' | 'site';
</script>

<script lang="ts">
	/**
	 * One line icon per channel, drawn at the text color with the same stroke, so
	 * the footer's networks and the link page share one set (odd/tasks/link-page.md).
	 */
	let { channel }: { channel: Channel } = $props();
</script>

<svg viewBox="0 0 24 24" aria-hidden="true">
	{#if channel === 'instagram'}
		<rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r="1" class="dot" />
	{:else if channel === 'tiktok'}
		<path d="M14 3v11.5a3.5 3.5 0 1 1-3.5-3.5" /><path d="M14 3c.5 2.6 2.3 4.4 5 4.8" />
	{:else if channel === 'youtube'}
		<rect x="2.5" y="5.5" width="19" height="13" rx="4" /><path d="M10 9.2v5.6l4.8-2.8z" class="fill" />
	{:else if channel === 'youtubeShorts'}
		<!-- An upright, tilted frame with the play mark, as the Shorts logo is a vertical video. -->
		<rect x="7" y="2.5" width="10" height="19" rx="5" transform="rotate(-20 12 12)" /><path d="M10.4 9.4v5.2l4.4-2.6z" class="fill" />
	{:else if channel === 'facebook'}
		<path d="M14.5 21v-7.5H17l.5-3h-3V8.6c0-.9.3-1.6 1.6-1.6h1.5V4.3A19 19 0 0 0 15.4 4c-2.3 0-3.9 1.4-3.9 4v2.5H9v3h2.5V21" />
	{:else if channel === 'whatsapp'}
		<path d="M3.5 20.5l1.2-4.1a8.6 8.6 0 1 1 3.1 3z" /><path d="M9.2 8.3c-.2 2.9 3.4 6.6 6.5 6.5l.9-1.5-2-1.2-.9.8a5 5 0 0 1-2.6-2.6l.8-.9-1.2-2z" />
	{:else if channel === 'raffle'}
		<!-- A ticket with its perforation, as each purchase adds chances. -->
		<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h15A1.5 1.5 0 0 1 21 7.5V10a2 2 0 0 0 0 4v2.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 16.5V14a2 2 0 0 0 0-4z" /><path d="M14.5 6.5v2M14.5 11v2M14.5 15.5v2" />
	{:else if channel === 'site'}
		<!-- A globe, for the organization's own website. -->
		<circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z" />
	{:else}
		<!-- Location pin, as Google Maps marks a place. -->
		<path d="M12 21.5s-6.8-5.9-6.8-11.6a6.8 6.8 0 0 1 13.6 0c0 5.7-6.8 11.6-6.8 11.6z" /><circle cx="12" cy="9.9" r="2.5" />
	{/if}
</svg>

<style>
	svg {
		width: 22px;
		height: 22px;
		flex: none;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	svg .dot,
	svg .fill {
		fill: currentColor;
		stroke: none;
	}
</style>
