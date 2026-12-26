// AttractorStudio GUI: the icons. One set, one line width, drawn in the colour of the text around them.
'use strict';

const ICONS = {
  menu: 'M4 7h16M4 12h16M4 17h16', plus: 'M12 5v14M5 12h14', check: 'M5 12.5l4.5 4.5L19 7.5', cross: 'M7 7l10 10M17 7L7 17', chevron: 'M9 6l6 6-6 6', dot: 'M12 11.5v1',
  home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', model: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4', skill: 'M5 4h11l3 3v13H5zM9 10h6M9 14h6', folder: 'M3 6h6l2 2h10v11H3z', archive: 'M4 5h16v4H4zM5 9v11h14V9M10 13h4',
  pin: 'M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7', bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4', palette: 'M12 4a8 8 0 1 0 0 16c1.5 0 1.500-1.500 1-2.500s.5-2 2-2H18a2 2 0 0 0 2-2C20 8 16.500 4 12 4zM8 11h.01M11 8h.01M15 9h.01',
  look: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15.500 15.500L20 20', edit: 'M5 19l1-4L16 5l3 3L9 18zM14 7l3 3', test: 'M9 4h6M10 4v6l-5 8a1.500 1.500 0 0 0 1.500 2h11a1.500 1.500 0 0 0 1.500-2l-5-8V4M8 15h8',
  cmd: 'M5 7l5 5-5 5M12 18h7', screen: 'M4 5h16v11H4zM9 20h6M12 16v4', web: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM4 12h16M12 4c3 3 3 13 0 16M12 4c-3 3-3 13 0 16', helper: 'M9 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM3.500 19c.5-3 2.500-4.500 5.500-4.500s5 1.500 5.500 4.500M16 7a2.500 2.500 0 0 1 0 5M17.500 15c1.700.5 2.700 1.800 3 4',
  trouble: 'M12 4l9 16H3zM12 10v4M12 17h.01', plan: 'M9 7h11M9 12h11M9 17h11M4.500 7h.01M4.500 12h.01M4.500 17h.01', think: 'M6 12h.01M12 12h.01M18 12h.01', say: 'M4 5h16v11H10l-4 4v-4H4z', refused: 'M12 4l7 3v5c0 4-3 7-7 8-4-1-7-4-7-8V7zM9 12h6',
};
function icon(name, cls = '') {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', class: `i ${cls}`, 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  const p = document.createElementNS(NS, 'path'); p.setAttribute('d', ICONS[name] || ICONS.dot); svg.append(p);
  return svg;
}
