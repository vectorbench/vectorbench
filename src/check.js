// The bot check on the vote page. When the server says this browser has no
// voter pass yet, it sends the Turnstile site key; this runs the check
// (nearly always without the visitor seeing anything) and trades the result
// for the pass, a cookie the server sets (worker/index.js postPass).

import { ApiError, api } from './api.js';

const UNAVAILABLE = 'We couldn’t run the “not a robot” check. If your browser blocks scripts from Cloudflare, allow them for this page, then vote again.';

let loading = null;

function turnstile() {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => resolve(window.turnstile);
    script.onerror = () => {
      loading = null; // let a later vote try again
      script.remove();
      reject(new ApiError(UNAVAILABLE, 0, 'turnstile'));
    };
    document.head.append(script);
  });
  return loading;
}

/**
 * Resolves once the server has issued the pass. `container` is where the
 * widget goes; it only shows if Turnstile decides to ask the visitor something.
 */
export async function earnPass(container, sitekey) {
  const widgets = await turnstile();
  return new Promise((resolve, reject) => {
    container.hidden = false;
    let id = null;
    const done = (settle, value) => {
      if (id !== null) widgets.remove(id);
      container.hidden = true;
      settle(value);
    };
    id = widgets.render(container, {
      sitekey,
      action: 'vote',
      theme: 'dark',
      appearance: 'interaction-only',
      // A token is good once, so it goes straight to the server.
      callback: (token) => api('/api/pass', { token }).then(() => done(resolve), (error) => done(reject, error)),
      'error-callback': () => {
        done(reject, new ApiError(UNAVAILABLE, 0, 'turnstile'));
        return true;
      },
    });
  });
}
