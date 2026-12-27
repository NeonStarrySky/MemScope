'use strict';
const icons = {
  dock:'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm10 0v16m3-12h2m-2 4h2',
  pulse:'M2 12h4l4-9 4 18 4-9h4',
  terminal:'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM6 9l3 3-3 3m6 0h5',
  down:'m6 9 6 6 6-6', left:'m15 6-6 6 6 6', right:'m9 6 6 6-6 6',
  help:'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM9 9a3 3 0 1 1 5 2.2c-1 .8-2 1.2-2 2.8M12 17h.01',
  info:'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM12 16v-5M12 7.5h.01',
  folder:'M2 18V6a2 2 0 0 1 2-2h5l2.5 3H19a2 2 0 0 1 2 2v1M2 18l2.6-6a2 2 0 0 1 1.9-1.4H22l-2.5 7.7A2 2 0 0 1 17.6 20H4a2 2 0 0 1-2-2Z',
  record:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
  close:'m6 6 12 12M6 18 18 6', stop:'M6 6h12v12H6Z', plus:'M12 5v14M5 12h14', minus:'M5 12h14',
  filter:'M3 7h5m4 0h9M3 17h9m4 0h5M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM16 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  layers:'m12 3 10 5-10 5L2 8 12 3ZM2 12l10 5 10-5M2 16l10 5 10-5',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
  focus:'M3 12a9 9 0 1 1 18 0 9 9 0 1 1-18 0ZM12 1v5m0 12v5M1 12h5m12 0h5M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  fit:'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5',
  history:'M3 10a9 9 0 1 1 1.8 7.5M3 4v6h6m3-3v5l3 2',
  mouse:'M5 9a7 7 0 1 1 14 0v6a7 7 0 0 1-14 0V9Zm7-3v4',
  pinOff:'m3 3 18 18M7 7l2-2-1-2h11l-2 3-1 6M6 9l-3 5h11m-5 0-1 1-5 6',
  copy:'M9 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2ZM16 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2',
  prev:'M6 5v14m12-14L9 12l9 7V5Z',next:'M18 5v14M6 5l9 7-9 7V5Z',
  play:'M7 4 20 12 7 20Z',pause:'M6 4h4v16H6ZM14 4h4v16h-4Z',
  home:'M4 5v14m16-14-7 7 7 7M13 5l-7 7 7 7',
  loop:'M4 11V9a3 3 0 0 1 3-3h12l-3-3m0 6 3-3M20 13v2a3 3 0 0 1-3 3H5l3 3m0-6-3 3',
  bulb:'M9 18h6m-5 3h4M9 15c-.5-2-4-3-4-7a7 7 0 0 1 14 0c0 4-3.5 5-4 7Z',
  read:'M12 20V4m-6 6 6-6 6 6M4 17v3h16v-3',
  write:'M12 3v12m-5-5 5 5 5-5M4 17v3h16v-3',
  check:'m4 12 5 5L20 6', save:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  link:'M9.5 14.5l5-5M7 9l-3 3a5.7 5.7 0 0 0 8 8l3-3M9 7l3-3a5.7 5.7 0 1 1 8 8l-3 3',
  grid:'M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z',
  file:'M6 2h8l5 5v15H5V2h1Zm7 0v6h6M8 13h8m-8 4h6',
  code:'m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  scatter:'M4 3v17h17M8 7h1m3 3h1m4-5h1M8 15h1m6 1h1m3-4h1',
  expand:'M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5'
};
function icon(element, name) {
  if (!element) return;
  element.dataset.icon = name;
  element.setAttribute('aria-hidden', 'true');
  const fill = ['play','pause','stop'].includes(name) ? 'currentColor' : 'none';
  element.innerHTML = '<svg viewBox="0 0 24 24" fill="' + fill +
    '" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    icons[name] + '"/></svg>';
}
function glyph(name) {
  const el = document.createElement('i');
  icon(el, name);
  return el;
}
document.querySelectorAll('i[data-icon]').forEach(el => icon(el, el.dataset.icon));
