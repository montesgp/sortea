<script lang="ts">
	import { MAX_CHANCES_PER_UNIT } from '@sortea/domain';
	import DateField from '#lib/components/DateField.svelte';
	import FileInput from '#lib/components/FileInput.svelte';
	import TextArea from '#lib/components/TextArea.svelte';
	import { minorToInput } from '#lib/catalog.js';
	import { campaignDate, campaignStatusChip, dateTime, money, prizeKindLabel } from '#lib/format.js';
	import { productChanceRows } from '#lib/product-chances.js';
	import { vacantPrizesLabel } from '#lib/quiniela.js';
	import { dateTimeFieldValue } from '#lib/date-input.js';
	import { videoFields } from '#lib/video-form.js';
	import SuccessNotice from '#lib/components/SuccessNotice.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const campaign = $derived(data.campaign);
	const currency = $derived(data.session.organization.currency);
	const can = (permission: string) => data.session.permissions.includes(permission);
	const status = $derived(campaignStatusChip(campaign));
	// A draft may wait for its dates; it is published or opened only once it has both (S5, owner feedback 2026-11-10).
	const dated = $derived(Boolean(campaign.opensAt && campaign.closesAt));
	const editableSchedule = $derived(['draft', 'review', 'published'].includes(campaign.status));
	const latestRules = $derived(campaign.rules[0]);
	// Chances belong to the rules: editable with them until the campaign opens, frozen after (FR-CAMP-06, AC-08).
	const chancesEditable = $derived(can('campaigns.manage') && editableSchedule && Boolean(latestRules));
	// One row per product; its value applies to every variant (S1, owner feedback 2026-10-22).
	const chanceRows = $derived(productChanceRows(campaign.chanceVariants, latestRules?.entryRule.entriesPerUnit ?? {}));
	const variantValues = (row: (typeof chanceRows)[number]) => row.variants.map((variant) => `${variant.name}: ${variant.perUnit}`).join(', ');

	const transitionLabel: Record<string, string> = {
		draft: 'Volver a borrador',
		review: 'Enviar a revisión',
		published: 'Publicar',
		open: 'Abrir participaciones',
		awarding: 'Pasar a adjudicación',
		fulfilled: 'Marcar premios entregados',
		archived: 'Archivar'
	};
	const approvalLabel = { legal: 'Autorización legal', psp: 'Aprobación del medio de pago' } as const;
	const missingLabel: Record<string, string> = { legal: 'autorización legal', psp: 'aprobación del medio de pago' };
	// ADR 0015: the owner's attestation that the paper documentation of every required approval exists.
	// Checked only while it holds: some approval is on paper and none is missing or rejected.
	const paperAttested = $derived(
		campaign.approvals.some((approval) => approval.basis === 'paper') && campaign.gate.missing.length === 0 && campaign.gate.rejected.length === 0
	);
	// ADR 0014 §2: each prize is decided by the Quiniela extracts or recorded by hand; ADR 0026 (draw-room T9): or drawn whole in the app.
	const mechanismLabel: Record<string, string> = {
		manual: 'Carga manual del resultado',
		quiniela: 'Sorteo de la Quiniela (20 extractos)',
		app: 'Sorteo en la app (número público de drand)'
	};
	// ADR 0014 §4 (draw-room T2): which prize the first Quiniela match goes to; frozen with the prizes.
	const awardOrderLabel: Record<string, string> = { first_to_last: 'Del primer premio al último', last_to_first: 'Del último premio al primero' };

	const feedback = (action: string) => (form?.action === action ? form : null);
</script>

<svelte:head>
	<title>{campaign.title} | Panel</title>
</svelte:head>

{#snippet message(action: string)}
	{@const result = feedback(action)}
	{#if result}<p class="notice {result.ok ? 'ok' : 'error'}" role={result.ok ? 'status' : 'alert'}>{result.message}</p>{/if}
{/snippet}

{#snippet videoField(key: string, current: string | null)}
	{@const fields = videoFields(current)}
	<div class="row">
		<div class="field">
			<label for="vmedia-{key}">Video de la biblioteca</label>
			<select id="vmedia-{key}" name="videoMedia">
				<option value="">Sin video</option>
				{#if fields.media && !data.prizeEditor.videos.some((video) => video.ref === fields.media)}<option value={fields.media} selected>Actual</option>{/if}
				{#each data.prizeEditor.videos as video (video.ref)}
					<option value={video.ref} selected={video.ref === fields.media}>{video.filename}</option>
				{/each}
			</select>
			<span class="hint">MP4 o WebM de hasta 50 MB. Subilos en <a href="/admin/sitio?tab=imagenes">Sitio, Imágenes y videos</a>.</span>
		</div>
		<div class="field">
			<label for="vurl-{key}">Enlace de YouTube</label>
			<input id="vurl-{key}" name="videoUrl" type="url" placeholder="https://www.youtube.com/watch?v=…" defaultValue={fields.url} />
			<span class="hint">O un enlace, no los dos.</span>
		</div>
	</div>
{/snippet}

<!-- The prize image (S2, 2026-10-22): a library image, a path or https URL, or (on existing prizes) a new upload to the library. -->
{#snippet imageField(key: string, prize: (typeof data.prizeEditor.prizes)[number] | null, upload: boolean)}
	{@const current = prize?.imageUrl ?? null}
	{@const media = current?.startsWith('media:') ? current : ''}
	{@const currentName = media ? data.prizeEditor.images.find((image) => image.ref === media)?.filename : undefined}
	<fieldset class="images">
		<legend>Imagen del premio</legend>
		{#if prize?.imagePreviewUrl}
			<p class="current small">
				<img src={prize.imagePreviewUrl} alt="Imagen actual de {prize.title}" />
				<span>Imagen actual{#if currentName}: <span class="filename">{currentName}</span>{/if}</span>
			</p>
		{/if}
		<div class="picker" role="radiogroup" aria-label="Imagen de la biblioteca">
			<label class="pick none"><input type="radio" name="imageMedia" value="" checked={!media} /><span>Sin imagen de la biblioteca</span></label>
			{#if media && !data.prizeEditor.images.some((image) => image.ref === media)}
				<label class="pick"><input type="radio" name="imageMedia" value={media} checked /><span>Actual</span></label>
			{/if}
			{#each data.prizeEditor.images as image (image.ref)}
				<label class="pick">
					<input type="radio" name="imageMedia" value={image.ref} checked={image.ref === media} />
					<img src={image.url} alt="" loading="lazy" /><span>{image.filename}</span>
				</label>
			{/each}
		</div>
		<div class="row">
			<div class="field">
				<label for="pimg-{key}">O una dirección</label>
				<input id="pimg-{key}" name="imageUrl" placeholder="/tenants/… o https://…" defaultValue={media ? '' : (current ?? '')} />
				<span class="hint">Una imagen de la biblioteca o una dirección, no las dos.</span>
			</div>
			{#if upload}
				<div class="field">
					<label for="pfile-{key}">O subí una nueva</label>
					<FileInput id="pfile-{key}" name="imageFile" accept="image/jpeg,image/png,image/webp" />
					<span class="hint">JPEG, PNG o WebP de hasta 2 MB, mejor en 4:3. Queda en <a href="/admin/sitio?tab=imagenes">Sitio, Imágenes y videos</a>.</span>
				</div>
			{/if}
		</div>
	</fieldset>
{/snippet}

<!-- The prize gallery (owner-feedback-2026-11-14 S7): photos and videos in order, like a product page; the first prize's leads the campaign page. -->
{#snippet galleryField(prize: (typeof data.prizeEditor.prizes)[number])}
	{@const items = prize.galleryPreview ?? prize.gallery ?? []}
	{#if items.length}
		<ol class="gallery-items">
			{#each items as item, index (index)}
				<li>
					{#if item.kind === 'video'}
						<span class="gallery-thumb video" aria-hidden="true">▶</span>
					{:else}
						<img class="gallery-thumb" src={item.url} alt="" loading="lazy" />
					{/if}
					<span class="small">{index + 1}. {item.kind === 'video' ? 'Video' : 'Foto'}: {item.alt}</span>
					<form method="POST" action="?/prizeGallery" class="gallery-actions">
						<input type="hidden" name="prizeId" value={prize.id} />
						<input type="hidden" name="index" value={index} />
						<button class="button quiet small" name="op" value="up" disabled={index === 0} aria-label="Subir: {item.alt}">Subir</button>
						<button class="button quiet small" name="op" value="down" disabled={index === items.length - 1} aria-label="Bajar: {item.alt}">Bajar</button>
						<button class="button quiet small" name="op" value="remove" aria-label="Quitar: {item.alt}">Quitar</button>
					</form>
				</li>
			{/each}
		</ol>
	{:else}
		<p class="muted small">Sin fotos ni videos. La galería del premio principal encabeza la página de la campaña.</p>
	{/if}
	<form method="POST" action="?/prizeGallery" enctype="multipart/form-data" class="stack prize-form">
		<input type="hidden" name="prizeId" value={prize.id} />
		<input type="hidden" name="op" value="add" />
		<div class="field">
			<label for="galt-{prize.id}">Descripción</label>
			<input id="galt-{prize.id}" name="alt" required minlength="3" maxlength="200" placeholder="La moto en el taller" />
			<span class="hint">La leen quienes no ven la imagen. Para un video, por ejemplo “Video de {prize.title}”.</span>
		</div>
		<div class="row">
			<div class="field">
				<label for="gmedia-{prize.id}">De la biblioteca</label>
				<select id="gmedia-{prize.id}" name="galleryMedia">
					<option value="">Ninguna</option>
					{#if data.prizeEditor.images.length}
						<optgroup label="Fotos">
							{#each data.prizeEditor.images as image (image.ref)}<option value={image.ref}>{image.filename}</option>{/each}
						</optgroup>
					{/if}
					{#if data.prizeEditor.videos.length}
						<optgroup label="Videos">
							{#each data.prizeEditor.videos as video (video.ref)}<option value={video.ref}>{video.filename}</option>{/each}
						</optgroup>
					{/if}
				</select>
				<span class="hint">Los videos se suben en <a href="/admin/sitio?tab=imagenes">Sitio, Imágenes y videos</a>.</span>
			</div>
			<div class="field">
				<label for="gurl-{prize.id}">O una dirección</label>
				<input id="gurl-{prize.id}" name="galleryUrl" placeholder="/tenants/… o https://…" />
				<span class="hint">Si termina en .mp4 o .webm se muestra como video.</span>
			</div>
		</div>
		<div class="field">
			<label for="gfile-{prize.id}">O subí una foto nueva</label>
			<FileInput id="gfile-{prize.id}" name="galleryFile" accept="image/jpeg,image/png,image/webp" />
			<span class="hint">JPEG, PNG o WebP de hasta 2 MB. Queda en <a href="/admin/sitio?tab=imagenes">Sitio, Imágenes y videos</a>.</span>
		</div>
		<button class="button small">Agregar a la galería</button>
	</form>
{/snippet}

{#snippet prizeFields(prize: (typeof data.prizeEditor.prizes)[number] | null)}
	{@const key = prize?.id ?? 'new'}
	<div class="row">
		<div class="field">
			<label for="pkind-{key}">Tipo</label>
			<select id="pkind-{key}" name="kind">
				{#each Object.entries(prizeKindLabel) as [value, label] (value)}
					<option {value} selected={(prize?.kind ?? 'product') === value}>{label}</option>
				{/each}
			</select>
		</div>
		<div class="field"><label for="ptitle-{key}">Título</label><input id="ptitle-{key}" name="title" required minlength="3" defaultValue={prize?.title ?? ''} /></div>
	</div>
	<div class="row three">
		<div class="field"><label for="pvalue-{key}">Valor declarado por unidad</label><input id="pvalue-{key}" name="declaredValue" inputmode="decimal" required defaultValue={prize ? minorToInput(prize.declaredValueMinor) : ''} /></div>
		<div class="field"><label for="pqty-{key}">Unidades</label><input id="pqty-{key}" name="quantity" type="number" min="1" max="1000" defaultValue={String(prize?.quantity ?? 1)} /></div>
		<div class="field"><label for="palt-{key}">Suplentes por unidad</label><input id="palt-{key}" name="alternatesCount" type="number" min="0" max="10" defaultValue={String(prize?.alternatesCount ?? 1)} /></div>
	</div>
	<div class="field">
		<label for="pmech-{key}">Cómo se define</label>
		<select id="pmech-{key}" name="mechanism">
			{#each Object.entries(mechanismLabel) as [value, label] (value)}
				<option {value} selected={(prize?.mechanism ?? 'manual') === value}>{label}</option>
			{/each}
		</select>
		<span class="hint"
			>Con la Quiniela, los ganadores y suplentes salen de los 20 extractos del sorteo oficial, en orden. En la app, la sala de sorteo sortea todas las unidades del premio con una sola
			tirada, con el número público de drand, entre los cupones sin premio y sin suplentes. Tiene que coincidir con lo que dicen las bases.</span
		>
	</div>
	<div class="field"><label for="pdesc-{key}">Descripción</label><TextArea id="pdesc-{key}" name="description" rows={2} value={prize?.description ?? ''} /></div>
	<div class="field"><label for="pcond-{key}">Condiciones de entrega</label><TextArea id="pcond-{key}" name="conditions" rows={2} value={prize?.conditions ?? ''} /></div>
	<div class="row">
		<div class="field"><label for="ppos-{key}">Orden</label><input id="ppos-{key}" name="position" type="number" min="1" defaultValue={prize ? String(prize.position) : ''} /></div>
	</div>
	<!-- Existing prizes change their image and video in their own forms, which stay open after the campaign opens. -->
	{#if !prize}
		{@render imageField('prize-new', null, false)}
		{@render videoField('prize-new', null)}
	{/if}
{/snippet}

<a class="small" href="/admin/campanas">Volver a campañas</a>
<header class="head">
	<div>
		<h1>{campaign.title}</h1>
		<p class="muted small">Página pública: <a href="/sorteos/{campaign.slug}" target="_blank">/sorteos/{campaign.slug}</a></p>
		{#if can('campaigns.operate')}
			<!-- S7: the coupon lookup for the draw stream. -->
			<p class="small"><a href="/admin/campanas/{campaign.id}/en-vivo">Buscador de cupones en vivo</a></p>
		{/if}
		{#if can('campaigns.manage')}
			<!-- odd/tasks/tracking-links.md S1: a link per video shared on social networks. -->
			<p class="small"><a href="/admin/campanas/{campaign.id}/links">Links de seguimiento</a></p>
		{/if}
		{#if can('dashboard.view')}
			<!-- S4: paid purchases, chances and money per video. -->
			<p class="small"><a href="/admin/campanas/{campaign.id}/links/rendimiento">Rendimiento de los links</a></p>
		{/if}
		{#if data.session.platformAdmin}
			<!-- odd/tasks/checkout-insights.md S6: the platform's conversion report, with this campaign chosen. -->
			<p class="small"><a href="/admin/plataforma/{data.session.organization.id}/conversion?campaign={campaign.id}">Ver conversión</a></p>
		{/if}
	</div>
	<div class="chips">
		<span class="chip {status.tone}">{status.label}</span>
		{#if campaign.isDemo}<span class="chip neutral">Demostración</span>{/if}
	</div>
</header>

<section class="panel gate" aria-labelledby="gate-title">
	<h2 id="gate-title">Estado y habilitación</h2>
	{#if campaign.gate.demo}
		<p class="notice">
			Modo demostración local: falta {campaign.gate.missing.map((kind) => missingLabel[kind]).join(' y ')}, pero esta campaña de demostración puede abrirse con {campaign.demoPayments === 'mercadopago_test' ? 'pagos de prueba de Mercado Pago' : 'pagos simulados'}. Las aprobaciones siguen pendientes y el modo no funciona en producción ni con una cuenta productiva de Mercado Pago.
		</p>
	{:else if campaign.gate.allowed}
		<SuccessNotice role={null}>Las aprobaciones requeridas están registradas.</SuccessNotice>
	{:else}
		<p class="notice">
			Para abrir participaciones falta {campaign.gate.missing.map((kind) => missingLabel[kind]).join(' y ')}{campaign.gate.rejected.length ? `; hay aprobaciones rechazadas` : ''}. La plataforma no permite abrir la campaña sin ellas.
		</p>
	{/if}
	<dl class="facts">
		<div><dt>Participaciones vigentes</dt><dd>{campaign.totals.eligibleEntries}</dd></div>
		<div><dt>Participantes</dt><dd>{campaign.totals.participants}</dd></div>
		<div><dt>Apertura</dt><dd>{campaignDate(campaign.opensAt, campaign.timezone)}</dd></div>
		<div><dt>Cierre</dt><dd>{campaignDate(campaign.closesAt, campaign.timezone)}</dd></div>
	</dl>
	{#if !dated}
		<p class="notice" id="schedule-missing">Las fechas están a definir. Cargá la apertura y el cierre en «Contenido y fechas» para poder publicar la campaña.</p>
	{/if}
	{@render message('transition')}
	{@render message('close')}
	{#if can('campaigns.manage')}
		<div class="actions">
			{#each campaign.allowedTransitions as to (to)}
				<form method="POST" action="?/transition">
					<input type="hidden" name="to" value={to} />
					<button
						class="button small {to === 'open' ? '' : 'secondary'}"
						disabled={(to === 'open' && !campaign.gate.allowed) || ((to === 'published' || to === 'open') && !dated)}
						aria-describedby={(to === 'published' || to === 'open') && !dated ? 'schedule-missing' : undefined}>{transitionLabel[to] ?? to}</button
					>
				</form>
			{/each}
			{#if campaign.status === 'open'}
				<form method="POST" action="?/close">
					<button class="button small" disabled={!campaign.canClose} title={campaign.canClose ? '' : 'Disponible una hora después del cierre, cuando vencen los pagos en curso'}>Cerrar y publicar manifiesto</button>
				</form>
			{/if}
		</div>
	{/if}
	<!-- ADR 0024 §7 (L14): a vacancy is drawn in the application; the back office no longer reopens the campaign. -->
	{#if can('campaigns.operate') && (campaign.appDraw?.state === 'ready' || campaign.appDraw?.state === 'drawn')}
		<div class="stack offer">
			{#if campaign.appDraw.state === 'ready'}
				<p>Vacantes de la ronda {campaign.currentRound}: {vacantPrizesLabel(campaign.vacantSlots)}. Sortealas en la app entre los cupones sin premio, durante la transmisión.</p>
				<a class="button small" href="/admin/sala-de-sorteo/{campaign.id}">Sortear en la sala de sorteo</a>
			{:else}
				<a class="button small secondary" href="/admin/sala-de-sorteo/{campaign.id}">Ver en la sala de sorteo</a>
			{/if}
		</div>
	{:else if can('campaigns.operate') && campaign.appDraw?.state === 'unavailable'}
		<!-- Owner feedback 2026-11-12 S8: say where the tool is and when it opens, instead of showing nothing. -->
		<div class="stack offer">
			{#if campaign.prizes.some((prize) => prize.mechanism === 'app') && !campaign.prizes.some((prize) => prize.mechanism === 'quiniela')}
				<!-- draw-room T9 (ADR 0026): app prizes need no Quiniela; one drand-backed tirada per prize in the room. -->
				<p><strong>Sorteo en la app con número público (drand).</strong>
					Con la campaña en adjudicación, cada premio se sortea en la sala de sorteo con una sola tirada que da ganador a todas sus unidades.</p>
			{:else}
			<p><strong>Sorteo en la app de los premios vacantes.</strong>
				{campaign.status === 'awarding' && campaign.appDraw.reason
					? campaign.appDraw.reason
					: 'Se habilita acá después del cierre, cuando cargues el resultado de la Quiniela y algún premio quede sin cupón ganador.'}</p>
			{/if}
			<!-- The draw room (odd/tasks/draw-room.md T5): the Quiniela is typed there live, and the tiradas run there. -->
			{#if ['open', 'closed', 'awarding', 'fulfilled'].includes(campaign.status)}<a class="button small secondary" href="/admin/sala-de-sorteo/{campaign.id}">Abrir la sala de sorteo</a>{/if}
		</div>
	{/if}
	{#if campaign.manifest}
		<p class="small">
			Manifiesto{campaign.currentRound > 1 ? ` de la ronda ${campaign.manifest.round}` : ''} publicado el {dateTime(campaign.manifest.publishedAt, campaign.timezone)}:
			<span class="hash">{campaign.manifest.sha256}</span>
		</p>
	{/if}
</section>

<div class="grid">
	<section class="panel" aria-labelledby="approvals-title">
		<h2 id="approvals-title">Aprobaciones</h2>
		<p class="muted small">Registrá solo aprobaciones reales, con su autoridad y número de expediente o caso.</p>
		{@render message('paper-attestation')}
		{#if can('campaigns.approve')}
			<form method="POST" action="?/paperAttestation" class="stack paper">
				<label class="check">
					<input type="checkbox" name="attested" checked={paperAttested} disabled={!editableSchedule} aria-describedby="paper-hint" />
					Todas las aprobaciones están otorgadas y su documentación está en papel
				</label>
				<p class="hint" id="paper-hint">
					Solo el titular de la organización puede marcarlo. Las aprobaciones que no tienen número de expediente quedan registradas como constancia en papel, a tu nombre y con la fecha.
					Se puede desmarcar mientras la campaña no esté abierta.
				</p>
				{#if editableSchedule}<button class="button small secondary">Guardar constancia</button>{/if}
			</form>
		{:else if paperAttested}
			<p class="notice">El titular de la organización declaró que la documentación de las aprobaciones está en papel.</p>
		{/if}
		{#each campaign.approvals as approval (approval.kind)}
			{@render message(`approval-${approval.kind}`)}
			<form method="POST" action="?/approval" class="stack approval">
				<input type="hidden" name="kind" value={approval.kind} />
				<p class="label">{approvalLabel[approval.kind]}</p>
				{#if approval.basis === 'paper' && approval.decidedAt}<p class="small">Aprobada con constancia en papel el {dateTime(approval.decidedAt, campaign.timezone)}.</p>{/if}
				<div class="row">
					<div class="field">
						<label for="status-{approval.kind}">Estado</label>
						<select id="status-{approval.kind}" name="status" disabled={!can('campaigns.approve')}>
							{#each [['pending', 'Pendiente'], ['approved', 'Aprobada'], ['rejected', 'Rechazada']] as [value, label] (value)}
								<option {value} selected={approval.status === value}>{label}</option>
							{/each}
						</select>
					</div>
					<div class="field">
						<label for="authority-{approval.kind}">Autoridad u organismo</label>
						<input id="authority-{approval.kind}" name="authority" defaultValue={approval.authority ?? ''} disabled={!can('campaigns.approve')} />
					</div>
				</div>
				<div class="field">
					<label for="reference-{approval.kind}">Número de expediente o caso</label>
					<input id="reference-{approval.kind}" name="reference" defaultValue={approval.reference ?? ''} disabled={!can('campaigns.approve')} />
				</div>
				{#if can('campaigns.approve') && editableSchedule}<button class="button small secondary">Guardar</button>{/if}
			</form>
		{/each}
	</section>

	<section class="panel" aria-labelledby="prizes-title">
		<h2 id="prizes-title">Premios</h2>
		{#if ['closed', 'awarding', 'fulfilled', 'archived'].includes(campaign.status) || campaign.currentRound > 1}
			<a class="button small secondary" href="/admin/campanas/{campaign.id}/premios">Adjudicaciones y entregas</a>
		{/if}
		{@render message('prize-new')}
		<ul class="list">
			{#each data.prizeEditor.prizes as prize (prize.id)}
				<li>
					<span class="qty">{prize.quantity}×</span>
					<span>
						{#if prize.imagePreviewUrl}<img class="thumb" src={prize.imagePreviewUrl} alt="" />{/if}
						{prize.title}<br /><span class="muted small">{prizeKindLabel[prize.kind]}{prize.mechanism === 'app' ? ', sorteo en la app' : `, ${prize.alternatesCount} suplente(s) por unidad${prize.mechanism === 'quiniela' ? ', sorteo de la Quiniela' : ''}`}</span>
						{@render message(`prize-${prize.id}`)}
						{#if data.prizeEditor.editable}
							<details open={feedback(`prize-${prize.id}`)?.ok === false}>
								<summary class="small">Editar</summary>
								<form method="POST" action="?/updatePrize" class="stack prize-form">
									<input type="hidden" name="prizeId" value={prize.id} />
									{@render prizeFields(prize)}
									<button class="button small">Guardar premio</button>
								</form>
								<form method="POST" action="?/deletePrize" class="prize-delete">
									<input type="hidden" name="prizeId" value={prize.id} />
									<button class="button quiet small">Quitar este premio</button>
								</form>
							</details>
						{/if}
						{#if data.prizeEditor.imageEditable}
							<details>
								<summary class="small">Imagen</summary>
								<form method="POST" action="?/prizeImage" enctype="multipart/form-data" class="stack prize-form">
									<input type="hidden" name="prizeId" value={prize.id} />
									{@render imageField(`prize-${prize.id}`, prize, true)}
									<button class="button small">Guardar imagen</button>
								</form>
							</details>
						{/if}
						{#if data.prizeEditor.galleryEditable && prize.gallery}
							<details open={feedback(`gallery-${prize.id}`) !== null}>
								<summary class="small">Galería de fotos y videos ({prize.gallery.length})</summary>
								{@render message(`gallery-${prize.id}`)}
								{@render galleryField(prize)}
							</details>
						{/if}
						{#if data.prizeEditor.videoEditable}
							<details>
								<summary class="small">Video</summary>
								<form method="POST" action="?/prizeVideo" class="stack prize-form">
									<input type="hidden" name="prizeId" value={prize.id} />
									{@render videoField(`prize-${prize.id}`, prize.video)}
									<button class="button small">Guardar video</button>
								</form>
							</details>
						{/if}
					</span>
					<span class="money small">{money(prize.declaredValueMinor, currency)}</span>
				</li>
			{/each}
		</ul>
		{#if data.prizeEditor.editable}
			<details open={feedback('prize-new')?.ok === false}>
				<summary class="small">Agregar premio</summary>
				<form method="POST" action="?/addPrize" class="stack prize-form">
					{@render prizeFields(null)}
					<button class="button small secondary">Agregar premio</button>
				</form>
			</details>
		{:else}
			<p class="muted small">Los premios quedaron fijos al abrir la campaña: forman parte de lo publicado en las bases.</p>
		{/if}
		{@render message('award-order')}
		{#if data.prizeEditor.editable && can('campaigns.manage')}
			<form method="POST" action="?/awardOrder" class="stack award-order">
				<div class="field">
					<label for="awardOrder">Orden de adjudicación</label>
					<select id="awardOrder" name="awardOrder" aria-describedby="award-order-hint">
						{#each Object.entries(awardOrderLabel) as [value, label] (value)}<option {value} selected={campaign.awardOrder === value}>{label}</option>{/each}
					</select>
					<p class="hint" id="award-order-hint">A qué premio va el primer número de la Quiniela que coincide con un cupón. Queda fijo al abrir la campaña.</p>
				</div>
				<button class="button small secondary">Guardar orden</button>
			</form>
		{:else}
			<p class="small">Orden de adjudicación: {awardOrderLabel[campaign.awardOrder] ?? awardOrderLabel.first_to_last}.</p>
		{/if}
	</section>
</div>

{#if can('campaigns.manage')}
	<section class="panel" aria-labelledby="details-title">
		<h2 id="details-title">Contenido y fechas</h2>
		{@render message('details')}
		<form method="POST" action="?/details" class="stack">
			<input type="hidden" name="timezone" value={campaign.timezone} />
			<div class="row">
				<div class="field"><label for="title">Título</label><input id="title" name="title" defaultValue={campaign.title} required /></div>
				<div class="field"><label for="subtitle">Bajada</label><input id="subtitle" name="subtitle" defaultValue={campaign.subtitle ?? ''} /></div>
			</div>
			<div class="field"><label for="summary">Resumen</label><TextArea id="summary" name="summary" required value={campaign.summary} /></div>
			<div class="row three">
				{#if editableSchedule}
					<div class="field"><label for="opensAt">Apertura ({campaign.timezone})</label><DateField id="opensAt" name="opensAt" timeLabel="Hora de apertura" {...dateTimeFieldValue(campaign.opensAt, campaign.timezone)} /></div>
					<div class="field"><label for="closesAt">Cierre</label><DateField id="closesAt" name="closesAt" timeLabel="Hora de cierre" {...dateTimeFieldValue(campaign.closesAt, campaign.timezone)} /></div>
				{/if}
				<div class="field"><label for="drawAt">Transmisión</label><DateField id="drawAt" name="drawAt" timeLabel="Hora de la transmisión" {...dateTimeFieldValue(campaign.drawAt, campaign.timezone)} /></div>
			</div>
			<div class="row">
				<div class="field"><label for="streamUrl">Transmisión en vivo (YouTube)</label><input id="streamUrl" name="streamUrl" type="url" placeholder="https://www.youtube.com/live/…" defaultValue={campaign.streamUrl ?? ''} /></div>
				<div class="field"><label for="replayUrl">Grabación</label><input id="replayUrl" name="replayUrl" type="url" defaultValue={campaign.replayUrl ?? ''} /></div>
			</div>
			<fieldset class="video">
				<legend>Video de lo que se sortea</legend>
				{@render videoField('campaign', campaign.video)}
			</fieldset>
			{#if !editableSchedule}<p class="muted small">Las fechas de apertura y cierre quedaron fijas al abrir la campaña.</p>{/if}
			<button class="button small">Guardar contenido</button>
		</form>
	</section>

	<section class="panel" aria-labelledby="rules-title">
		<h2 id="rules-title">Bases y condiciones</h2>
		{@render message('rules')}
		{#if latestRules}
			<p class="muted small">
				Versión {latestRules.version}, {latestRules.status === 'draft' ? 'borrador editable' : latestRules.status === 'locked' ? 'bloqueada' : 'reemplazada'}.
				{#if latestRules.contentHash}Huella <span class="hash">{latestRules.contentHash.slice(0, 16)}…</span>{/if}
			</p>
		{/if}
		{#if ['draft', 'review', 'published', 'open'].includes(campaign.status)}
			<form method="POST" action="?/rules" class="stack">
				<div class="field">
					<label for="bodyMarkdown">Texto (Markdown)</label>
					<TextArea id="bodyMarkdown" name="bodyMarkdown" rows={12} value={latestRules?.bodyMarkdown ?? ''} />
				</div>
				{#if campaign.status === 'open'}
					<div class="field">
						<label for="announcement">Anuncio público del cambio</label>
						<textarea id="announcement" name="announcement" rows="3" required></textarea>
						<p class="hint">Con la campaña abierta, un cambio crea una versión nueva y se publica en la transparencia. La versión anterior queda registrada.</p>
					</div>
				{/if}
				<button class="button small">{campaign.status === 'open' ? 'Publicar nueva versión' : 'Guardar borrador'}</button>
			</form>
		{/if}
	</section>
{/if}

{#if can('campaigns.manage')}
	<section class="panel" aria-labelledby="products-title">
		<h2 id="products-title">Productos en la campaña</h2>
		<p class="muted small">Los que se muestran en la página de la campaña. Si no marcás ninguno, se muestran todos los productos a la venta.</p>
		{@render message('products')}
		<form method="POST" action="?/products" class="stack">
			<fieldset class="choices">
				<legend class="visually-hidden">Productos en la campaña</legend>
				{#each campaign.products as product (product.id)}
					<label class="check"><input type="checkbox" name="productId" value={product.id} checked={campaign.productIds.includes(product.id)} /> {product.name}</label>
				{:else}
					<p class="muted small">Todavía no hay productos a la venta.</p>
				{/each}
			</fieldset>
			<button class="button small">Guardar productos</button>
		</form>
	</section>
{/if}

<section class="panel" aria-labelledby="chances-title">
	<h2 id="chances-title">Chances por producto</h2>
	<p class="muted small">
		Cuántas chances suma cada unidad comprada. Cada chance es un cupón numerado en el sorteo: comprar 2 unidades suma el doble. Con 0 el producto no participa.
	</p>
	{@render message('chances')}
	{#if !latestRules}
		<p class="notice">Cargá las bases antes de configurar las chances: forman parte de ellas.</p>
	{:else}
		<form method="POST" action="?/chances" class="stack">
			<table class="chances">
				<thead><tr><th scope="col">Producto</th><th scope="col">Estado</th><th scope="col" class="num">Chances por unidad</th></tr></thead>
				<tbody>
					{#each chanceRows as row (row.productId)}
						<tr>
							<td>
								<a href="/admin/productos/{row.productId}">{row.productName}</a>
								{#if row.mixed}
									<p class="hint">
										Sus variantes tienen chances distintas ({variantValues(row)}).{#if chancesEditable}
											Al guardar, este valor se aplica a todas.{/if}
									</p>
								{/if}
							</td>
							<td class="muted small">{row.onSale ? 'A la venta' : 'No está a la venta'}</td>
							<td class="num">
								{#if chancesEditable}
									<label class="visually-hidden" for="chances-{row.productId}">Chances por unidad: {row.productName}</label>
									<input id="chances-{row.productId}" name="chances.{row.productId}" type="number" min="0" max={MAX_CHANCES_PER_UNIT} step="1" inputmode="numeric" defaultValue={String(row.perUnit)} />
									{#each row.variantIds as variantId (variantId)}<input type="hidden" name="variant.{row.productId}" value={variantId} />{/each}
								{:else if row.mixed}
									Hasta {row.perUnit}
								{:else}
									{row.perUnit || 'No participa'}
								{/if}
							</td>
						</tr>
					{:else}
						<tr><td colspan="3" class="muted">Todavía no hay productos en el catálogo.</td></tr>
					{/each}
				</tbody>
			</table>
			{#if chancesEditable}
				<div class="field max">
					<label for="maxEntriesPerIdentity">Máximo de chances por persona</label>
					<input id="maxEntriesPerIdentity" name="maxEntriesPerIdentity" type="number" min="1" step="1" inputmode="numeric" defaultValue={latestRules.entryRule.maxEntriesPerIdentity === null ? '' : String(latestRules.entryRule.maxEntriesPerIdentity)} />
					<p class="hint">Opcional. Vacío, sin límite.</p>
				</div>
				<button class="button small">Guardar chances</button>
			{:else}
				<p class="small">Máximo por persona: {latestRules.entryRule.maxEntriesPerIdentity ?? 'sin límite'}.</p>
				{#if !editableSchedule}
					<p class="muted small">Las chances quedaron fijas con las bases publicadas (versión {latestRules.version}). Solo cambian con una nueva versión anunciada de las bases.</p>
				{/if}
			{/if}
		</form>
	{/if}
</section>

{#if can('campaigns.operate')}
	<section class="panel" aria-labelledby="events-title">
		<h2 id="events-title">Registro público</h2>
		<p class="muted small">Cada entrada se publica en la página de transparencia y no se puede borrar.</p>
		<ol class="list">
			{#each campaign.events as event, index (index)}
				<li><span class="small muted">{dateTime(event.occurredAt, campaign.timezone)}</span><span><strong>{event.title}</strong>{#if event.detail}<br /><span class="muted small">{event.detail}</span>{/if}</span></li>
			{:else}
				<li class="muted">Sin entradas todavía.</li>
			{/each}
		</ol>
		{@render message('drawEvent')}
		<form method="POST" action="?/drawEvent" class="stack">
			<input type="hidden" name="timezone" value={campaign.timezone} />
			<div class="row three">
				<div class="field">
					<label for="kind">Tipo</label>
					<select id="kind" name="kind">
						<option value="stream_scheduled">Transmisión programada</option>
						<option value="mechanism_recorded">Mecanismo de selección registrado</option>
						<option value="act_published">Acta publicada</option>
						<option value="result_published">Resultado publicado</option>
						<option value="note">Nota</option>
					</select>
				</div>
				<div class="field"><label for="occurredAt">Fecha</label><DateField id="occurredAt" name="occurredAt" required /></div>
				<div class="field"><label for="evidenceUrl">Evidencia (https)</label><input id="evidenceUrl" name="evidenceUrl" type="url" /></div>
			</div>
			<div class="field"><label for="eventTitle">Título</label><input id="eventTitle" name="title" required /></div>
			<div class="field"><label for="detail">Detalle</label><textarea id="detail" name="detail" rows="3"></textarea></div>
			<button class="button small secondary">Agregar al registro</button>
		</form>
	</section>
{/if}

<style>
	.choices {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
		gap: 0.5rem 1rem;
		margin: 0;
		padding: 0;
		border: 0;
	}

	.head {
		display: flex;
		justify-content: space-between;
		align-items: start;
		gap: 1rem;
		margin: 0.75rem 0 1.5rem;
	}

	h1 {
		font-size: var(--step-4);
		text-transform: uppercase;
	}

	h2 {
		font-size: var(--step-1);
		text-transform: uppercase;
		margin-bottom: 0.75rem;
	}

	.chips {
		display: flex;
		gap: 0.5rem;
	}

	.panel {
		margin-bottom: 1rem;
		display: grid;
		gap: 0.9rem;
	}

	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
		gap: 1rem;
		align-items: start;
	}

	.facts {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
		gap: 1rem;
		margin: 0;
	}

	dt {
		font-size: var(--step--1);
		color: var(--muted);
	}

	dd {
		margin: 0.2rem 0 0;
		font-weight: 700;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
	}

	.stack {
		display: grid;
		gap: 0.9rem;
	}

	.offer {
		justify-items: start;
	}

	.video {
		display: grid;
		gap: 0.6rem;
		margin: 0;
		padding: 0.9rem 0 0;
		border: 0;
		border-top: 1px solid var(--border);
	}

	.video legend {
		padding: 0;
		font-weight: 700;
	}

	.images {
		display: grid;
		gap: 0.6rem;
		min-width: 0;
		margin: 0;
		padding: 0;
		border: 0;
	}

	.images legend {
		padding: 0;
		margin-bottom: 0.4rem;
		font-weight: 700;
	}

	.current {
		display: flex;
		align-items: center;
		gap: 0.6rem;
	}

	.current > span {
		min-width: 0;
	}

	.filename {
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.current img,
	.thumb {
		width: 5rem;
		aspect-ratio: 4 / 3;
		object-fit: cover;
		border-radius: var(--radius-sm);
		border: 1px solid var(--border);
	}

	.thumb {
		display: block;
		margin-bottom: 0.4rem;
	}

	.picker {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(7rem, 1fr));
		gap: 0.5rem;
		max-height: 16rem;
		overflow-y: auto;
	}

	.pick {
		display: grid;
		gap: 0.25rem;
		align-content: start;
		padding: 0.35rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-sm);
		font-size: var(--step--1);
		cursor: pointer;
	}

	.pick:has(input:checked) {
		border-color: var(--accent);
		box-shadow: 0 0 0 1px var(--accent);
	}

	.pick img {
		width: 100%;
		aspect-ratio: 4 / 3;
		object-fit: cover;
		border-radius: var(--radius-sm);
	}

	.pick span {
		overflow-wrap: anywhere;
	}

	.pick.none {
		align-content: center;
	}

	.approval {
		padding-top: 0.9rem;
		border-top: 1px solid var(--border);
	}

	.paper .check {
		display: flex;
		gap: 0.5rem;
		align-items: flex-start;
		font-weight: 700;
	}

	.label {
		font-weight: 700;
	}

	.row {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.9rem;
	}

	.row.three {
		grid-template-columns: repeat(3, 1fr);
	}

	.list {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.list li {
		display: grid;
		grid-template-columns: auto 1fr auto;
		gap: 0.9rem;
		align-items: center;
		padding-block: 0.7rem;
		border-bottom: 1px solid var(--border);
	}

	ol.list li {
		grid-template-columns: 9rem 1fr;
	}

	.prize-form {
		margin-top: 0.6rem;
	}

	.prize-delete {
		margin-top: 0.4rem;
	}

	.gallery-items {
		list-style: none;
		margin: 0.6rem 0 0;
		padding: 0;
		display: grid;
		gap: 0.4rem;
	}

	.gallery-items li {
		display: grid;
		grid-template-columns: 4rem minmax(0, 1fr) auto;
		gap: 0.6rem;
		align-items: center;
	}

	.gallery-items .small {
		overflow-wrap: anywhere;
	}

	.gallery-thumb {
		width: 4rem;
		aspect-ratio: 4 / 3;
		object-fit: cover;
		border-radius: var(--radius-sm);
		border: 1px solid var(--border);
	}

	.gallery-thumb.video {
		display: grid;
		place-items: center;
		background: #0b0c0d;
		color: #fff;
	}

	.gallery-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.2rem;
	}

	summary {
		cursor: pointer;
		font-weight: 600;
	}

	.chances {
		width: 100%;
		border-collapse: collapse;
	}

	.chances th,
	.chances td {
		text-align: start;
		padding: 0.55rem 0.5rem;
		border-bottom: 1px solid var(--border);
	}

	.chances .num {
		text-align: end;
	}

	.chances input {
		width: 5.5rem;
		text-align: end;
	}

	.max {
		max-width: 18rem;
	}

	.qty {
		font: 800 var(--step-2) / 1 var(--font-display);
		color: var(--accent);
	}

	.small {
		font-size: var(--step--1);
	}

	@media (max-width: 760px) {
		.row,
		.row.three {
			grid-template-columns: 1fr;
		}
	}
</style>
