// The countries in the app, for the map's Countries list, the boards page and the guide.
// map: trains drawn on the map (only where the country publishes real positions).
// bounds: [[south, west], [north, east]] to fly the map to.
// Flags are the countries' own; operators are named in text (their logos are their trademarks).

export const COUNTRIES = [
  { id: 'gb', flag: '🇬🇧', name: 'Great Britain', operators: ['Network Rail', 'National Rail operators', 'London Underground'], map: true, boards: true,
    extra: 'Signal panels, routes and every train type, freight included', bounds: [[49.9, -6.4], [58.7, 1.8]] },
  { id: 'ie', flag: '🇮🇪', name: 'Ireland', operators: ['Iarnród Éireann (Irish Rail)'], map: true, boards: true, bounds: [[51.4, -10.5], [55.4, -5.9]] },
  { id: 'ez', flag: '🇪🇺', name: 'Eurostar', operators: ['Eurostar'], map: false, boards: true, extra: 'London, Paris, Brussels, Amsterdam and more', bounds: [[48.7, -0.3], [52.6, 7.2]] },
  { id: 'nl', flag: '🇳🇱', name: 'Netherlands', operators: ['NS'], map: true, boards: true, bounds: [[50.75, 3.35], [53.55, 7.25]] },
  { id: 'de', flag: '🇩🇪', name: 'Germany', operators: ['Deutsche Bahn', 'regional operators'], map: false, boards: true, bounds: [[47.3, 5.9], [55.1, 15.0]] },
  { id: 'es', flag: '🇪🇸', name: 'Spain', operators: ['Renfe Cercanías', 'Rodalies'], map: true, boards: true, extra: 'Commuter trains', bounds: [[36.0, -9.3], [43.8, 3.3]] },
  { id: 'se', flag: '🇸🇪', name: 'Sweden', operators: ['SJ', 'SL', 'Mälartåg', 'Öresundståg', 'and others'], map: true, boards: true, bounds: [[55.3, 11.0], [69.1, 24.2]] },
  { id: 'fi', flag: '🇫🇮', name: 'Finland', operators: ['VR'], map: true, boards: true, bounds: [[59.7, 20.5], [70.1, 31.6]] }
];

// "🇬🇧 Great Britain · 🇮🇪 Ireland · …" for the ones running now (all, if not known yet)
export const countryLine = (live) => COUNTRIES.filter((c) => !live || live[c.id] !== false)
  .map((c) => `<span class="cty"><span class="flag" aria-hidden="true">${c.flag}</span>${c.name}</span>`).join('');
