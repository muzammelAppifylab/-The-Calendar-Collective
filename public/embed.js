/*
 * The Calendar Collective: floating "Book a time" button for OTHER websites.
 *
 *   <script src="https://<this site>/embed.js" data-slug="<magic-slot>" data-text="Book a time"
 *     data-accent="1-6" data-theme="auto|light|dark" data-lang="es" async></script>
 *
 * data-lang (optional): the language of the host page, when the site offers it to clients; else the visitor's browser says.
 *
 * Draws a pill in the bottom-right corner of the host page; a click opens the Magic Slot
 * (`/embed/<slug>/`, which allows framing) in an overlay. Text only through textContent;
 * colours only from the six presets (src/styles/global.css), never from the page.
 */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || !script.dataset || !script.dataset.slug) return;

  var origin;
  try {
    origin = new URL(script.src).origin;
  } catch (e) {
    return;
  }
  var slug = script.dataset.slug;
  // This script's own two words, as the site's pages say them; everything in the overlay is the site's page.
  var WORDS = {
    es: ['Reserva una hora', 'Cerrar'],
    ar: ['\u0627\u062d\u062c\u0632 \u0645\u0648\u0639\u062f\u064b\u0627', '\u0625\u063a\u0644\u0627\u0642'],
    fr: ['Prendre rendez-vous', 'Fermer'],
    de: ['Termin buchen', 'Schlie\u00dfen'],
    pt: ['Agendar um hor\u00e1rio', 'Fechar'],
    it: ['Prenota un appuntamento', 'Chiudi'],
    nl: ['Afspraak maken', 'Sluiten'],
    bn: ['\u09b8\u09ae\u09af\u09bc \u09ac\u09c1\u0995 \u0995\u09b0\u09c1\u09a8', '\u09ac\u09a8\u09cd\u09a7 \u0995\u09b0\u09c1\u09a8'],
  };
  var words = WORDS[(script.dataset.lang || '').slice(0, 2).toLowerCase()] || ['Book a time', 'Close'];
  var text = (script.dataset.text || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) || words[0];
  var accent = /^[1-6]$/.test(script.dataset.accent || '') ? script.dataset.accent : '';
  var theme = script.dataset.theme === 'light' || script.dataset.theme === 'dark' ? script.dataset.theme : 'auto';

  // [light fill, dark fill]; text on them: white in light, near-black in dark (>= 7:1).
  var FILLS = {
    '': ['#5145e5', '#8b83ff'],
    1: ['#77500a', '#e0b04f'],
    2: ['#3b6125', '#92c06e'],
    3: ['#1c5d65', '#5fbfc6'],
    4: ['#33508a', '#8eaee8'],
    5: ['#64407d', '#c09ad8'],
    6: ['#8e2e52', '#ec8fb0'],
  };
  var darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function isDark() {
    return theme === 'dark' || (theme === 'auto' && !!darkQuery && darkQuery.matches);
  }

  var params = new URLSearchParams();
  if (accent) params.set('accent', accent);
  params.set('theme', theme);
  if (/^[A-Za-z-]{2,10}$/.test(script.dataset.lang || '')) params.set('lang', script.dataset.lang);
  // The campaign that brought the visitor to this page goes with the booking.
  var pageQuery = new URLSearchParams(window.location.search);
  ['source', 'medium', 'campaign', 'term', 'content'].forEach(function (key) {
    var value = pageQuery.get('utm_' + key);
    if (value) params.set('utm_' + key, value.slice(0, 100));
  });
  var frameSrc = origin + '/embed/' + encodeURIComponent(slug) + '/?' + params.toString();

  var SVG = 'http://www.w3.org/2000/svg';
  function icon(paths) {
    var svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    paths.forEach(function (d) {
      var p = document.createElementNS(SVG, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    });
    return svg;
  }
  function css(el, styles) {
    for (var k in styles) el.style.setProperty(k, styles[k]);
  }

  var Z = '2147483000';
  var pill = document.createElement('button');
  pill.type = 'button';
  pill.setAttribute('aria-haspopup', 'dialog');
  pill.appendChild(icon(['M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M16 2v4M8 2v4M3 10h18']));
  var label = document.createElement('span');
  label.textContent = text;
  pill.appendChild(label);
  css(pill, {
    position: 'fixed',
    right: '16px',
    bottom: '16px',
    'z-index': Z,
    display: 'inline-flex',
    'align-items': 'center',
    gap: '8px',
    'min-height': '44px',
    padding: '0 20px',
    border: '0',
    'border-radius': '999px',
    font: '600 15px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif',
    'box-shadow': '0 10px 30px -8px rgba(16, 24, 40, 0.35)',
    cursor: 'pointer',
  });
  function paint() {
    var dark = isDark();
    pill.style.setProperty('background', FILLS[accent][dark ? 1 : 0]);
    pill.style.setProperty('color', dark ? '#0c0a24' : '#ffffff');
  }
  paint();
  if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', paint);
  pill.addEventListener('focus', function () {
    pill.style.setProperty('outline', '3px solid ' + FILLS[accent][isDark() ? 1 : 0]);
    pill.style.setProperty('outline-offset', '3px');
  });
  pill.addEventListener('blur', function () {
    pill.style.removeProperty('outline');
  });

  var overlay = null;
  var frame = null;
  // The page behind can't be reached with Tab while the popup is open.
  var behind = [];
  function hold() {
    behind = Array.prototype.filter.call(document.body.children, function (el) {
      return el !== overlay && !el.hasAttribute('inert');
    });
    behind.forEach(function (el) {
      el.setAttribute('inert', '');
    });
  }
  function release() {
    behind.forEach(function (el) {
      el.removeAttribute('inert');
    });
    behind = [];
  }
  function close() {
    if (!overlay) return;
    overlay.style.setProperty('display', 'none');
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('message', onMessage);
    release();
    pill.style.removeProperty('display');
    pill.focus();
  }
  function onKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  }
  // Escape pressed inside the calendar: its page says so (only this site's own frame is listened to).
  function onMessage(event) {
    if (event.origin !== origin || !frame || event.source !== frame.contentWindow) return;
    if (event.data && event.data.type === 'calendar-embed:close') close();
  }
  function open() {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-label', text);
      css(overlay, {
        position: 'fixed',
        inset: '0',
        'z-index': Z,
        display: 'grid',
        'place-items': 'center',
        padding: '16px',
        background: 'rgba(16, 24, 40, 0.55)',
      });
      overlay.addEventListener('click', function (event) {
        if (event.target === overlay) close();
      });
      var box = document.createElement('div');
      css(box, {position: 'relative', width: 'min(760px, 100%)', height: 'min(720px, calc(100vh - 32px))'});
      frame = document.createElement('iframe');
      frame.src = frameSrc;
      frame.title = text;
      frame.setAttribute('allow', 'payment');
      css(frame, {width: '100%', height: '100%', border: '0', 'border-radius': '16px', background: 'transparent'});
      var shut = document.createElement('button');
      shut.type = 'button';
      shut.setAttribute('aria-label', words[1]);
      shut.appendChild(icon(['M18 6 6 18M6 6l12 12']));
      css(shut, {
        position: 'absolute',
        top: '-12px',
        right: '-12px',
        display: 'grid',
        'place-items': 'center',
        width: '36px',
        height: '36px',
        border: '0',
        'border-radius': '999px',
        background: '#ffffff',
        color: '#16181f',
        'box-shadow': '0 4px 12px rgba(16, 24, 40, 0.3)',
        cursor: 'pointer',
      });
      shut.addEventListener('click', close);
      box.appendChild(frame);
      box.appendChild(shut);
      overlay.appendChild(box);
      document.body.appendChild(overlay);
    }
    overlay.style.setProperty('display', 'grid');
    pill.style.setProperty('display', 'none');
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('message', onMessage);
    hold();
    var shutButton = overlay.querySelector('button');
    if (shutButton) shutButton.focus();
  }
  pill.addEventListener('click', open);

  function mount() {
    document.body.appendChild(pill);
  }
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();
