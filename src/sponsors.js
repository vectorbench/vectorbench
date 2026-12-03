// The sponsors page's live figures, and taking a sponsor's name down on the
// day its term ends.

import { api, count } from './api.js';

/** Fills the audience figures on /sponsors from GET /api/audience. */
export async function mountSponsors() {
  const cells = document.querySelectorAll('[data-audience]');
  let audience = null;
  try {
    audience = await api('/api/audience');
  } catch {}
  const figures = audience && { votes: audience.votes, weekVotes: audience.week.votes, weekVoters: audience.week.voters, weekViews: audience.week.views };
  for (const cell of cells) cell.textContent = figures ? count(figures[cell.dataset.audience]) : 'Not available right now';
}

/**
 * A sponsor is shown only inside its dates. The build leaves out the ones
 * outside them; this covers the days between a term ending and the next
 * build, on whichever page names a sponsor.
 */
export function retireSponsors() {
  const today = new Date().toISOString().slice(0, 10);
  for (const sponsor of document.querySelectorAll('.sponsor[data-until]')) {
    if (today >= sponsor.dataset.from && today <= sponsor.dataset.until) continue;
    const line = sponsor.closest('.sponsor-line');
    (sponsor.closest('li') ?? sponsor).remove();
    if (line && !line.querySelector('.sponsor')) line.remove();
  }
}
