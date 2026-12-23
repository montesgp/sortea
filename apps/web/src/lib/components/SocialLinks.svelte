<script lang="ts">
	import { socialNetworks, type SocialLinks, type SocialNetwork } from '@sortea/domain';
	import ChannelIcon from './ChannelIcon.svelte';

	/**
	 * The organization's social networks (S8, feedback 2026-10-18), as set in
	 * the back office, in the domain's order (YouTube Shorts after YouTube,
	 * odd/tasks/link-page.md S3). Nothing renders for a network that is not set.
	 * The footer also passes its WhatsApp chat and Google Maps place (S3, S4,
	 * feedback 2026-10-30), so every channel shares one icon-and-label item.
	 */
	let {
		social,
		variant = 'icons',
		whatsapp = null,
		maps = null
	}: {
		social: SocialLinks;
		variant?: 'icons' | 'buttons';
		whatsapp?: string | null;
		maps?: string | null;
	} = $props();

	const networks = Object.entries(socialNetworks) as [SocialNetwork, string][];
	type Item = { key: SocialNetwork | 'whatsapp' | 'maps'; name: string; href: string };
	const present = $derived<Item[]>([
		...networks.flatMap(([key, name]) => (social[key] ? [{ key, name, href: social[key]! }] : [])),
		...(whatsapp ? [{ key: 'whatsapp' as const, name: 'WhatsApp', href: whatsapp }] : []),
		...(maps ? [{ key: 'maps' as const, name: 'Cómo llegar', href: maps }] : [])
	]);
</script>

{#if present.length}
	<ul class="social {variant}">
		{#each present as network (network.key)}
			<li>
				<a href={network.href} rel="noopener noreferrer" target="_blank" class={variant === 'buttons' ? 'button secondary' : undefined}>
					<ChannelIcon channel={network.key} />
					<span>{network.name}</span>
				</a>
			</li>
		{/each}
	</ul>
{/if}

<style>
	.social {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.social a {
		display: inline-flex;
		align-items: center;
		gap: 0.45rem;
	}

	.icons a {
		min-height: 40px;
		padding: 0.35rem 0.6rem 0.35rem 0.4rem;
		border-radius: var(--radius-sm);
		text-decoration: none;
		font-weight: 600;
		font-size: var(--step--1);
	}

	.icons a:hover {
		background: var(--surface-2);
	}
</style>
