import { describe, expect, it } from 'vitest';
import { newCampaignErrors, newCampaignFromForm } from './campaign-form';
import { campaignDate, campaignStatusChip } from './format';

/** "Nueva campaña" (S5, owner feedback 2026-11-10). */
const productId = '7f2a6f4e-2f41-4c8e-9a51-0d3c2b1a9e10';

function form(fields: Record<string, string>): FormData {
	const data = new FormData();
	const base = {
		title: 'Honda Wave 0 km',
		slug: 'honda-wave',
		subtitle: '',
		summary: 'Sorteamos una Honda Wave 0 km.',
		timezone: 'America/Argentina/Buenos_Aires',
		opensAt: '',
		opensAtTime: '',
		closesAt: '',
		closesAtTime: '',
		drawAt: '',
		drawAtTime: '',
		seoTitle: '',
		seoDescription: '',
		minAge: '18',
		residency: 'República Argentina',
		rulesMarkdown: 'Bases iniciales de la campaña.'
	};
	for (const [key, value] of Object.entries({ ...base, ...fields })) data.set(key, value);
	return data;
}

describe('newCampaignFromForm', () => {
	it('sends a draft without dates and only the products that give chances', () => {
		const data = form({});
		data.set(`chances.${productId}`, '2');
		data.set('chances.00000000-0000-4000-8000-000000000000', '0');
		const read = newCampaignFromForm(data);
		expect(read.errors).toEqual({});
		expect(read.body).toEqual({
			title: 'Honda Wave 0 km',
			slug: 'honda-wave',
			subtitle: null,
			summary: 'Sorteamos una Honda Wave 0 km.',
			timezone: 'America/Argentina/Buenos_Aires',
			opensAt: null,
			closesAt: null,
			drawAt: null,
			seo: { title: undefined, description: undefined },
			eligibility: { minAge: 18, residency: 'República Argentina' },
			chancesPerProduct: { [productId]: 2 },
			rulesMarkdown: 'Bases iniciales de la campaña.'
		});
	});

	it('reads the dates typed as dd/mm/aaaa and hh:mm in the campaign time zone (draw room S1)', () => {
		const read = newCampaignFromForm(form({ opensAt: '01/12/2026', opensAtTime: '00:00', closesAt: '24/12/2026', closesAtTime: '20:00', drawAt: '25/12/2026', drawAtTime: '21:00' }));
		expect(read.errors).toEqual({});
		expect(read.body).toMatchObject({ opensAt: '2026-12-01T03:00:00.000Z', closesAt: '2026-12-24T23:00:00.000Z', drawAt: '2026-12-26T00:00:00.000Z' });
	});

	it('keeps what was typed and names the wrong fields', () => {
		const data = form({ opensAt: 'mañana', opensAtTime: '10:00', closesAt: '31/02/2027', closesAtTime: '10:00', drawAt: '25/12/2026', drawAtTime: '24:00' });
		data.set(`chances.${productId}`, '1,5');
		const read = newCampaignFromForm(data);
		expect(read.body).toBeNull();
		expect(read.errors).toEqual({
			opensAt: 'Escribí la fecha como dd/mm/aaaa, por ejemplo 25/12/2026',
			closesAt: 'La fecha 31/02/2027 no existe',
			drawAt: 'Escribí la hora como hh:mm, de 00:00 a 23:59',
			chancesPerProduct: 'Las chances por unidad son un número entero de 0 a 150'
		});
		expect(read.values).toMatchObject({ title: 'Honda Wave 0 km', opensAt: 'mañana', opensAtTime: '10:00', drawAtTime: '24:00', chances: { [productId]: '1,5' } });
	});

	// 150 since odd/tasks/raffle-upgrade-2026-12-23.md S2 (100 before).
	it('takes chances up to 150 per unit and names 151 as wrong', () => {
		const top = form({});
		top.set(`chances.${productId}`, '150');
		expect(newCampaignFromForm(top)).toMatchObject({ errors: {}, body: { chancesPerProduct: { [productId]: 150 } } });
		const over = form({});
		over.set(`chances.${productId}`, '151');
		expect(newCampaignFromForm(over)).toMatchObject({ errors: { chancesPerProduct: 'Las chances por unidad son un número entero de 0 a 150' }, body: null });
	});

	it('asks for the time of a date typed without it', () => {
		expect(newCampaignFromForm(form({ opensAt: '01/12/2026' })).errors).toEqual({ opensAt: 'Falta la hora (hh:mm)' });
	});
});

describe('newCampaignErrors', () => {
	it('puts each API error next to its field', () => {
		expect(newCampaignErrors({ fieldErrors: { slug: ['Ya hay una campaña con esa dirección'], closesAt: ['El cierre tiene que ser posterior a la apertura'], eligibility: ['La edad mínima va de 16 a 99'] } })).toEqual({
			slug: 'Ya hay una campaña con esa dirección',
			closesAt: 'El cierre tiene que ser posterior a la apertura',
			minAge: 'La edad mínima va de 16 a 99'
		});
		expect(newCampaignErrors(undefined)).toEqual({});
	});

	it('puts nested errors under their own field, not the first one of the group', () => {
		expect(
			newCampaignErrors({
				fieldErrors: {
					'eligibility.residency': ['Indicá dónde tienen que residir'],
					'seo.description': ['La descripción para buscadores admite hasta 200 caracteres'],
					'chancesPerProduct.no-es-un-producto': ['Elegí productos de tu catálogo']
				}
			})
		).toEqual({
			residency: 'Indicá dónde tienen que residir',
			seoDescription: 'La descripción para buscadores admite hasta 200 caracteres',
			chancesPerProduct: 'Elegí productos de tu catálogo'
		});
		expect(newCampaignErrors({ fieldErrors: { 'eligibility.minAge': ['La edad mínima va de 16 a 99'], 'seo.title': ['El título para buscadores admite hasta 70 caracteres'] } })).toEqual({
			minAge: 'La edad mínima va de 16 a 99',
			seoTitle: 'El título para buscadores admite hasta 70 caracteres'
		});
	});
});

describe('campaign status in the admin', () => {
	it('says when a draft is still waiting for its dates', () => {
		expect(campaignStatusChip({ status: 'draft', opensAt: null, closesAt: null })).toEqual({ label: 'Borrador · fechas a definir', tone: 'neutral' });
		expect(campaignStatusChip({ status: 'review', opensAt: '2026-12-01T03:00:00Z', closesAt: null })).toEqual({ label: 'En revisión · fechas a definir', tone: 'neutral' });
		expect(campaignStatusChip({ status: 'draft', opensAt: '2026-12-01T03:00:00Z', closesAt: '2026-12-24T23:00:00Z' })).toEqual({ label: 'Borrador', tone: 'neutral' });
		expect(campaignStatusChip({ status: 'open', opensAt: '2026-12-01T03:00:00Z', closesAt: '2026-12-24T23:00:00Z' })).toEqual({ label: 'Participaciones abiertas', tone: 'ok' });
	});

	it('shows a missing date as "A definir"', () => {
		expect(campaignDate(null, 'America/Argentina/Buenos_Aires')).toBe('A definir');
		expect(campaignDate('2026-11-30T12:00:00Z', 'America/Argentina/Buenos_Aires')).toBe('30/11/2026 09:00');
	});
});
