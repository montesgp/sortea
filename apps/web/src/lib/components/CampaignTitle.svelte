<script lang="ts">
	/**
	 * The campaign's name as the page's one heading, on /sorteo and /tienda (owner feedback 2026-11-27 S3):
	 * the marquee of the game, as large as a phone allows and lit by the organization's accent. It takes the
	 * alignment of where it sits.
	 */
	let { title, id }: { title: string; id?: string } = $props();
</script>

<h1 {id} class="campaign-title">{title}</h1>

<style>
	.campaign-title {
		margin: 0;
		font: 900 clamp(2.6rem, 1.6rem + 6vw, 4.6rem) / 0.95 var(--font-display);
		text-wrap: balance;
		overflow-wrap: anywhere;
		text-shadow: 0 0 28px color-mix(in srgb, var(--accent) 45%, transparent);
	}
</style>
