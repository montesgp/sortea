<script lang="ts">
	import type { Snippet } from 'svelte';

	/**
	 * A success notice that can be closed (odd/tasks/owner-feedback-2026-11-29.md S3), the same on every page of
	 * the site and the admin. The close button only hides it; without JavaScript the notice simply stays.
	 * `role` is "status" for notices that follow an action; a notice that only describes the page passes null.
	 */
	let { children, class: extra = '', role = 'status' }: { children: Snippet; class?: string; role?: 'status' | null } = $props();
	let open = $state(true);
</script>

{#if open}
	<div class="notice ok dismissible{extra ? ` ${extra}` : ''}" role={role ?? undefined}>
		<div class="notice-message">{@render children()}</div>
		<button type="button" class="notice-close" aria-label="Cerrar aviso" onclick={() => (open = false)}><span aria-hidden="true">×</span></button>
	</div>
{/if}
