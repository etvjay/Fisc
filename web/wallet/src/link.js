/* Where the console should land after a company is created.
 *
 * Plain JS with no imports, so `web/tools/wallet-check.mjs` can assert it without a browser. The page
 * path matters: the console is served as `console.html` beside the landing page, and a hand-off built
 * from `location.search` alone would drop a reader on `index.html?company=3` — the landing page, not
 * the company. So the current path is preserved and only the query and hash change.
 */
export function companyUrl(href, companyId) {
  const url = new URL(href);
  url.searchParams.set('company', String(companyId));
  url.hash = '/overview';
  return url.toString();
}
