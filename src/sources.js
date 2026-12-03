// The trusted sources page: how many drawings came from where, and the
// people who sent some in.

import { api, count } from './api.js';
import { creditLink } from './credit.js';

const drawings = (n) => `${count(n)} ${n === 1 ? 'SVG' : 'SVGs'}`;

export async function mountSources() {
  const tally = document.getElementById('sources-tally');
  const note = document.getElementById('contributors-note');
  const list = document.getElementById('contributors');

  let data;
  try {
    data = await api('/api/sources');
  } catch (error) {
    note.textContent = error.message;
    return;
  }

  const { house, community } = data.drawings;
  if (house + community) {
    tally.textContent = `${drawings(house + community)} in the Battle Room: ${count(house)} from our own runs and ${count(community)} from the community.`;
    tally.hidden = false;
  }

  if (!data.contributors.length) {
    note.replaceChildren('Nobody has a credited SVG in the Battle Room yet. ');
    const link = document.createElement('a');
    link.href = '/partners';
    link.textContent = 'Enter a model';
    note.append(link, '.');
    return;
  }

  note.textContent = 'People whose submitted SVGs are in the Battle Room now, credited the way they asked to be.';
  for (const person of data.contributors) {
    const item = document.createElement('li');
    const amount = document.createElement('span');
    amount.className = 'contributor-count';
    amount.textContent = drawings(person.drawings);
    item.append(creditLink(person), amount);
    list.append(item);
  }
  list.hidden = false;
}
