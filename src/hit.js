// Counts this page view (worker/index.js, POST /api/hit). Sends the path and
// the referring page's address and nothing that identifies the visitor; sends
// nothing at all if the browser asks not to be tracked.

export function countView() {
  if (navigator.globalPrivacyControl || navigator.doNotTrack === '1') return;
  const view = JSON.stringify({ path: location.pathname.replace(/\/$/, '') || '/', referrer: document.referrer });
  try {
    navigator.sendBeacon('/api/hit', new Blob([view], { type: 'application/json' }));
  } catch {}
}
