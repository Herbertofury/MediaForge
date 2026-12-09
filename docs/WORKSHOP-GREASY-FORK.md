# Public userscript catalog search

Open **Discover → Search public scripts on Greasy Fork**. Enter search
words, then press **Search Greasy Fork** to send that one query. The
pre-existing pinned catalog stays local and available independently. The
site publishes a [read-only catalog API](https://greasyfork.org/en/help/api)
and directs API clients to its [separate API domain](https://greasyfork.org/en/discussions/greasyfork/273741-new-subdomain-for-api-requests-api-greasyfork-org).

Search uses the exact public JSON endpoint without cookies, referral,
redirects or automatic retries. It runs in a one-shot worker with a
response size and time limit. Cancel stops waiting; it cannot recall
words already sent. Results show bounded text and a listing-page link
constructed from the public numeric ID. It does not fetch, install or
run any returned scripts, browser assets or links. Listing metadata is
not a safety, permission, license, or compatibility ruling.

Windows packaged Chromium verified the actual official API returned
listings for “image viewer.” Repeat with MFGX_CATALOG_LIVE=1. The normal
packaged fixture verifies cancellation, query/shaping, duplicates,
rate limits, literal rendering, and no hidden extra network requests.
