import { socialNetworks, type LinkChannel } from '@sortea/domain';

/** The name of each channel on the link page and in its editor (odd/tasks/link-page.md S2, S8). */
export const linkChannelLabels: Record<LinkChannel, string> = {
	raffle: 'Participá del sorteo',
	site: 'Sitio web',
	...socialNetworks,
	maps: 'Cómo llegar',
	whatsapp: 'WhatsApp'
};
