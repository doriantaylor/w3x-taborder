/* URI normalization and comparison.
 *
 * The comparator family here is lifted from the original main.js and
 * preserves the sort order that build has always produced: scheme
 * first, then domain with the labels reversed, then the remainder of
 * the path. http and https fold together, so their relative order
 * within a domain falls through to the path comparison.
 */

/* Scheme ranks, most specific first. Anything not matched by an
 * earlier pattern falls into the catch-all at the end. */
const SCHEMES = [
    /^(http)s?:$/, /^(file):$/, /^s?(ftp):$/, /^(about):$/, /(.*)/];

const DEFAULT_PORTS = { 'http:': '80', 'https:': '443', 'ftp:': '21' };

/**
 * Strip a leading `www.` / `www2.` / etc. label from a hostname.
 * @param {string} hostname
 * @returns {string}
 */
export function stripWww (hostname) {
    return hostname.toLowerCase().replace(/^www\d*\./, '');
}

/**
 * Rank a URL's scheme against SCHEMES and return the captured label.
 * @param {URL} url
 * @returns {[number, string]}
 */
function schemeKey (url) {
    const scheme = url.protocol.toLowerCase();
    const rank = SCHEMES.findIndex(pattern => scheme.match(pattern));
    return [rank, scheme.match(SCHEMES[rank])[1]];
}

/**
 * Compare two URLs by scheme, with http/https folding together.
 * @param {URL} a
 * @param {URL} b
 * @returns {number}
 */
export function compareSchemes (a, b) {
    const elems = [a, b].map(schemeKey);
    const cmp = elems[0][0] - elems[1][0];
    if (cmp !== 0) return cmp;

    const x = elems[0][1];
    const y = elems[1][1];
    return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Compare two URLs by hostname, reading the labels back-to-front so
 * subdomains of a domain sort adjacent to it.
 * @param {URL} a
 * @param {URL} b
 * @returns {number}
 */
export function compareDomains (a, b) {
    const elems = [a, b].map(url => stripWww(url.hostname).split('.').reverse());

    while (elems[0].length > 0 || elems[1].length > 0) {
        const d1 = elems[0].shift() || '';
        const d2 = elems[1].shift() || '';
        if (d1 === d2) continue;
        return d1 < d2 ? -1 : 1;
    }

    return 0;
}

/**
 * Compare the path, query and fragment of two URLs.
 * @param {URL} a
 * @param {URL} b
 * @returns {number}
 */
export function compareLocal (a, b) {
    const x = a.pathname + a.search + a.hash;
    const y = b.pathname + b.search + b.hash;
    return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Total order over URLs: scheme, then domain, then path.
 * @param {string|URL} a
 * @param {string|URL} b
 * @returns {number}
 */
export function compareURIs (a, b) {
    if (!(a instanceof URL)) a = new URL(a);
    if (!(b instanceof URL)) b = new URL(b);

    let cmp = compareSchemes(a, b);
    if (cmp === 0) {
        cmp = compareDomains(a, b);
        if (cmp === 0) cmp = compareLocal(a, b);
    }

    return cmp;
}

/**
 * Normalize a URL for deduplication: lowercase scheme and host, drop
 * a default port, and drop a trailing slash on an otherwise empty
 * path. Anything unparseable is returned unchanged so a caller can
 * still compare it.
 * @param {string} value
 * @returns {string}
 */
export function normalizeUrl (value) {
    let url;
    try {
        url = new URL(value);
    }
    catch {
        return value;
    }

    const scheme = url.protocol.toLowerCase();
    const host = url.hostname.toLowerCase();
    const port = DEFAULT_PORTS[scheme] === url.port ? '' : url.port;
    const authority = port === '' ? host : `${host}:${port}`;
    let path = url.pathname;
    if (path === '/') path = '';

    return `${scheme}//${authority}${path}${url.search}${url.hash}`;
}
