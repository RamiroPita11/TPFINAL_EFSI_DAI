// Catálogo con Wikipedia + Wikidata. No necesita API key.
// Wikipedia da título, descripción e imagen; Wikidata da géneros, plataformas, desarrolladora y fecha.
// Devuelve los juegos con el mismo formato que usaba igdb.js, así el resto del código no cambia.
import './configs/system-certs.js';
import { fail, id } from './errors.js';

const WIKI = 'https://en.wikipedia.org/w/api.php';
const DATA = 'https://www.wikidata.org/w/api.php';
const ONLY_GAMES = 'hastemplate:"Infobox video game"';
const cache = new Map();

// El frontend manda los ids de género de IGDB; acá se traducen a palabras para buscar.
const genres = {
  12: '"role-playing"',
  31: '"adventure game"',
  5: '"shooter"',
  8: '"platform game"',
  15: '"strategy game"',
  32: '"indie game"',
};

async function request(base, params) {
  const url = base + '?' + new URLSearchParams({ format: 'json', formatversion: '2', ...params });
  const cached = cache.get(url);
  if (cached && cached.expires > Date.now()) return cached.data;
  let response;
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': 'GamerRepublic/1.0 (trabajo practico escolar)' },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    fail(502, 'Wikipedia no está disponible. Revisá la conexión o si la red la bloquea.');
  }
  if (!response.ok)
    fail(response.status === 429 ? 429 : 502, 'Wikipedia no está disponible. Reintentá en unos segundos.');
  const data = await response.json();
  if (cache.size > 300) cache.clear();
  cache.set(url, { data, expires: Date.now() + 3600000 });
  return data;
}

// "Hades (video game)" -> "Hades"
const clean = (title) => title.replace(/\s*\([^)]*\)$/, '');

function base(page) {
  return {
    id: page.pageid,
    titulo: clean(page.title),
    descripcion: page.extract || '',
    portadaUrl: page.thumbnail?.source || null,
    imagen: page.original?.source || page.thumbnail?.source || null,
    generos: [],
    plataformas: [],
    fechaLanzamiento: null,
    puntuacionApi: null,
    desarrolladora: '',
  };
}

const claimIds = (claims, prop) =>
  (claims[prop] || []).map((c) => c.mainsnak?.datavalue?.value?.id).filter(Boolean);

function firstDate(claims) {
  const times = (claims.P577 || [])
    .map((c) => c.mainsnak?.datavalue?.value?.time)
    .filter(Boolean)
    .map((t) => {
      const [y, m, d] = t.slice(1, 11).split('-');
      return y + '-' + (m === '00' ? '01' : m) + '-' + (d === '00' ? '01' : d);
    })
    .sort();
  return times[0] || null;
}

async function labels(ids) {
  if (!ids.length) return {};
  const data = await request(DATA, {
    action: 'wbgetentities',
    ids: ids.slice(0, 50).join('|'),
    props: 'labels',
    languages: 'es|en',
  });
  const out = {};
  for (const [key, e] of Object.entries(data.entities || {}))
    out[key] = e.labels?.es?.value || e.labels?.en?.value;
  return out;
}

export async function games({ q = '', sort = 'rating', genre = '', page = 1 } = {}) {
  if (typeof q !== 'string' || q.length > 100)
    fail(400, 'La búsqueda admite hasta 100 caracteres.');
  if (genre && !genres[genre]) fail(400, 'Género inválido.');
  const offset = (id(page) - 1) * 24;
  if (offset > 4800) fail(400, 'No hay más páginas disponibles.');
  const year = new Date().getFullYear();
  let search = ONLY_GAMES;
  if (q.trim()) search += ' ' + q.trim();
  else if (sort === 'newest')
    search += ' incategory:"' + year + '_video_games|' + (year - 1) + '_video_games"';
  if (genre) search += ' ' + genres[genre];
  const data = await request(WIKI, {
    action: 'query',
    generator: 'search',
    gsrsearch: search,
    gsrnamespace: '0',
    gsrlimit: '24',
    gsroffset: String(offset),
    ...(q.trim() ? {} : { gsrsort: 'incoming_links_desc' }),
    prop: 'pageimages',
    piprop: 'thumbnail',
    pithumbsize: '500',
    pilimit: '50',
    pilicense: 'any',
  });
  return (data.query?.pages || []).sort((a, b) => a.index - b.index).map(base);
}

export async function game(idValue) {
  const data = await request(WIKI, {
    action: 'query',
    pageids: String(id(idValue)),
    prop: 'extracts|pageimages|pageprops',
    exintro: '1',
    explaintext: '1',
    piprop: 'thumbnail|original',
    pithumbsize: '600',
    pilicense: 'any',
    ppprop: 'wikibase_item',
  });
  const page = data.query?.pages?.[0];
  const item = page?.pageprops?.wikibase_item;
  if (!page || page.missing || !item) fail(404, 'No encontramos ese juego en Wikipedia.');
  const entity = (await request(DATA, { action: 'wbgetentities', ids: item, props: 'claims' }))
    .entities?.[item];
  const claims = entity?.claims || {};
  // Q7889 = videojuego. Evita que se guarden páginas que no son juegos.
  if (!claimIds(claims, 'P31').includes('Q7889')) fail(404, 'Esa página no es un videojuego.');
  const genreIds = claimIds(claims, 'P136'),
    platformIds = claimIds(claims, 'P400'),
    devIds = claimIds(claims, 'P178');
  const names = await labels([...new Set([...genreIds, ...platformIds, ...devIds])]);
  const pick = (ids) => ids.map((x) => names[x]).filter(Boolean);
  return {
    ...base(page),
    descripcion:
      page.extract || 'Este título todavía no tiene una descripción disponible en Wikipedia.',
    generos: pick(genreIds),
    plataformas: pick(platformIds),
    fechaLanzamiento: firstDate(claims),
    desarrolladora: pick(devIds).join(', '),
  };
}
