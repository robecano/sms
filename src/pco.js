const config = require('./config');

class PcoError extends Error {
  constructor(status, message, detail) {
    super(message);
    this.name = 'PcoError';
    this.status = status;
    this.detail = detail;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function authHeader() {
  const { appId, secret } = config.pco;
  if (!appId || !secret) throw new PcoError(0, 'Faltan PCO_APP_ID / PCO_SECRET en la configuración');
  return 'Basic ' + Buffer.from(`${appId}:${secret}`).toString('base64');
}

function buildUrl(pathOrUrl, query) {
  const url = pathOrUrl.startsWith('http') ? new URL(pathOrUrl) : new URL(config.pco.base + pathOrUrl);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  return url;
}

/**
 * Petición a la API de Planning Center (JSON:API).
 * Reintenta con espera si hay límite de peticiones (429) o errores 5xx transitorios.
 */
async function request(method, pathOrUrl, { query, body } = {}) {
  const url = buildUrl(pathOrUrl, query);
  const maxAttempts = 4;
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: authHeader(),
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20000),
      });
    } catch (err) {
      if (attempt < maxAttempts) {
        await sleep(500 * attempt);
        continue;
      }
      throw new PcoError(0, `No se pudo conectar con Planning Center: ${err.message}`);
    }

    if (res.status === 429 && attempt < maxAttempts) {
      const wait = Math.min(Number(res.headers.get('retry-after')) || 5, 30);
      await sleep(wait * 1000);
      continue;
    }
    if (res.status >= 500 && attempt < maxAttempts && method === 'GET') {
      await sleep(500 * attempt);
      continue;
    }

    const text = await res.text();
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        /* respuesta no JSON */
      }
    }
    if (!res.ok) {
      const detail = json?.errors?.map((e) => e.detail || e.title).filter(Boolean).join('; ');
      throw new PcoError(res.status, `Planning Center respondió ${res.status}${detail ? `: ${detail}` : ''}`, json);
    }
    return json;
  }
}

/**
 * Recorre las páginas siguiendo links.next. Devuelve { data, included }.
 * `until(pageData)` permite parar antes (p. ej. al llegar a envíos más antiguos que la fecha buscada).
 */
async function getAll(path, query = {}, { until } = {}) {
  const data = [];
  const included = [];
  let next = path;
  let q = { per_page: 100, ...query };
  for (let page = 0; next && page < 200; page++) {
    const json = await request('GET', next, { query: q });
    const pageData = json?.data || [];
    data.push(...pageData);
    included.push(...(json?.included || []));
    if (until && until(pageData)) break;
    next = json?.links?.next || null;
    q = undefined; // la URL "next" ya lleva los parámetros
  }
  return { data, included };
}

const attrs = (r) => r?.attributes || {};
const relId = (r, name) => {
  const id = r?.relationships?.[name]?.data?.id;
  return id == null ? null : String(id);
};

module.exports = { PcoError, request, getAll, attrs, relId };
