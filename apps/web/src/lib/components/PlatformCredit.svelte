<script lang="ts">
	/**
	 * The platform's credit, the same on every organization's site: the end of the site footer and of
	 * /enlaces (odd/tasks/checkout-insights.md L10, L11). Small uppercase muted line, the name stands out.
	 */
	const year = new Date().getFullYear();
</script>

<p class="credit">© {year} Engineered by <a href="https://www.incoders.com.ar" target="_blank" rel="noopener">Incoders</a> — All rights reserved.</p>

<style>
	.credit {
		margin: 1rem 0 0;
		color: var(--muted);
		font-size: 0.75rem;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}

	.credit a {
		color: var(--text);
		font-weight: 700;
		text-decoration: none;
	}

	.credit a:hover,
	.credit a:focus-visible {
		text-decoration: underline;
	}
</style>
