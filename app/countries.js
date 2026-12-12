// The countries in the app, for the map's Countries list, the boards page and the guide.
// map: trains drawn on the map (only where the country publishes real positions).
// bounds: [[south, west], [north, east]] to fly the map to.
// Flags are drawn as small images (Windows doesn't draw flag emoji); operators are named in text
// (their logos are their trademarks). abbr: the short name used where space is tight.

export const COUNTRIES = [
  { id: 'gb', abbr: 'GB', name: 'Great Britain', operators: ['Network Rail', 'National Rail operators', 'London Underground'], map: true, boards: true,
    extra: 'Signal panels, routes and every train type, freight included', bounds: [[49.9, -6.4], [58.7, 1.8]] },
  { id: 'ie', abbr: 'IE', name: 'Ireland', operators: ['Iarnród Éireann (Irish Rail)'], map: true, boards: true, bounds: [[51.4, -10.5], [55.4, -5.9]] },
  { id: 'ez', abbr: 'Eurostar', name: 'Eurostar', operators: ['Eurostar'], map: false, boards: true, extra: 'London, Paris, Brussels, Amsterdam and more', bounds: [[48.7, -0.3], [52.6, 7.2]] },
  { id: 'nl', abbr: 'NL', name: 'Netherlands', operators: ['NS'], map: true, boards: true, bounds: [[50.75, 3.35], [53.55, 7.25]] },
  { id: 'de', abbr: 'DE', name: 'Germany', operators: ['Deutsche Bahn', 'regional operators'], map: false, boards: true, bounds: [[47.3, 5.9], [55.1, 15.0]] },
  { id: 'es', abbr: 'ES', name: 'Spain', operators: ['Renfe Cercanías', 'Rodalies'], map: true, boards: true, extra: 'Commuter trains', bounds: [[36.0, -9.3], [43.8, 3.3]] },
  { id: 'se', abbr: 'SE', name: 'Sweden', operators: ['SJ', 'SL', 'Mälartåg', 'Öresundståg', 'and others'], map: true, boards: true, bounds: [[55.3, 11.0], [69.1, 24.2]] },
  { id: 'ch', abbr: 'CH', name: 'Switzerland', operators: ['SBB', 'BLS', 'Rhaetian Railway', 'and others'], map: false, boards: true, extra: 'Every stop, live, on the train page', bounds: [[45.8, 5.95], [47.85, 10.5]] },
  { id: 'fi', abbr: 'FI', name: 'Finland', operators: ['VR'], map: true, boards: true, bounds: [[59.7, 20.5], [70.1, 31.6]] }
];

// ---- flags, drawn as SVG so they look the same on every phone and computer ----
let uid = 0;
const star = (cx, cy, r) => { const p = []; for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.4 : r; p.push(`${(cx + rr * Math.cos(a)).toFixed(2)},${(cy + rr * Math.sin(a)).toFixed(2)}`); } return `<polygon points="${p.join(' ')}" fill="#FFCC00"/>`; };
const FLAGS = {
  gb: () => { const k = ++uid; return `<svg viewBox="0 0 60 30"><clipPath id="fgt${k}"><path d="M30,15h30v15zv15h-30zh-30v-15zv-15h30z"/></clipPath><rect width="60" height="30" fill="#012169"/><path d="M0,0L60,30M60,0L0,30" stroke="#FFF" stroke-width="6"/><path d="M0,0L60,30M60,0L0,30" clip-path="url(#fgt${k})" stroke="#C8102E" stroke-width="4"/><path d="M30,0v30M0,15h60" stroke="#FFF" stroke-width="10"/><path d="M30,0v30M0,15h60" stroke="#C8102E" stroke-width="6"/></svg>`; },
  ie: () => '<svg viewBox="0 0 3 2"><rect width="1" height="2" fill="#169B62"/><rect x="1" width="1" height="2" fill="#FFF"/><rect x="2" width="1" height="2" fill="#FF883E"/></svg>',
  ez: () => { let st = ''; for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6; st += star(15 + 6.6 * Math.sin(a), 10 - 6.6 * Math.cos(a), 1.25); } return `<svg viewBox="0 0 30 20"><rect width="30" height="20" fill="#003399"/>${st}</svg>`; },
  nl: () => '<svg viewBox="0 0 9 6"><rect width="9" height="2" fill="#AE1C28"/><rect y="2" width="9" height="2" fill="#FFF"/><rect y="4" width="9" height="2" fill="#21468B"/></svg>',
  de: () => '<svg viewBox="0 0 5 3"><rect width="5" height="1" fill="#000"/><rect y="1" width="5" height="1" fill="#DD0000"/><rect y="2" width="5" height="1" fill="#FFCE00"/></svg>',
  es: () => '<svg viewBox="0 0 3 2"><rect width="3" height="2" fill="#AA151B"/><rect y="0.5" width="3" height="1" fill="#F1BF00"/></svg>',
  se: () => '<svg viewBox="0 0 16 10"><rect width="16" height="10" fill="#006AA7"/><rect x="5" width="2" height="10" fill="#FECC00"/><rect y="4" width="16" height="2" fill="#FECC00"/></svg>',
  ch: () => '<svg viewBox="0 0 30 20"><rect width="30" height="20" fill="#DA291C"/><rect x="13" y="4" width="4" height="12" fill="#FFF"/><rect x="9" y="8" width="12" height="4" fill="#FFF"/></svg>',
  fi: () => '<svg viewBox="0 0 18 11"><rect width="18" height="11" fill="#FFF"/><rect x="5" width="3" height="11" fill="#002F6C"/><rect y="4" width="18" height="3" fill="#002F6C"/></svg>'
};
// every flag fills the same box (a 2:1 Union Flag and a 3:2 tricolour line up)
export const flagSVG = (id, cls = '') => `<span class="flagi${cls ? ' ' + cls : ''}" aria-hidden="true">${FLAGS[id] ? FLAGS[id]().replace('<svg ', '<svg preserveAspectRatio="xMidYMid slice" ') : ''}</span>`;

// The short country line on the boards page: flag + abbreviation, the full name on hover/long-press
export const countryLine = (live) => COUNTRIES.filter((c) => !live || live[c.id] !== false)
  .map((c) => `<span class="cty" title="${c.name}">${flagSVG(c.id)}<span>${c.abbr}</span><span class="sr">${c.name}</span></span>`).join('');
