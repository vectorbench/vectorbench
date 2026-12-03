// The /preview page: a finished comparison with X post cards under the
// drawings. It opens with sample posts; paste real post links to see the
// real cards, whose buttons then act on those posts.

import { api } from './api.js';
import { showPost } from './xcard.js';

export function mountPreview() {
  const root = document.querySelector('main.arena');
  const form = document.getElementById('try-post');
  const error = document.getElementById('try-error');
  const note = document.getElementById('try-note');
  const samples = JSON.parse(document.getElementById('preview-posts').textContent);
  const slots = { left: root.querySelector('.identity[data-side="left"] .identity-post'), right: root.querySelector('.identity[data-side="right"] .identity-post') };

  const onSample = () => {
    note.textContent = 'That’s a sample post, so there is nothing on X to act on. Paste a real post link below and the buttons work.';
    form.elements.left.focus();
  };
  for (const side of ['left', 'right']) showPost(slots[side], { ...samples[side], sample: true }, { onSample });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    note.textContent = '';
    const wanted = ['left', 'right'].filter((side) => form.elements[side].value.trim());
    if (!wanted.length) {
      error.textContent = 'Paste a link to an X post in at least one box.';
      error.hidden = false;
      return form.elements.left.focus();
    }
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      for (const side of wanted) {
        const post = await api(`/api/post?url=${encodeURIComponent(form.elements[side].value.trim())}`).catch((problem) => {
          form.elements[side].focus();
          throw problem;
        });
        showPost(slots[side], post);
      }
      note.textContent = 'Those are the real posts. Reply, repost and like now open X to finish the action from your account.';
    } catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
}
