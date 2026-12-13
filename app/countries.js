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
  { id: 'au', abbr: 'AU', name: 'Australia (NSW, Victoria, Queensland)', operators: ['Sydney Trains', 'NSW TrainLink', 'Metro Trains Melbourne', 'V/Line', 'Queensland Rail'], map: true, boards: true, extra: 'Live positions, delays and every stop', bounds: [[-39.2, 140.9], [-26.2, 153.7]] },
  { id: 'no', abbr: 'NO', name: 'Norway', operators: ['Vy', 'SJ Norge', 'Go-Ahead Nordic', 'Flytoget'], map: true, boards: true, extra: 'Live positions, delays and every stop', bounds: [[57.9, 4.6], [71.2, 31.1]] },
  { id: 'us', abbr: 'US', name: 'USA (New York)', operators: ['Long Island Rail Road', 'Metro-North'], map: true, boards: true, extra: 'Live positions, delays and every stop', bounds: [[40.5, -74.3], [42.0, -71.8]] },
  { id: 'cz', abbr: 'CZ', name: 'Czech Republic (Prague region)', operators: ['České dráhy', 'other PID train operators'], map: true, boards: true, extra: 'Live positions, delays and every stop', bounds: [[49.4, 13.3], [50.6, 15.6]] },
  { id: 'hk', abbr: 'HK', name: 'Hong Kong', operators: ['MTR'], map: false, boards: true, extra: 'Next four trains each way at every MTR station', bounds: [[22.15, 113.83], [22.57, 114.41]] },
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
  au: () => { const k = ++uid; return `<svg viewBox="0 0 60 30"><rect width="60" height="30" fill="#012169"/><svg width="30" height="15" viewBox="0 0 60 30"><clipPath id="fat${k}"><path d="M30,15h30v15zv15h-30zh-30v-15zv-15h30z"/></clipPath><path d="M0,0L60,30M60,0L0,30" stroke="#FFF" stroke-width="6"/><path d="M0,0L60,30M60,0L0,30" clip-path="url(#fat${k})" stroke="#C8102E" stroke-width="4"/><path d="M30,0v30M0,15h60" stroke="#FFF" stroke-width="10"/><path d="M30,0v30M0,15h60" stroke="#C8102E" stroke-width="6"/></svg><path fill="#FFF" d="M15.00,18.90L15.70,21.04L17.81,20.26L16.58,22.14L18.51,23.30L16.27,23.51L16.56,25.74L15.00,24.12L13.44,25.74L13.73,23.51L11.49,23.30L13.42,22.14L12.19,20.26L14.30,21.04ZM45.00,23.20L45.35,24.27L46.41,23.88L45.79,24.82L46.75,25.40L45.63,25.51L45.78,26.62L45.00,25.81L44.22,26.62L44.37,25.51L43.25,25.40L44.21,24.82L43.59,23.88L44.65,24.27ZM37.50,11.70L37.85,12.77L38.91,12.38L38.29,13.32L39.25,13.90L38.13,14.01L38.28,15.12L37.50,14.31L36.72,15.12L36.87,14.01L35.75,13.90L36.71,13.32L36.09,12.38L37.15,12.77ZM45.00,3.70L45.35,4.77L46.41,4.38L45.79,5.32L46.75,5.90L45.63,6.01L45.78,7.12L45.00,6.31L44.22,7.12L44.37,6.01L43.25,5.90L44.21,5.32L43.59,4.38L44.65,4.77ZM51.50,9.70L51.85,10.77L52.91,10.38L52.29,11.32L53.25,11.90L52.13,12.01L52.28,13.12L51.50,12.31L50.72,13.12L50.87,12.01L49.75,11.90L50.71,11.32L50.09,10.38L51.15,10.77ZM48.00,15.00L48.26,15.64L48.95,15.69L48.43,16.14L48.59,16.81L48.00,16.45L47.41,16.81L47.57,16.14L47.05,15.69L47.74,15.64Z"/></svg>`; },
  no: () => '<svg viewBox="0 0 22 16"><rect width="22" height="16" fill="#BA0C2F"/><path d="M6,0h4v16h-4zM0,6h22v4h-22z" fill="#FFF"/><path d="M7,0h2v16h-2zM0,7h22v2h-22z" fill="#00205B"/></svg>',
  us: () => '<svg viewBox="0 0 19 10"><rect width="19" height="10" fill="#B22234"/><path d="M0,1.15h19M0,2.69h19M0,4.23h19M0,5.77h19M0,7.31h19M0,8.85h19" stroke="#FFF" stroke-width="0.77"/><rect width="7.6" height="5.38" fill="#3C3B6E"/><g fill="#FFF" transform="scale(0.69 0.72)"><circle cx="1.2" cy="1.1" r="0.45"/><circle cx="3.4" cy="1.1" r="0.45"/><circle cx="5.6" cy="1.1" r="0.45"/><circle cx="7.8" cy="1.1" r="0.45"/><circle cx="10.0" cy="1.1" r="0.45"/><circle cx="2.3" cy="2.7" r="0.45"/><circle cx="4.5" cy="2.7" r="0.45"/><circle cx="6.7" cy="2.7" r="0.45"/><circle cx="8.9" cy="2.7" r="0.45"/><circle cx="1.2" cy="4.3" r="0.45"/><circle cx="3.4" cy="4.3" r="0.45"/><circle cx="5.6" cy="4.3" r="0.45"/><circle cx="7.8" cy="4.3" r="0.45"/><circle cx="10.0" cy="4.3" r="0.45"/><circle cx="2.3" cy="5.9" r="0.45"/><circle cx="4.5" cy="5.9" r="0.45"/><circle cx="6.7" cy="5.9" r="0.45"/><circle cx="8.9" cy="5.9" r="0.45"/><circle cx="1.2" cy="7.5" r="0.45"/><circle cx="3.4" cy="7.5" r="0.45"/><circle cx="5.6" cy="7.5" r="0.45"/><circle cx="7.8" cy="7.5" r="0.45"/><circle cx="10.0" cy="7.5" r="0.45"/></g></svg>',
  cz: () => '<svg viewBox="0 0 6 4"><rect width="6" height="4" fill="#D7141A"/><rect width="6" height="2" fill="#FFF"/><path d="M0,0L3,2L0,4z" fill="#11457E"/></svg>',
  hk: () => '<svg viewBox="0 0 30 20"><rect width="30" height="20" fill="#DE2910"/><g fill="#FFF" transform="translate(15 10)"><path d="M0,0 C-1,-2 -1,-5 1,-6.5 C0,-4 1.5,-2 0,0z"/><path d="M0,0 C-1,-2 -1,-5 1,-6.5 C0,-4 1.5,-2 0,0z" transform="rotate(72)"/><path d="M0,0 C-1,-2 -1,-5 1,-6.5 C0,-4 1.5,-2 0,0z" transform="rotate(144)"/><path d="M0,0 C-1,-2 -1,-5 1,-6.5 C0,-4 1.5,-2 0,0z" transform="rotate(216)"/><path d="M0,0 C-1,-2 -1,-5 1,-6.5 C0,-4 1.5,-2 0,0z" transform="rotate(288)"/></g></svg>',
  ch: () => '<svg viewBox="0 0 30 20"><rect width="30" height="20" fill="#DA291C"/><rect x="13" y="4" width="4" height="12" fill="#FFF"/><rect x="9" y="8" width="12" height="4" fill="#FFF"/></svg>',
  fi: () => '<svg viewBox="0 0 18 11"><rect width="18" height="11" fill="#FFF"/><rect x="5" width="3" height="11" fill="#002F6C"/><rect y="4" width="18" height="3" fill="#002F6C"/></svg>'
};
// every flag fills the same box (a 2:1 Union Flag and a 3:2 tricolour line up)
export const flagSVG = (id, cls = '') => `<span class="flagi${cls ? ' ' + cls : ''}" aria-hidden="true">${FLAGS[id] ? FLAGS[id]().replace('<svg ', '<svg preserveAspectRatio="xMidYMid slice" ') : ''}</span>`;

// The short country line on the boards page: flag + abbreviation, the full name on hover/long-press
export const countryLine = (live) => COUNTRIES.filter((c) => !live || live[c.id] !== false)
  .map((c) => `<span class="cty" title="${c.name}">${flagSVG(c.id)}<span>${c.abbr}</span><span class="sr">${c.name}</span></span>`).join('');
