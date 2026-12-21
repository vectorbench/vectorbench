// The owner's dashboard page, whole: markup, styles and script in one string,
// served only by worker/dash.js. It is never written to dist/, so nobody else
// can fetch any part of it.
//
// The script inside builds everything with DOM calls (no innerHTML), and uses
// no template literals: this file's own template would swallow them.

import { intentUrl, weightedLength } from './xsend.js';

export const DASH_PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Desk · VectorBench</title>
<link rel="icon" href="/favicon.ico">
<link rel="manifest" href="/dash.webmanifest">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="VB desk">
<style>
:root {
  --void: #000; --deck: #070b14; --deck-hi: #0c1322; --ink: #eef2fa; --dust: #8c95a8; --faint: #5b6478; --beam: #a9c8ff; --flare: #f6f9ff;
  --line: rgb(169 200 255 / 0.2); --rule: rgb(169 200 255 / 0.09); --wash: rgb(169 200 255 / 0.07);
  --good: #7fe0a6; --bad: #ff8a80; --warn: #ffb4a2; --need: #ffd27a;
  --wide: 125%; --broad: 112%;
  color-scheme: dark;
}
/* Archivo, the site's own face, at a fixed address (scripts/build.mjs). Its width axis carries the type here. */
@font-face { font-family: 'Archivo Desk'; src: url('/fonts/archivo-wdth.woff2') format('woff2'); font-weight: 100 900; font-stretch: 62% 125%; font-display: swap; }
*, *::before, *::after { box-sizing: border-box; }
html { background: var(--void); }
body { margin: 0; color: var(--ink); font: 14.5px/1.5 'Archivo Desk', 'Archivo Variable', Archivo, system-ui, -apple-system, 'Segoe UI', sans-serif; -webkit-font-smoothing: antialiased; }
a { color: var(--beam); text-underline-offset: 3px; }
button, textarea, input, select { font: inherit; color: inherit; }
.wrap { max-width: 1240px; margin: 0 auto; padding: 18px 20px 96px; }
header { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding-bottom: 16px; border-bottom: 1px solid var(--rule); }
h1 { font-size: 21px; font-weight: 650; font-stretch: var(--wide); letter-spacing: -0.01em; margin: 0 6px 0 0; }
h1 span { color: var(--dust); font-weight: 350; font-stretch: 100%; letter-spacing: 0; margin-left: 4px; }
#stamp { font-size: 13px; color: var(--faint); }
h2 { font-size: 17px; font-weight: 600; font-stretch: var(--broad); letter-spacing: -0.005em; color: var(--ink); margin: 40px 0 14px; scroll-margin-top: 20px; }
.muted { color: var(--dust); }
.spacer { flex: 1; }

/* What needs you: the one loud thing on the page. */
.needs { display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px 26px; padding: 22px 0 4px; min-height: 64px; }
.needs .lead { font-size: 15px; font-weight: 600; font-stretch: var(--wide); margin-right: -6px; }
.needs .lead.clear { font-weight: 400; color: var(--dust); font-stretch: 100%; }
.jump { display: inline-flex; align-items: baseline; gap: 8px; background: none; border: 0; padding: 0; cursor: pointer; text-align: left; }
.jump b { font-size: 34px; font-weight: 280; font-stretch: var(--wide); line-height: 1; color: var(--need); font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
.jump span { font-size: 14px; color: var(--ink); border-bottom: 1px solid rgb(255 210 122 / 0.3); padding-bottom: 1px; }
.jump:hover span { border-bottom-color: var(--need); }
.jump:focus-visible { outline: 2px solid var(--beam); outline-offset: 5px; border-radius: 6px; }

.btn { border: 1px solid var(--line); background: transparent; border-radius: 999px; padding: 6px 14px; font-size: 13.5px; cursor: pointer; white-space: nowrap; text-decoration: none; color: var(--ink); display: inline-block; transition: border-color 0.15s, background 0.15s; }
.btn:hover { border-color: rgb(169 200 255 / 0.5); background: var(--wash); }
.btn:focus-visible, textarea:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible { outline: 2px solid var(--beam); outline-offset: 2px; }
.btn.primary { background: var(--flare); color: #000; border-color: var(--flare); font-weight: 600; }
.btn.primary:hover { background: #fff; }
.btn.danger { border-color: rgb(255 138 128 / 0.5); color: var(--bad); }
.btn[disabled] { opacity: 0.45; cursor: default; }
.btn.small { padding: 3px 11px; font-size: 12.5px; }
@media (prefers-reduced-motion: reduce) { .btn { transition: none; } }

/* The site's numbers: quiet panels, the figures in the face's widest cut. */
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
.card { background: var(--deck); border-radius: 12px; padding: 16px 18px 18px; min-width: 0; }
.card h3 { font-size: 13px; font-weight: 500; color: var(--dust); margin: 0 0 10px; }
.big { font-size: 40px; font-weight: 280; font-stretch: var(--wide); letter-spacing: -0.025em; line-height: 1; margin-bottom: 12px; font-variant-numeric: tabular-nums; }
.big.flag { color: var(--need); }
.row { display: flex; justify-content: space-between; gap: 12px; padding: 3px 0; font-variant-numeric: tabular-nums; }
.row > :first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dust); }
.row > :last-child { white-space: nowrap; }
.row.flag > :last-child { color: var(--need); }
.spark { display: flex; align-items: flex-end; gap: 3px; height: 42px; margin-top: 14px; }
.spark i { flex: 1; background: var(--beam); opacity: 0.32; border-radius: 2px; min-height: 2px; }
.spark i:last-child { opacity: 1; background: var(--flare); }
.spark i:hover { opacity: 1; }
.flag { color: var(--warn); }
code { font: 12px/1.4 ui-monospace, 'SF Mono', Menlo, monospace; color: var(--faint); word-break: break-word; }
.sub { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--rule); }
.note { font-size: 13px; color: var(--dust); margin-top: 12px; }

/* The to-do: the desk itself. */
.desk { background: var(--deck); border-radius: 16px; overflow: hidden; }
.desk-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 14px 20px; border-bottom: 1px solid var(--rule); font-size: 13.5px; color: var(--dust); }
.desk-head b { color: var(--ink); font-weight: 600; }
.ask { padding: 11px 20px 12px; border-top: 1px solid var(--rule); box-shadow: inset 3px 0 0 transparent; }
.desk-head + .ask { border-top: 0; }
.ask.need { box-shadow: inset 3px 0 0 var(--need); background: rgb(255 210 122 / 0.035); }
.ask.working { box-shadow: inset 3px 0 0 var(--beam); }
.ask.overdue { box-shadow: inset 3px 0 0 var(--warn); }
.ask .top { display: flex; gap: 10px; align-items: center; }
.ask .top .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.ask .top .name a { color: var(--ink); text-decoration: none; }
.ask .top .name a:hover { text-decoration: underline; text-decoration-color: var(--line); }
.ask .top .name small { color: var(--dust); font-weight: 400; margin-left: 4px; font-size: 13px; }
.ask .line { font-size: 13px; color: var(--dust); margin-top: 3px; max-width: 110ch; }
.ask .line.flag { color: var(--warn); }
.ask select { appearance: none; background: transparent; border: 1px solid var(--line); border-radius: 999px; padding: 3px 12px; font-size: 12.5px; cursor: pointer; }
.ask select option { background: var(--deck-hi); }
.ask input { background: #000; border: 1px solid var(--line); border-radius: 999px; padding: 4px 12px; font-size: 13px; }
.ask .edit { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.ask .edit input[type="text"] { flex: 1; min-width: 160px; }
.ask .agent { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; padding: 2px 10px; border-radius: 999px; white-space: nowrap; background: var(--wash); }
.ask .agent::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.ask .agent.working { color: var(--beam); }
.ask .agent.working::before { animation: agent-pulse 1.4s ease-in-out infinite; }
.ask .agent.approval, .ask .agent.question { color: var(--need); background: rgb(255 210 122 / 0.1); }
.ask .line.need { color: var(--ink); }
.ask .line.need b { color: var(--need); font-weight: 600; }
@keyframes agent-pulse { 50% { opacity: 0.25; } }
@media (prefers-reduced-motion: reduce) { .ask .agent.working::before { animation: none; } }
.ask .agent.yours { color: var(--need); background: rgb(255 210 122 / 0.1); }
.ask .dir { font-size: 11px; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; margin-right: 7px; }
.ask .dir.in { color: var(--good); }
.ask .dir.out { color: var(--beam); }
.draft { margin-top: 9px; border: 1px solid var(--rule); border-radius: 10px; padding: 10px 12px; background: #000; max-width: 110ch; }
.draft p { margin: 0 0 9px; white-space: pre-wrap; word-break: break-word; font-size: 14px; line-height: 1.45; max-height: 12em; overflow: auto; }
.draft .actions { margin-top: 0; }
/* A party: its name and funnel, then its rows. */
.party { border-top: 1px solid var(--rule); }
.desk-head + .party { border-top: 0; }
.party-head { display: flex; align-items: baseline; justify-content: space-between; gap: 4px 18px; flex-wrap: wrap; padding: 16px 20px 9px; }
.party-head + .ask { border-top: 0; padding-top: 4px; }
.party-head h3 { margin: 0; font-size: 15.5px; font-weight: 620; font-stretch: var(--broad); display: inline-flex; align-items: baseline; gap: 9px; }
.party-head .wave { font-size: 11.5px; font-weight: 500; font-stretch: 100%; color: var(--dust); border: 1px solid var(--line); border-radius: 999px; padding: 0 8px; }
.funnel { display: flex; flex-wrap: wrap; gap: 2px 14px; font-size: 12.5px; color: var(--dust); font-variant-numeric: tabular-nums; }
.funnel b { color: var(--ink); font-weight: 600; margin-right: 4px; }
.funnel .zero, .funnel .zero b { color: var(--faint); font-weight: 400; }
details.closed > .party:first-of-type { border-top: 0; }
details.closed { border-top: 1px solid var(--rule); }
details.closed summary { padding: 11px 20px; font-size: 13px; color: var(--dust); cursor: pointer; }
details.closed .ask { opacity: 0.7; }
@media (max-width: 560px) {
  .ask .top { flex-wrap: wrap; }
  .ask .top .name { flex-basis: 100%; white-space: normal; }
  .desk-head, .ask, .party-head, details.closed summary { padding-left: 16px; padding-right: 16px; }
  .funnel { width: 100%; display: grid; grid-auto-flow: column; justify-content: space-between; gap: 0 6px; margin-top: 2px; }
  .funnel span { display: flex; flex-direction: column; align-items: center; line-height: 1.3; }
  .funnel b { margin-right: 0; font-size: 15px; }
}

/* Grok Bot on X. */
.tabs { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
.tab[aria-pressed="true"] { background: var(--deck-hi); border-color: var(--beam); }
.queue { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); gap: 12px; align-items: start; }
.post { background: var(--deck); border: 1px solid var(--rule); border-radius: 14px; padding: 14px 16px 16px; min-width: 0; }
.meta { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 13px; color: var(--dust); margin-bottom: 10px; }
.badge { border-radius: 999px; padding: 1px 9px; font-size: 11.5px; font-weight: 600; border: 1px solid var(--line); color: var(--ink); }
.badge.failed { border-color: var(--bad); color: var(--bad); }
.badge.held { border-color: var(--need); color: var(--need); }
.under { font-size: 13px; color: var(--dust); margin-bottom: 10px; word-break: break-all; }
.embed { border: 1px solid var(--rule); border-radius: 12px; padding: 12px; background: #000; }
.who { display: flex; gap: 10px; align-items: center; margin-bottom: 8px; }
.who img { width: 36px; height: 36px; border-radius: 50%; border: 1px solid var(--line); }
.who b { display: block; line-height: 1.2; }
.who small { color: var(--dust); }
textarea { width: 100%; border: 0; background: transparent; resize: none; overflow: hidden; padding: 0; font-size: 16px; line-height: 1.4; min-height: 3em; display: block; }
textarea:focus { outline: none; }
.embed:focus-within { border-color: var(--beam); }
.said { white-space: pre-wrap; word-break: break-word; font-size: 16px; line-height: 1.4; }
.thumbs { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; margin-top: 10px; }
.thumbs:empty { display: none; }
.thumbs.one { grid-template-columns: 1fr; }
.thumb { position: relative; border-radius: 10px; overflow: hidden; border: 1px solid var(--rule); background: var(--deck-hi); }
.thumb img { display: block; width: 100%; aspect-ratio: 16 / 10; object-fit: cover; }
.thumbs.one .thumb img { aspect-ratio: auto; max-height: 360px; object-fit: contain; }
.thumb button { position: absolute; top: 6px; right: 6px; width: 26px; height: 26px; border-radius: 50%; border: 0; background: rgb(0 0 0 / 0.75); color: #fff; cursor: pointer; line-height: 1; }
.quoted { border: 1px solid var(--rule); border-radius: 10px; padding: 8px 10px; margin-bottom: 10px; font-size: 13px; color: var(--dust); }
.quoted .under { margin-bottom: 4px; word-break: break-all; }
.said.small { font-size: 14px; color: var(--ink); opacity: 0.85; max-height: 9.5em; overflow: auto; }
.foot { display: flex; gap: 10px; align-items: center; margin-top: 8px; font-size: 13px; color: var(--dust); }
.count.over { color: var(--bad); font-weight: 650; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 12px; }
.error { color: var(--bad); font-size: 13px; margin-top: 10px; white-space: pre-wrap; }
.inline { display: flex; gap: 6px; margin-top: 10px; }
.inline input { flex: 1; min-width: 0; background: #000; border: 1px solid var(--line); border-radius: 999px; padding: 5px 12px; }
.empty { color: var(--dust); padding: 30px 0; }

/* Tooltips. */
#tip { position: fixed; z-index: 20; max-width: min(380px, calc(100vw - 16px)); background: var(--deck-hi); border: 1px solid rgb(169 200 255 / 0.28); border-radius: 10px; padding: 10px 12px; font-size: 13px; line-height: 1.45; box-shadow: 0 16px 40px rgb(0 0 0 / 0.7); pointer-events: none; }
#tip[hidden] { display: none; }
#tip b { display: block; font-size: 13.5px; font-weight: 600; font-stretch: var(--broad); color: var(--ink); margin-bottom: 4px; }
#tip p { margin: 4px 0 0; color: var(--dust); }
#tip .row { padding: 1px 0; }
#tip .shots { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-top: 6px; }
#tip .shots figure { margin: 0; font-size: 11px; color: var(--dust); }
#tip .shots img, #tip img.shot { display: block; width: 100%; aspect-ratio: 1; object-fit: contain; background: #fff; border-radius: 6px; }
#tip img.shot { width: 220px; max-width: 100%; margin-top: 6px; }
.tipped { cursor: help; }
.tipped:focus-visible { outline: 2px solid var(--beam); outline-offset: 2px; border-radius: 4px; }
.row.tipped > :first-child { text-decoration: underline dotted rgb(169 200 255 / 0.35); text-underline-offset: 3px; }
#toast { position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%); background: var(--flare); color: #000; border-radius: 999px; padding: 8px 18px; font-weight: 600; opacity: 0; pointer-events: none; transition: opacity 0.2s; max-width: 90vw; }
#toast.on { opacity: 1; }
@media (prefers-reduced-motion: reduce) { #toast { transition: none; } }
@media (max-width: 560px) { .wrap { padding: 14px 16px 80px; } .jump b { font-size: 28px; } .big { font-size: 34px; } }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>VectorBench <span>desk</span></h1>
    <span class="muted" id="stamp" aria-live="polite">Loading…</span>
    <span class="spacer"></span>
    <a class="btn" href="/" target="_blank" rel="noopener">Site</a>
    <a class="btn" href="https://x.com/VectorBench" target="_blank" rel="noopener">@VectorBench</a>
    <button class="btn" id="notify" type="button" hidden title="Each reply draft Grok Bot holds is sent to this device; tap it to post">Notify this device</button>
    <button class="btn" id="refresh" type="button">Refresh</button>
  </header>

  <nav class="needs" id="needs" aria-label="What needs you" aria-live="polite"></nav>

  <h2 id="todo">To-do</h2>
  <div id="desk"></div>

  <h2 id="posts">Grok Bot on X</h2>
  <div class="tabs" id="tabs"></div>
  <div class="queue" id="queue"></div>

  <h2 id="site">The site</h2>
  <div class="cards" id="cards"></div>
</div>
<div id="toast" role="status"></div>
<div id="tip" role="tooltip" hidden></div>
<script>
(function () {
  'use strict';
  var weightedLength = ${weightedLength.toString()};
  var intentUrl = ${intentUrl.toString()};
  var state = { data: null, tab: 'held', busy: {} };
  var REPLY_MS = 6 * 3600000; // a held reply nobody sent is dropped after 6 hours (worker/bot.js)
  var $ = function (id) { return document.getElementById(id); };

  function el(tag, attrs) {
    var node = document.createElement(tag);
    for (var key in attrs || {}) {
      var value = attrs[key];
      if (value == null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.slice(0, 2) === 'on') node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child == null || child === false) continue;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  // append() would write the word "null" for a missing child.
  function put(parent) {
    for (var i = 1; i < arguments.length; i++) if (arguments[i] != null && arguments[i] !== false) parent.append(arguments[i]);
  }

  var toastTimer;
  function toast(message) {
    $('toast').textContent = message;
    $('toast').classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { $('toast').classList.remove('on'); }, 3200);
  }

  function api(method, path, body, raw) {
    var init = { method: method, headers: {}, credentials: 'same-origin' };
    if (raw) { init.body = raw; init.headers['Content-Type'] = raw.type; }
    else if (body) { init.body = JSON.stringify(body); init.headers['Content-Type'] = 'application/json'; }
    return fetch('/api/dash' + path, init).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (response.status === 404 && path === '/overview') { location.reload(); }
        if (!response.ok && !data.post) throw new Error(data.error || ('That didn’t work (' + response.status + ').'));
        return data;
      });
    });
  }

  var n = function (value) { return value == null ? '–' : Number(value).toLocaleString('en-US'); };
  function ago(iso) {
    if (!iso) return '';
    var s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 90) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  }

  /* Tooltips -------------------------------------------------------------- */

  // One floating box, filled on hover or focus by the element's own builder.
  var tipBox = $('tip'), tipFor = null;
  function placeTip(node) {
    var r = node.getBoundingClientRect(), w = tipBox.offsetWidth, h = tipBox.offsetHeight;
    var left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
    var top = r.bottom + 8;
    if (top + h > window.innerHeight - 8 && r.top - h - 8 > 8) top = r.top - h - 8;
    tipBox.style.left = Math.max(8, left) + 'px';
    tipBox.style.top = Math.max(8, top) + 'px';
  }
  function hideTip() { tipBox.hidden = true; tipFor = null; }
  function tip(node, build) {
    if (!node) return node;
    node.classList.add('tipped');
    if (!/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(node.tagName) && !node.hasAttribute('tabindex')) node.setAttribute('tabindex', '0');
    var show = function () {
      var content = build();
      if (!content) return;
      tipFor = node;
      tipBox.replaceChildren(content);
      tipBox.hidden = false;
      placeTip(node);
      tipBox.querySelectorAll('img').forEach(function (img) { img.addEventListener('load', function () { if (tipFor === node) placeTip(node); }); });
    };
    node.addEventListener('mouseenter', show);
    node.addEventListener('focus', show);
    node.addEventListener('mouseleave', hideTip);
    node.addEventListener('blur', hideTip);
    return node;
  }
  window.addEventListener('scroll', hideTip, { passive: true });
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape') hideTip(); });

  // Tip content: a heading, then rows ([label, value]), strings (as notes) or nodes.
  function tipBody(title) {
    var box = el('div', {}, title ? el('b', { text: title }) : null);
    for (var i = 1; i < arguments.length; i++) {
      var part = arguments[i];
      if (part == null || part === false) continue;
      if (Array.isArray(part)) box.append(row(part[0], part[1]));
      else if (typeof part === 'string') box.append(el('p', { text: part }));
      else box.append(part);
    }
    return box;
  }
  function stamp(iso) {
    if (!iso) return '–';
    return new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  }
  function dayName(day) { return new Date(day + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }); }
  var asOf = function () { return 'As of ' + stamp(state.data.at) + ' (' + ago(state.data.at) + ')'; };
  var clip = function (text, max) { text = String(text || ''); return text.length > max ? text.slice(0, max - 1) + '…' : text; };
  var drawingUrl = function (id) { return '/api/dash/drawings/' + encodeURIComponent(id); };
  var credit = function (d) { return d.partner ? 'partner ' + d.partner + (d.partner_handle ? ' (@' + d.partner_handle + ')' : '') : d.credit_handle ? (d.credit_platform === 'discord' ? 'Discord ' : '@') + d.credit_handle : 'no credit given'; };

  /* The site's cards ------------------------------------------------------ */

  // Bars show their day on hover; they aren't focus stops (the card's rows carry the same numbers).
  function spark(series, describe) {
    if (!series) return null;
    var max = Math.max.apply(null, series.map(function (p) { return p.n; }).concat([1]));
    var box = el('div', { class: 'spark', role: 'img', 'aria-label': 'The last 14 days' });
    series.forEach(function (p, i) {
      var bar = el('i', { style: 'height:' + Math.max(2, Math.round((p.n / max) * 100)) + '%' });
      bar.addEventListener('mouseenter', function () { tipFor = bar; tipBox.replaceChildren(describe(p, i)); tipBox.hidden = false; placeTip(bar); });
      bar.addEventListener('mouseleave', hideTip);
      box.append(bar);
    });
    return box;
  }
  function card(title) {
    var node = el('section', { class: 'card' }, el('h3', { text: title }));
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) node.append(arguments[i]);
    return node;
  }
  var row = function (label, value, flag) { return el('div', { class: 'row' + (flag ? ' flag' : '') }, el('span', { text: label }), el('span', { text: value })); };
  var sum = function (series, days) { return series ? series.slice(-days).reduce(function (t, p) { return t + p.n; }, 0) : null; };
  function rows(list, make) { var box = el('div'); (list || []).forEach(function (item) { box.append(make(item)); }); return box; }

  function votesCard(site, c) {
    var voters = site.voters || [];
    var perVoter = c.voters_day ? Math.round(c.votes_day / c.voters_day) : null;
    return card('Votes',
      tip(el('div', { class: 'big', text: n(c.votes) }), function () {
        return tipBody('Counted votes', asOf(), ['All votes cast', n(c.votes_all)], ['Counted in the ratings', n(c.votes)], ['Last vote', site.lastVote ? stamp(site.lastVote) + ' · ' + ago(site.lastVote) : '–']);
      }),
      tip(row('Last 24 hours', n(c.votes_day) + ' from ' + n(c.voters_day) + ' voters'), function () {
        return tipBody('Last 24 hours', 'Since ' + stamp(new Date(new Date(state.data.at).getTime() - 86400000).toISOString()) + '.', ['Votes', n(c.votes_day)], ['Voters', n(c.voters_day)], ['Votes per voter', perVoter == null ? '–' : n(perVoter)]);
      }),
      tip(row('Voters, all time', n(c.voters)), function () {
        return tipBody('Voters, all time', 'Distinct voters since launch, counted by browser.', ['Votes per voter', c.voters ? n(Math.round(c.votes_all / c.voters)) : '–']);
      }),
      tip(row('Left out of the ratings', n(c.votes_all - c.votes)), function () {
        return tipBody('Left out', 'Votes the audit flagged as scripted or repeated. They stay in the database but not in the fit.', 'npm run arena -- void / unvoid');
      }),
      site.votingPaused ? row('Voting', 'PAUSED', true) : null,
      spark(site.votes, function (p, i) { return tipBody(dayName(p.day), ['Votes', n(p.n)], ['Voters', voters[i] ? n(voters[i].n) : '–'], i === 13 ? 'Today so far (UTC).' : null); }));
  }

  function viewsCard(site) {
    var today = sum(site.views, 1);
    return card('Page views',
      tip(el('div', { class: 'big', text: n(today) }), function () {
        var midnight = new Date(); midnight.setUTCHours(0, 0, 0, 0);
        return tipBody('Page views today', asOf(), 'The UTC day began ' + stamp(midnight.toISOString()) + ' your time.', ['Yesterday', site.views ? n(site.views[12].n) : '–']);
      }),
      row('Today (UTC)', n(today)),
      tip(row('Last 7 days', n(sum(site.views, 7))), function () {
        if (!(site.pages || []).length) return tipBody('Pages, last 7 days', 'No views yet.');
        return tipBody.apply(null, ['Pages, last 7 days'].concat(site.pages.map(function (p) { return [p.path, n(p.views)]; })));
      }),
      spark(site.views, function (p, i) { return tipBody(dayName(p.day), ['Views', n(p.n)], i === 13 ? 'Today so far (UTC).' : null); }));
  }

  function shots(list) {
    var grid = el('div', { class: 'shots' });
    list.slice(0, 9).forEach(function (d) { grid.append(el('figure', {}, el('img', { src: drawingUrl(d.id), alt: '' }), el('figcaption', { text: clip(d.model || '?', 22) }))); });
    return grid;
  }

  function waitingCard(site, c) {
    var pend = site.pending || [], apps = site.applications || [];
    var submitted = pend.filter(function (d) { return !d.partner_id; }), partnered = pend.filter(function (d) { return d.partner_id; });
    var waiting = (c.pending_submissions || 0) + (c.pending_partner_drawings || 0) + (c.pending_partners || 0);
    var group = function (label, list, count, what) {
      return tip(row(label, n(count), count > 0), function () {
        if (!list.length) return tipBody(label, 'Nothing waiting. ' + asOf() + '.');
        return tipBody(label, n(count) + ' waiting; the oldest came in ' + ago(list[0].created_at) + '.', shots(list), list.length > 9 ? '…and ' + n(list.length - 9) + ' more.' : null, what);
      });
    };
    var items = el('div', { class: pend.length || apps.length ? 'sub' : '' });
    pend.slice(0, 6).forEach(function (d) {
      items.append(tip(row(clip((d.model || '?') + ' · ' + d.prompt, 42), ago(d.created_at)), function () {
        return tipBody(d.model || 'Unnamed model', clip(d.prompt, 140), el('img', { class: 'shot', src: drawingUrl(d.id), alt: '' }),
          ['From', credit(d)], d.effort ? ['Effort', d.effort] : null, d.post_url ? ['X post', 'yes'] : null, ['Came in', stamp(d.created_at)]);
      }));
    });
    if (pend.length > 6) items.append(el('div', { class: 'note', text: '…and ' + n(pend.length - 6) + ' more drawings' }));
    apps.forEach(function (a) {
      items.append(tip(row('Application: ' + (a.name || a.credit_handle), ago(a.created_at)), function () {
        return tipBody('Partner application', ['Name', a.name || '–'], ['Credit', (a.credit_platform === 'discord' ? 'Discord ' : '@') + a.credit_handle], ['Signed in with', a.provider], clip(a.setup, 300), a.links ? 'Links: ' + clip(a.links, 200) : null, ['Applied', stamp(a.created_at)]);
      }));
    });
    return card('Waiting for you',
      tip(el('div', { class: 'big' + (waiting ? ' flag' : ''), text: n(waiting) }), function () { return tipBody('Waiting for you', asOf(), waiting ? 'Hover a line for the drawings.' : 'Nothing to review.'); }),
      group('Submitted drawings', submitted, c.pending_submissions, 'npm run arena -- pending'),
      group('Partners’ drawings', partnered, c.pending_partner_drawings, 'npm run partners -- pending'),
      tip(row('Partner applications', n(c.pending_partners), c.pending_partners > 0), function () {
        if (!apps.length) return tipBody('Partner applications', 'None waiting. ' + asOf() + '.');
        return tipBody.apply(null, ['Partner applications'].concat(apps.map(function (a) { return [a.name || a.credit_handle, ago(a.created_at)]; })).concat(['npm run partners']));
      }),
      items.childNodes.length ? items : null,
      el('div', { class: 'note' }, el('code', { text: 'npm run arena -- pending · partners · partners pending' })));
  }

  function boardCard(site, c) {
    var board = site.board || [];
    return card('Leaderboard', board.length
      ? rows(board, function (m) {
          return tip(row(m.rank + '. ' + m.name, Math.round(m.rating) + ' ±' + Math.round((m.high - m.low) / 2)), function () {
            var games = (m.wins || 0) + (m.losses || 0) + (m.ties || 0);
            return tipBody(m.name, m.provider ? ['Lab', m.provider] : null, ['Rating', Math.round(m.rating)], ['95% interval', Math.round(m.low) + ' – ' + Math.round(m.high)],
              ['Votes', n(m.votes)], ['Won · lost · tied', n(m.wins) + ' · ' + n(m.losses) + ' · ' + n(m.ties)], ['Win rate', games ? Math.round((100 * m.wins) / games) + '%' : '–'], ['Drawings live', n(m.live)]);
          });
        })
      : el('div', { class: 'muted', text: 'No ratings yet.' }),
      tip(el('div', { class: 'note', text: 'Fitted ' + (ago(c.fitted) || 'never') }), function () { return tipBody('Ratings fitted', stamp(c.fitted), 'Bradley–Terry over the counted votes.'); }));
  }

  function arenaCard(site, c) {
    var models = site.models || [];
    return card('The arena',
      tip(row('Models', n(c.models)), function () { return tipBody.apply(null, ['Models in the arena'].concat(models.map(function (m) { return [m.name, m.provider || '']; }))); }),
      tip(row('Prompts', n(c.prompts)), function () {
        var list = el('div');
        (site.prompts || []).slice(0, 24).forEach(function (p) { list.append(el('p', { text: '· ' + clip(p.text, 70) })); });
        return tipBody('Prompts, newest first', list);
      }),
      tip(row('Drawings live', n(c.live)), function () {
        return tipBody.apply(null, ['Live drawings per model'].concat(models.map(function (m) { return [m.name, n(m.live) + (m.newest ? ' · newest ' + ago(m.newest) : '')]; })));
      }),
      tip(row('Partners', n(c.partners)), function () {
        if (!(site.partners || []).length) return tipBody('Partners', 'None approved yet.');
        return tipBody.apply(null, ['Partners'].concat(site.partners.map(function (p) { return [p.name, p.last_used_at ? 'key used ' + ago(p.last_used_at) : 'key not used yet']; })));
      }));
  }

  function referrersCard(site) {
    var landings = site.landings || [];
    return card('Where visitors came from', (site.referrers || []).length
      ? rows(site.referrers, function (r) {
          return tip(row(r.referrer, n(r.views)), function () {
            var mine = landings.filter(function (l) { return l.referrer === r.referrer; });
            var first = mine.reduce(function (d, l) { return !d || l.first < d ? l.first : d; }, null), last = mine.reduce(function (d, l) { return !d || l.last > d ? l.last : d; }, null);
            return tipBody.apply(null, [r.referrer, first ? 'Seen ' + (first === last ? dayName(first) : dayName(first) + ' to ' + dayName(last)) + '. Landed on:' : null]
              .concat(mine.slice(0, 8).map(function (l) { return [l.path, n(l.views)]; })));
          });
        })
      : el('div', { class: 'muted', text: 'Nothing in the last 7 days.' }),
      el('div', { class: 'note', text: 'Last 7 days' }));
  }

  function xCard(x) {
    var sent = state.data.posts.filter(function (p) { return p.status === 'sent'; });
    return card('X',
      el('div', { class: 'big', text: n(x.sentThisWeek) }),
      tip(row('Posts sent, last 7 days', n(x.sentThisWeek)), function () {
        if (!sent.length) return tipBody('Sent', 'Nothing sent in the last 14 days.');
        return tipBody.apply(null, ['Sent lately'].concat(sent.slice(0, 6).map(function (p) { return [clip(p.text, 46), ago(p.sent_at)]; })));
      }),
      tip(row('Grok Bot, today (UTC)', n(x.grokToday) + ' posts · ' + n(x.repostsToday) + ' reposts'), function () { return tipBody('Grok Bot today', 'It posts on its own, up to 8 a UTC day, 2 of them with a link, and reposts up to 4 (worker/bot.js).'); }),
      tip(row('Grok Bot’s key', x.bot ? 'set' : 'not set', !x.bot), function () { return tipBody('Grok Bot', x.bot ? 'It reaches the site through /mcp with the BOT_TOKEN secret. Its instructions and routines: outreach/grok-bot/.' : 'Set BOT_TOKEN on the Worker and give it to the bot’s vectorbench connector.'); }),
      tip(row('Posting to X', x.api ? 'on' : 'off: keys not set', !x.api), function () {
        return x.api ? tipBody('Posting', 'Through the X API as @' + x.handle + '.')
          : tipBody('Turn on posting', 'Set the X app’s four keys:', el('code', { text: 'npx wrangler secret put X_API_KEY · X_API_SECRET · X_ACCESS_TOKEN · X_ACCESS_SECRET' }));
      }));
  }

  /* Credits outreach ------------------------------------------------------ */

  var STATUSES = [['todo', 'To do'], ['sent', 'Sent'], ['replied', 'Replied'], ['talking', 'Talking'], ['granted', 'Granted'], ['declined', 'Declined'], ['parked', 'Parked']];
  // The line at the head of each party: how far its rows have got.
  var FUNNEL = [['todo', 'to do'], ['sent', 'sent'], ['replied', 'replied'], ['talking', 'talking'], ['granted', 'granted'], ['declined', 'declined']];
  var CHANNEL = { email: 'Email', x: 'X', linkedin: 'LinkedIn', form: 'Form', program: 'Program' };
  // A Claude Code session on a row (scripts/todo.mjs), shown as the Claude app shows one.
  var AGENT = { working: 'In progress', approval: 'Awaiting approval', question: 'Claude asks' };
  var needsMe = function (o) { return o.agent === 'approval' || o.agent === 'question'; };
  // A LinkedIn note still to send is the owner's own: he sends it himself, with the text from here.
  var mine = function (o) { return o.channel === 'linkedin' && o.status === 'todo'; };
  var today = function () { return new Date().toISOString().slice(0, 10); };

  // The numbers the drafts quote, as they stand now: paste them over the old ones before sending.
  function pitchNumbers() {
    var d = state.data, site = d.site, c = site.counts || {};
    var lead = (site.board || [])[0];
    var refs = (site.referrers || []).slice(0, 5).map(function (r) { return r.referrer.replace(/^l\./, '').replace(/^t\.co$/, 'X'); });
    return 'VectorBench (vectorbench.ai), as of ' + new Date(d.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) + ': ' +
      n(c.votes) + ' counted votes from ' + n(c.voters) + ' voters, across ' + n(c.live) + ' live drawings by ' + n(c.models) + ' models on ' + n(c.prompts) + ' prompts. ' +
      'Last 24 hours: ' + n(c.votes_day) + ' votes from ' + n(c.voters_day) + ' voters. ' +
      n(sum(site.views, 7)) + ' page views in the last 7 days' + (refs.length ? ', arriving from ' + refs.join(', ') : '') + ', with no paid promotion. ' +
      n(c.votes_all - c.votes) + ' votes taken out by the scripted-voting audit.' +
      (lead ? ' Leading now: ' + lead.name + ' (' + Math.round(lead.rating) + ').' : '');
  }

  var closed = function (o) { return o.status === 'granted' || o.status === 'declined' || o.status === 'parked'; };
  var out = function (o) { return o.status === 'sent' || o.status === 'replied' || o.status === 'talking'; };
  var overdue = function (o) { return !!o.due && o.due <= today() && (o.status === 'todo' || out(o)); };
  var plural = function (count, one, many) { return count === 1 ? one : many; };
  var unique = function (list) { return list.filter(function (v, i) { return v != null && v !== '' && list.indexOf(v) === i; }); };

  // Out and waiting, not yet at its check-in date, and no session on it: nothing to do until that date,
  // when overdue() brings it back to the list and to the "Needs you" line.
  var setAside = function (o) { return out(o) && !overdue(o) && !o.agent; };
  var rank = function (o) { return needsMe(o) ? 0 : mine(o) ? 1 : overdue(o) ? 2 : o.agent === 'working' ? 3 : o.status === 'todo' ? 4 : 5; };
  var byRank = function (a, b) { return rank(a) - rank(b) || (a.due || '9999').localeCompare(b.due || '9999') || a.sort - b.sort; };
  // Which folds are open, so the minute's refresh doesn't shut one being read.
  var folds = {};
  function fold(key, summary, nodes) {
    var node = el('details', { class: 'closed', open: !!folds[key], ontoggle: function () { folds[key] = node.open; } }, el('summary', { text: summary }));
    nodes.forEach(function (child) { node.append(child); });
    return node;
  }

  // One party (a lab, a sponsor, the owner's own): a funnel of where its rows stand, then a line per
  // person and channel, what needs the owner first. What's out waiting folds away until its check-in
  // date, and what's closed folds away for good (shown flat inside the fold of closed parties).
  function partyBlock(lab, list, flat) {
    var open = list.filter(function (o) { return !closed(o) && !setAside(o); }).sort(byRank);
    var aside = list.filter(setAside).sort(byRank);
    var shut = list.filter(closed).sort(function (a, b) { return a.sort - b.sort; });
    var count = function (status) { return list.filter(function (o) { return o.status === status; }).length; };
    var waves = unique(list.map(function (o) { return o.wave; })).sort();
    var funnel = el('div', { class: 'funnel' });
    FUNNEL.forEach(function (f) { var c = count(f[0]); funnel.append(el('span', { class: c ? null : 'zero' }, el('b', { text: n(c) }), f[1])); });
    if (count('parked')) funnel.append(el('span', { class: 'zero' }, el('b', { text: n(count('parked')) }), 'parked'));
    var name = tip(el('h3', {}, lab, waves.length ? el('span', { class: 'wave', text: 'Wave ' + waves.join(', ') }) : null), function () {
      var last = list.map(function (o) { return o.touch_at; }).filter(Boolean).sort().pop();
      return tipBody(lab, ['People', n(unique(list.map(function (o) { return o.person; })).length)], ['Channels', unique(list.map(function (o) { return CHANNEL[o.channel]; })).join(', ') || '–'],
        ['Touches', n(list.reduce(function (t, o) { return t + (o.touches || 0); }, 0))], last ? ['Last touch', stamp(last)] : null,
        'Rows: npm run todo. A touch: npm run todo -- touch <id> out|in "what". Replies by email: npm run todo -- sync.');
    });
    var node = el('div', { class: 'party' }, el('div', { class: 'party-head' }, name, funnel));
    open.forEach(function (o) { node.append(askRow(o)); });
    if (aside.length) {
      var next = aside.map(function (o) { return o.due; }).filter(Boolean).sort()[0];
      node.append(fold('aside:' + lab, 'Waiting on a reply, set aside until a check-in (' + aside.length + ')' + (next ? ' · next ' + dayName(next) : ''), aside.map(askRow)));
    }
    if (shut.length) {
      if (flat) shut.forEach(function (o) { node.append(askRow(o)); });
      else node.append(fold('shut:' + lab, 'Granted, declined or parked (' + shut.length + ')', shut.map(askRow)));
    }
    return node;
  }

  // The to-do, by party: the parties with something on first, ordered by what needs the owner soonest; the
  // parties where everything is granted, declined or parked fold away together at the end.
  function todoPanel() {
    var list = state.data.outreach;
    if (!list) return null;
    var labs = [], byLab = {};
    list.forEach(function (o) { if (!byLab[o.lab]) { byLab[o.lab] = []; labs.push(o.lab); } byLab[o.lab].push(o); });
    var active = labs.filter(function (lab) { return byLab[lab].some(function (o) { return !closed(o); }); });
    var done = labs.filter(function (lab) { return active.indexOf(lab) < 0; });
    var first = function (lab) { return Math.min.apply(null, byLab[lab].filter(function (o) { return !closed(o) && !setAside(o); }).map(rank).concat([9])); };
    var order = function (lab) { return Math.min.apply(null, byLab[lab].map(function (o) { return o.sort; })); };
    active.sort(function (a, b) { return first(a) - first(b) || order(a) - order(b); });
    var todo = list.filter(function (o) { return o.status === 'todo'; }).length;
    var waiting = list.filter(out).length;
    var node = el('section', { class: 'desk', 'aria-labelledby': 'todo' },
      el('div', { class: 'desk-head' },
        tip(el('span', {}, el('b', { text: n(todo) + ' to do' }), ', ' + n(waiting) + ' waiting on a reply'), function () {
          var counts = STATUSES.map(function (s) { return [s[1], n(list.filter(function (o) { return o.status === s[0]; }).length)]; });
          return tipBody.apply(null, ['Where everything stands'].concat(counts).concat([
            ['Sessions working', n(list.filter(function (o) { return o.agent === 'working'; }).length)], ['Waiting for you', n(list.filter(needsMe).length)],
            'Drafts: outreach/labs/ and outreach/sponsors/. A Claude Code session on a row reports here with npm run todo.']));
        }),
        el('span', { class: 'spacer' }),
        tip(el('button', { class: 'btn small', type: 'button', onclick: function () {
          navigator.clipboard.writeText(pitchNumbers()).then(function () { toast('Copied the numbers as of now.'); }, function () { toast('The clipboard said no.'); });
        } }, 'Copy pitch numbers'), function () { return tipBody('The numbers, as of now', pitchNumbers(), 'Paste these over older numbers in a draft before it goes.'); })));
    if (!list.some(function (o) { return !closed(o) && !setAside(o); })) {
      node.append(el('div', { class: 'ask' }, el('div', { class: 'line', text: active.length ? 'Nothing to do until the next check-in.' : 'Nothing on the to-do.' })));
    }
    active.forEach(function (lab) { node.append(partyBlock(lab, byLab[lab])); });
    if (done.length) {
      var rows = done.reduce(function (t, lab) { return t + byLab[lab].length; }, 0);
      node.append(fold('shut', 'Granted, declined or parked: ' + done.length + ' ' + plural(done.length, 'party', 'parties') + ' (' + rows + ')', done.map(function (lab) { return partyBlock(lab, byLab[lab], true); })));
    }
    return node;
  }

  // The line at the top: every kind of thing waiting on the owner, each a jump to where it's dealt with.
  function renderNeeds() {
    var d = state.data, c = d.site.counts || {}, list = d.outreach || [];
    var drafts = d.posts.filter(function (p) { return inTab(p, 'held'); }).length;
    var review = (c.pending_submissions || 0) + (c.pending_partner_drawings || 0);
    var items = [
      [list.filter(needsMe).length, 'to approve or answer', 'to approve or answer', 'todo'],
      [list.filter(mine).length, 'LinkedIn note to send', 'LinkedIn notes to send', 'todo'],
      [list.filter(overdue).length, 'follow-up due', 'follow-ups due', 'todo'],
      [review, 'drawing to review', 'drawings to review', 'site'],
      [c.pending_partners || 0, 'partner application', 'partner applications', 'site'],
      [drafts, 'Grok Bot draft to approve', 'Grok Bot drafts to approve', 'posts'],
    ].filter(function (i) { return i[0] > 0; });
    var box = $('needs');
    box.replaceChildren(el('span', { class: 'lead' + (items.length ? '' : ' clear'), text: items.length ? 'Needs you' : 'Nothing needs you right now.' }));
    items.forEach(function (i) {
      box.append(el('button', { class: 'jump', type: 'button', onclick: function () {
        var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        $(i[3]).scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
      } }, el('b', { text: n(i[0]) }), el('span', { text: plural(i[0], i[1], i[2]) })));
    });
  }

  var copy = function (text, done) {
    navigator.clipboard.writeText(text).then(function () { toast(done); }, function () { toast('The clipboard said no.'); });
  };

  function askRow(o) {
    var late = overdue(o);
    var save = function (change) {
      api('POST', '/outreach/' + o.id, change).then(function (data) {
        var at = state.data.outreach.findIndex(function (x) { return x.id === o.id; });
        state.data.outreach[at] = data.outreach;
        renderCards();
        toast('Saved.');
      }).catch(function (error) { toast(error.message); });
    };
    var who = o.person ? o.person + (o.channel ? ' (' + (CHANNEL[o.channel] || o.channel) + ')' : '') : o.lab;
    var select = el('select', { 'aria-label': 'Where the row for ' + who + ' stands', onchange: function (event) { save({ status: event.target.value }); } });
    STATUSES.forEach(function (s) { select.append(el('option', { value: s[0], selected: o.status === s[0] }, s[1])); });
    // A person's row is named for them, with their role and the channel; an older row, for its ask.
    var label = o.person || o.title;
    var small = o.person ? unique([o.role, (CHANNEL[o.channel] || o.channel || '') + (o.channel === 'x' && o.address ? ' ' + o.address : '')]).join(' · ') : (CHANNEL[o.channel] || '');
    var name = tip(el('span', { class: 'name' }, o.url ? el('a', { href: o.url, target: '_blank', rel: 'noopener noreferrer', text: label }) : el('span', { text: label }), ' ', el('small', { text: small })), function () {
      return tipBody(o.lab + ': ' + o.title, o.person ? ['Person', o.person] : null, o.role ? ['Role', o.role] : null, o.channel ? ['Channel', CHANNEL[o.channel] || o.channel] : null,
        o.address ? ['Address', o.address] : null, o.wave ? ['Wave', String(o.wave)] : null,
        o.ask && !o.person ? ['Asks for', o.ask] : null, !closed(o) && o.next ? 'Next: ' + o.next : null,
        o.file ? el('p', {}, 'Draft: ', el('code', { text: o.file })) : o.person ? null : el('p', { text: 'No draft yet.' }),
        o.sent_at ? ['Sent', stamp(o.sent_at)] : null, o.due ? ['Due', dayName(o.due)] : null, o.touches ? ['Touches', n(o.touches)] : null,
        o.note ? 'Note: ' + o.note : null, ['Updated', ago(o.updated_at)], el('p', {}, el('code', { text: o.id })));
    });
    var agent = o.agent && AGENT[o.agent] ? tip(el('span', { class: 'agent ' + o.agent, text: AGENT[o.agent] }), function () {
      return tipBody(AGENT[o.agent], ['Session', o.agent_session || 'not named'], o.agent_at ? ['Since', ago(o.agent_at)] : null, o.agent_ask ? o.agent_ask : null,
        needsMe(o) ? 'Answer in that session in the Claude app.' : 'A Claude Code session is working on this.');
    }) : null;
    var yours = mine(o) ? tip(el('span', { class: 'agent yours', text: 'Yours to send' }), function () {
      return tipBody('Yours to send', 'LinkedIn notes go from your own account. Copy the note, send it on LinkedIn, then Mark sent.');
    }) : null;
    var follow = out(o) && o.due ? 'follow up ' + dayName(o.due) : '';
    var line = needsMe(o) && o.agent_ask ? null
      : o.status === 'todo' ? (o.due ? 'Due ' + dayName(o.due) + ' · ' : '') + clip(o.next, 110)
      : o.touch_at ? (follow ? follow.charAt(0).toUpperCase() + follow.slice(1) : o.note ? clip(o.note, 140) : '')
      : o.status === 'sent' || o.status === 'replied' ? (o.status === 'sent' ? 'Sent ' + ago(o.sent_at) : 'Replied') + (o.due ? ', follow up ' + dayName(o.due) : '') + (o.status === 'replied' && o.note ? '. ' + clip(o.note, 140) : '')
      : o.status === 'talking' ? 'In conversation' + (o.due ? ', follow up ' + dayName(o.due) : '') + (o.note ? '. ' + clip(o.note, 140) : '')
      : o.note || '';
    // The last message out or in, when there is one: direction, date and what it was.
    var touched = o.touch_at ? el('div', { class: 'line' }, el('span', { class: 'dir ' + o.touch_direction, text: o.touch_direction === 'in' ? 'In' : 'Out' }),
      dayName(o.touch_at.slice(0, 10)) + ': ' + clip(o.touch_summary, 110) + (o.touches > 1 ? ' (' + o.touches + ' touches)' : '')) : null;
    var editor = null;
    var editBtn = el('button', { class: 'btn small', type: 'button', 'aria-expanded': 'false', onclick: function () {
      if (editor) { editor.remove(); editor = null; editBtn.setAttribute('aria-expanded', 'false'); return; }
      var note = el('input', { type: 'text', value: o.note || '', placeholder: 'Who it went to, what they said', 'aria-label': 'Note' });
      var date = el('input', { type: 'date', value: o.due || '', 'aria-label': 'Due or follow-up date' });
      editor = el('div', { class: 'edit' }, note, date, el('button', { class: 'btn small primary', type: 'button', onclick: function () { save({ note: note.value, due: date.value || null }); } }, 'Save'));
      wrap.append(editor);
      editBtn.setAttribute('aria-expanded', 'true');
      note.focus();
    } }, 'Note');
    // The owner's own LinkedIn note: the text to paste, the profile, and a way to say it went.
    var draft = mine(o) ? el('div', { class: 'draft' },
      o.ask ? el('p', { text: o.ask }) : o.file ? el('p', {}, 'The note is in ', el('code', { text: o.file })) : el('p', { class: 'muted', text: 'No note drafted yet.' }),
      el('div', { class: 'actions' },
        o.ask ? el('button', { class: 'btn small primary', type: 'button', onclick: function () { copy(o.ask, 'Copied the note.'); } }, 'Copy note')
          : o.file ? el('button', { class: 'btn small', type: 'button', onclick: function () { copy(o.file, 'Copied the path.'); } }, 'Copy path') : null,
        o.url ? el('a', { class: 'btn small', href: o.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open on LinkedIn') : null,
        el('button', { class: 'btn small', type: 'button', onclick: function () { save({ status: 'sent' }); } }, 'Mark sent'))) : null;
    var wrap = el('div', { class: 'ask' + (needsMe(o) || mine(o) ? ' need' : o.agent === 'working' ? ' working' : late ? ' overdue' : '') },
      el('div', { class: 'top' }, name, agent, yours, select, editBtn),
      needsMe(o) && o.agent_ask ? el('div', { class: 'line need' }, el('b', { text: (o.agent === 'question' ? 'Asks' : 'To approve') + (o.agent_session ? ' in ' + o.agent_session : '') + ': ' }), clip(o.agent_ask, 220)) : null,
      touched,
      line ? el('div', { class: 'line' + (late ? ' flag' : ''), text: (late ? 'Overdue. ' : '') + line }) : null,
      draft);
    return wrap;
  }

  function renderCards() {
    hideTip();
    var site = state.data.site, c = site.counts || {}, x = state.data.x;
    $('desk').replaceChildren();
    put($('desk'), todoPanel());
    $('cards').replaceChildren();
    put($('cards'), votesCard(site, c), viewsCard(site), waitingCard(site, c), boardCard(site, c), arenaCard(site, c), referrersCard(site), xCard(x));
    renderNeeds();
  }

  /* Grok Bot on X ---------------------------------------------------------- */

  // Held: what Grok Bot drafted and the server kept back for the owner (a reply, or a
  // post naming an account outside the labs). Everything else it posts itself.
  var TABS = [['held', 'To approve'], ['sent', 'Sent'], ['failed', 'Failed'], ['dismissed', 'Dismissed']];
  var held = function (post) { return post.author === 'grok' && !!post.source_text && (post.status === 'draft' || post.status === 'sending' || post.status === 'failed'); };
  var inTab = function (post, tab) { return tab === 'held' ? held(post) : tab === 'failed' ? post.status === 'failed' && !held(post) : post.status === tab; };
  var isXPost = function (url) { return /^https:\/\/(x|twitter)\.com\/[^/]+\/status\/\d+/.test(url || ''); };

  function renderTabs() {
    var tabs = $('tabs');
    tabs.replaceChildren();
    TABS.forEach(function (t) {
      var count = state.data.posts.filter(function (p) { return inTab(p, t[0]); }).length;
      if (t[0] === 'failed' && !count && state.tab !== 'failed') return;
      tabs.append(el('button', { class: 'btn tab', type: 'button', 'aria-pressed': String(state.tab === t[0]), onclick: function () { state.tab = t[0]; renderPosts(); } }, t[1] + ' ' + count));
    });
  }

  function replacePost(post) {
    var posts = state.data.posts, at = posts.findIndex(function (p) { return p.id === post.id; });
    if (at < 0) posts.unshift(post); else posts[at] = post;
  }

  function renderPosts() {
    renderTabs();
    renderNeeds();
    var queue = $('queue');
    var shown = state.data.posts.filter(function (p) { return inTab(p, state.tab); });
    queue.replaceChildren();
    if (state.data.postsFailed) {
      queue.append(el('div', { class: 'empty', text: 'Grok Bot\u2019s posts didn\u2019t load: the server\u2019s query failed (the Worker log says why). Drafts may be waiting; refresh to try again.' }));
      return;
    }
    if (!shown.length) {
      queue.append(el('div', { class: 'empty', text: state.tab === 'held' ? 'Nothing to approve. Grok Bot posts and reposts on its own; its replies and quotes wait here for you to post on X.' : 'Nothing here.' }));
      return;
    }
    shown.forEach(function (post) { queue.append(postCard(post)); });
    queue.querySelectorAll('textarea').forEach(grow);
  }

  function grow(box) { box.style.height = 'auto'; box.style.height = box.scrollHeight + 'px'; }

  function postCard(post) {
    var x = state.data.x;
    var editable = post.status === 'draft' || post.status === 'failed';
    var node = el('article', { class: 'post', 'data-post': post.id });
    var left = post.reply_to && post.status === 'draft' ? REPLY_MS - (Date.now() - new Date(post.created_at).getTime()) : null;

    node.append(el('div', { class: 'meta' },
      held(post) ? (post.reply_to ? null : el('span', { class: 'badge held', text: post.quote ? 'Quote' : 'Held' }))
        : el('span', { class: 'badge', text: post.source === 'repost' ? 'Repost' : post.author === 'grok' ? (post.status === 'sent' && !post.x_id ? 'Posted by hand' : 'Grok Bot') : 'Owner' }),
      post.status === 'failed' ? el('span', { class: 'badge failed', text: 'Failed' }) : null,
      post.status === 'sending' ? el('span', { class: 'badge', text: 'Sending…' }) : null,
      el('span', { text: post.status === 'sent' ? 'sent ' + ago(post.sent_at) : ago(post.created_at) }),
      left != null ? el('span', { class: left < 3600000 ? 'flag' : '', text: left > 0 ? 'dropped in ' + Math.max(1, Math.round(left / 60000)) + ' min' : 'about to be dropped' }) : null,
      post.opened_at && post.status === 'draft' ? el('span', { text: 'opened on X ' + ago(post.opened_at) }) : null
    ));
    if (held(post) && post.source_text && !post.reply_to) node.append(el('div', { class: 'under', text: post.source_text.replace(/^Grok Bot held this for you: /, 'Held: ') }));
    if (post.source_url && isXPost(post.source_url)) {
      // The post being answered, as X's embed gave it when the draft was held, so it can be judged here.
      var who = post.under_text ? post.under_text.match(/^@(\w{1,15}) \(([^)]*)\): ([\s\S]*)$/) : null;
      node.append(el('div', { class: 'quoted' },
        el('div', { class: 'under' }, (post.reply_to ? 'Replying to ' : post.quote ? 'Quoting ' : 'About '),
          el('a', { href: post.source_url, target: '_blank', rel: 'noopener noreferrer', text: who ? who[2] + ' @' + who[1] : post.source_url })),
        who ? el('div', { class: 'said small', text: who[3] }) : post.under_text ? el('div', { class: 'said small', text: post.under_text }) : null));
    }

    var count = el('span', { class: 'count' });
    var saved = el('span', { text: '' });
    var sendBtn;
    function recount(text) {
      var length = weightedLength(text.trim());
      count.textContent = length + ' / ' + x.limit;
      count.classList.toggle('over', length > x.limit);
      if (sendBtn) sendBtn.disabled = !text.trim() || length > x.limit;
    }

    var saveTimer, saving = Promise.resolve();
    function save(box) {
      clearTimeout(saveTimer);
      if (!editable) return saving;
      var text = box.value;
      if (!text.trim() || text === post.text) return saving;
      saved.textContent = 'Saving…';
      saving = api('POST', '/posts/' + post.id, { text: text }).then(function (data) {
        post.text = data.post.text; replacePost(Object.assign(post, { updated_at: data.post.updated_at }));
        saved.textContent = 'Saved';
      }).catch(function (error) { saved.textContent = 'Not saved: ' + error.message; });
      return saving;
    }

    var thumbs = el('div', { class: 'thumbs' + (post.media.length === 1 ? ' one' : '') });
    post.media.forEach(function (m) {
      thumbs.append(el('div', { class: 'thumb' },
        el('img', { src: '/api/dash/media/' + m.id, alt: m.name, loading: 'lazy' }),
        editable ? el('button', { type: 'button', 'aria-label': 'Take ' + m.name + ' off the post', title: 'Take off the post', onclick: function () {
          api('POST', '/media/' + m.id + '/delete', {}).then(function (data) { replacePost(data.post); renderPosts(); }).catch(function (error) { toast(error.message); });
        } }, '×') : null));
    });

    var box = editable
      ? el('textarea', { rows: '3', 'aria-label': 'The post', spellcheck: 'true',
          oninput: function () { grow(box); recount(box.value); saved.textContent = ''; clearTimeout(saveTimer); saveTimer = setTimeout(function () { save(box); }, 900); },
          onblur: function () { save(box); } })
      : el('div', { class: 'said', text: post.text });
    if (editable) box.value = post.text;

    node.append(el('div', { class: 'embed' },
      el('div', { class: 'who' }, el('img', { src: '/icon-192.png', alt: '' }), el('div', {}, el('b', { text: 'VectorBench' }), el('small', { text: '@' + x.handle }))),
      box, thumbs,
      editable ? el('div', { class: 'foot' }, count, saved) : null
    ));
    recount(post.text);

    if (post.error) node.append(el('div', { class: 'error', text: post.error }));

    var actions = el('div', { class: 'actions' });
    node.append(actions);

    function setStatus(status) {
      api('POST', '/posts/' + post.id, { status: status }).then(function (data) { replacePost(data.post); renderPosts(); }).catch(function (error) { toast(error.message); });
    }
    if (post.status === 'sent') {
      var byHand = !post.x_id && post.source !== 'repost' && post.author === 'grok';
      put(actions, post.x_url ? el('a', { class: 'btn', href: post.x_url, target: '_blank', rel: 'noopener', text: post.source === 'repost' ? 'View the post' : 'View on X' }) : null,
        byHand ? el('button', { class: 'btn small', type: 'button', title: 'Recorded as sent by hand. Bring it back if it never went out.', onclick: function () { setStatus('draft'); } }, 'It didn’t go out') : null);
      return node;
    }
    if (post.status === 'dismissed') {
      var expired = post.reply_to && Date.now() - new Date(post.created_at).getTime() > REPLY_MS;
      put(actions, held(Object.assign({}, post, { status: 'draft' })) && !expired ? el('button', { class: 'btn', type: 'button', onclick: function () { setStatus('draft'); } }, 'Back to approve') : null);
      return node;
    }
    if (post.status === 'sending') {
      put(actions, el('span', { class: 'muted', text: 'Being sent. Refresh in a moment; if it stays like this, check the account before trying again.' }),
        el('button', { class: 'btn small', type: 'button', onclick: function () { markSent(); } }, 'It’s on X: paste the link'));
      return node;
    }
    // A post Grok Bot sent on its own that X refused: Grok knows and posts again if it's worth it.
    if (!held(post)) return node;

    function markSent() {
      if (node.querySelector('.inline')) return;
      var input = el('input', { type: 'url', placeholder: 'https://x.com/VectorBench/status/…', 'aria-label': 'The link to the post on X' });
      var go = function () {
        api('POST', '/posts/' + post.id + '/send', { x_url: input.value.trim() }).then(function (data) { replacePost(data.post); toast('Moved to Sent.'); renderPosts(); }).catch(function (error) { toast(error.message); });
      };
      input.addEventListener('keydown', function (event) { if (event.key === 'Enter') go(); });
      node.append(el('div', { class: 'inline' }, input, el('button', { class: 'btn small', type: 'button', onclick: go }, 'Record')));
      input.focus();
    }

    // Send asks once more in place: a post can't be taken back from here.
    var armed = false, armTimer;
    sendBtn = el('button', { class: 'btn primary', type: 'button', onclick: function () {
      if (!x.api) return toast('The X API keys aren’t set on the Worker.');
      if (!armed) {
        armed = true; sendBtn.textContent = 'Post to @' + x.handle + ' now?';
        armTimer = setTimeout(function () { armed = false; sendBtn.textContent = 'Send'; }, 5000);
        return;
      }
      clearTimeout(armTimer);
      sendBtn.disabled = true; sendBtn.textContent = 'Sending…';
      save(box).then(function () { return api('POST', '/posts/' + post.id + '/send', {}); }).then(function (data) {
        replacePost(data.post);
        toast(data.post.status === 'sent' ? 'Posted.' : (data.error || 'X refused it.'));
        renderPosts();
      }).catch(function (error) { toast(error.message); load(); });
    } }, 'Send');
    recount(box.value);

    // X's API on our plan refuses quotes, and replies to posts that don't mention us: those go through X's composer.
    var mentionsUs = /@vectorbench\b/i.test(post.under_text || '');
    var byHandOnly = post.quote || (post.reply_to && !mentionsUs);
    // Open on X: X's composer with the words filled in (a reply opens under their post). The words
    // go to the clipboard as well, in case X's app on a phone opens the composer empty. Opening
    // records nothing but that it was opened: Sent says it went out.
    var onX = el('a', { class: 'btn' + (byHandOnly ? ' primary' : ''), target: '_blank', rel: 'noopener', href: intentUrl(post),
      title: 'Opens X’s composer with the words filled in' + (post.reply_to ? ', as a reply' : post.quote ? ', quoting the post' : '') + ', and copies them. Press Post there, then Sent here.',
      onclick: function (event) {
        event.currentTarget.href = intentUrl(Object.assign({}, post, { text: box.value }));
        if (navigator.clipboard) navigator.clipboard.writeText(box.value.trim()).catch(function () {});
        save(box).then(function () { return api('POST', '/posts/' + post.id + '/opened', {}); })
          .then(function (data) { replacePost(data.post); })
          .catch(function () {});
        toast('Opened on X with the words filled in (also copied). Tap Sent here once it’s up.');
      } }, 'Open on X');
    // Sent: it went out by hand. Off the list, and counted.
    var sentBtn = el('button', { class: 'btn', type: 'button', title: 'Posted it on X? Records it as sent and takes it off this list.',
      onclick: function () {
        sentBtn.disabled = true;
        save(box).then(function () { return api('POST', '/posts/' + post.id + '/send', { by_hand: true }); })
          .then(function (data) { replacePost(data.post); toast('Recorded as sent. “It didn’t go out” under Sent brings it back.'); renderPosts(); })
          .catch(function (error) { sentBtn.disabled = false; toast(error.message); });
      } }, 'Sent');
    if (post.media.length && byHandOnly) node.append(el('div', { class: 'under', text: 'X’s composer can’t take the picture: attach it there by hand if it matters.' }));
    put(actions, onX, sentBtn, byHandOnly ? null : sendBtn, el('span', { class: 'spacer' }),
      el('button', { class: 'btn danger', type: 'button', onclick: function () { setStatus('dismissed'); } }, 'Dismiss'));
    return node;
  }

  /* Loading --------------------------------------------------------------- */

  function load(quiet) {
    // Never redraw over words being typed.
    if (quiet && document.activeElement && /^(TEXTAREA|INPUT|SELECT)$/.test(document.activeElement.tagName)) return;
    return api('GET', '/overview').then(function (data) {
      state.data = data;
      $('stamp').textContent = 'Updated ' + new Date(data.at).toLocaleTimeString();
      renderCards();
      renderPosts();
    }).catch(function (error) { $('stamp').textContent = error.message; });
  }

  /* Notifications on this device (worker/push.js) ------------------------ */

  function pushSetup() {
    var btn = $('notify');
    var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      // An iPhone only offers notifications to a page added to the Home Screen.
      if (/iPhone|iPad/.test(navigator.userAgent) && !standalone) {
        btn.hidden = false;
        btn.textContent = 'Alerts: add to Home Screen first';
        btn.addEventListener('click', function () { toast('Share, then Add to Home Screen. Open the desk from there and tap Notify.'); });
      }
      return;
    }
    var key = function (text) {
      var s = text.replace(/-/g, '+').replace(/_/g, '/');
      var bin = atob(s + '===='.slice(0, (4 - s.length % 4) % 4));
      return Uint8Array.from(bin, function (c) { return c.charCodeAt(0); });
    };
    var label = function (on) { btn.textContent = on ? 'Notifying this device ✓' : 'Notify this device'; btn.dataset.on = on ? '1' : ''; };
    btn.hidden = false;
    navigator.serviceWorker.register('/dash-sw.js').then(function (reg) {
      return reg.pushManager.getSubscription().then(function (sub) {
        label(Boolean(sub) && Notification.permission === 'granted');
        // Kept current on the server, in case the browser renewed it.
        if (sub && Notification.permission === 'granted') api('POST', '/push/subscribe', sub.toJSON()).catch(function () {});
      });
    }).catch(function () { btn.hidden = true; });
    btn.addEventListener('click', function () {
      btn.disabled = true;
      navigator.serviceWorker.ready.then(function (reg) {
        if (btn.dataset.on) {
          return reg.pushManager.getSubscription().then(function (sub) {
            if (!sub) return;
            return api('POST', '/push/unsubscribe', { endpoint: sub.endpoint }).then(function () { return sub.unsubscribe(); });
          }).then(function () { label(false); toast('This device won’t be notified.'); });
        }
        return Notification.requestPermission().then(function (answer) {
          if (answer !== 'granted') throw new Error('Notifications are blocked for this site in the browser’s settings.');
          return api('GET', '/push/key');
        }).then(function (data) {
          return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(data.key) });
        }).then(function (sub) {
          return api('POST', '/push/subscribe', sub.toJSON());
        }).then(function () {
          label(true);
          return api('POST', '/push/test', {});
        }).then(function (data) { toast(data.took ? 'On. A test notification is on its way.' : 'On, but the test didn’t arrive. Try again.'); });
      }).catch(function (error) { toast(error.message); }).then(function () { btn.disabled = false; });
    });
  }
  pushSetup();

  $('refresh').addEventListener('click', function () { load(); });
  setInterval(function () { if (!document.hidden) load(true); }, 60000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) load(true); });
  load();
})();
</script>
</body>
</html>
`;
