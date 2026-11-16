// Data endpoints always use fresh, targeted database reads.
export const FRESH_DATA_HEADERS = { "Cache-Control": "no-store" };
export const NO_STORE_HEADERS = FRESH_DATA_HEADERS;
// Normal browser caching for image bytes; no application or shared CDN cache.
export const LOGO_HEADERS = { "Cache-Control": "private, max-age=3600" };
