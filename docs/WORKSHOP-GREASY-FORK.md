# Public userscript catalog search

Open **Discover → Search public scripts**. Enter search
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

## Check published revision history

A listing with an independently validated canonical Greasy Fork slug shows
**Check revision history**. Searching alone never checks history. The button
sends one explicit, anonymous, read-only request to the official API for that
listing. It shows up to 50 revisions in the returned history window, displays
the actual revision IDs, and links to their public detail pages. Cancel stops
waiting. Editing the search or closing the catalog discards the pending result.

[Picviewer CE+ history](https://greasyfork.org/en/scripts/24204-picviewer-ce/versions)
contains two separate revisions, 1745794 and 1745758, with version label
2026.1.31.1. The app labels reused versions in the returned window rather
than collapsing them into one row. Packaged Chromium verified both directly
against the live API; Opera GX verified the recorded response shape. The
routine fixture never uses the external API. A revision ID is evidence that
the provider published a separate revision, not that the source bytes differ.
Nothing is downloaded, activated, or checked in the background.

## Follow a listing locally

After checking a listing, select **Follow from revision …** to remember its
latest listed revision. Find it under **Followed Greasy Fork scripts**. The
record lives only in the current browser, separate from the inactive scripts
library. Searching, opening the list, and remembering a revision do not
contact Greasy Fork.

**Check … for updates** requests the listing's history once. A new revision
with the same version label is displayed as such, and the remembered
revision does not change until you choose **Remember newer revision**. An
older latest listing never silently rolls the baseline back. **Unfollow**
removes the local baseline; it does not touch scripts, downloads or site
permissions. Follows are limited to 48 and are not in userscript backups.

## Search ScriptCat instead

Choose **ScriptCat** in **Catalog source**, then press **Search ScriptCat**.
Neither changing the provider nor typing sends a request. A submitted search
uses one public, anonymous metadata request with no fan-out to Greasy Fork.
The request follows the [provider's published frontend listing contract](https://github.com/scriptscat/scriptlist-frontend/blob/3c74c819fcc417c18c42f123bf72bb8c0deb8e8c/src/lib/api/services/scripts/scripts.ts).
The packaged browser fixture can test the actual API with
MFGX_SCRIPTCAT_LIVE=1. Results carry provider attribution and an explicit
listing link, not an install link. Workshop does not assume cross-provider
identity from matching names; revision checks and local follows are still
Greasy Fork-specific. No executable content or listing assets are fetched.


### Check ScriptCat releases

Choose **Check ScriptCat versions** from a ScriptCat search result. One
anonymous metadata request reads the first twenty versions listed by its
[published frontend contract](https://github.com/scriptscat/scriptlist-frontend/blob/3c74c819fcc417c18c42f123bf72bb8c0deb8e8c/src/lib/api/services/scripts/scripts.ts).
Workshop keeps the provider's revision ID and stable/prerelease label
separate, including when the display version is reused. It does not
follow, install, or fetch script files, and it refuses unexpected source
in a metadata response. Use the separate **Review version history on
ScriptCat** link for additional pages. There is no background polling.
A channel label is provider metadata, not a compatibility or safety claim.

## Compare two public script catalogs

Choose **Compare Greasy Fork and ScriptCat** to opt in. Before submitting,
Workshop shows both destinations. A search makes one anonymous metadata
request to each and displays each provider's available listings as soon
as it responds. If either provider errors or is rate-limited, the other
provider's results stay available with a separate status.

The provider identity stays attached to each listing. Two providers can
publish the same title or numeric ID; Workshop does not pretend that these
are the same script. No script sources, previews, permissions, credentials,
or installation state are requested. GitHub repository search remains
separate. The local packaged fixture can additionally use the real two
listing APIs with `MFGX_PAIRED_CATALOG_LIVE=1`.

## GitHub repository discovery

Choose **GitHub repositories** to search public repositories tagged
userscript. An explicit search sends one anonymous query to the
[GitHub repository search API](https://docs.github.com/en/rest/search/search#search-repositories),
with a 12-result limit. Results link to repository pages, not installer or
source-file URLs. Any license shown is GitHub's repository-level metadata,
not a claim about all scripts or resources in that repository. Missing
licenses stay unknown. Searches are not shared with other providers.
Repository discovery does not browse gists, enumerate scripts inside a
repository, or claim equivalence between a repository and a script listing.


## GitLab repository discovery

Choose **GitLab repositories** for a separate anonymous search of public
projects on GitLab.com. It uses the official
[Projects API](https://docs.gitlab.com/api/projects/#list-all-projects)
once after submission and displays at most 12 canonical repository links,
including projects in subgroups. No credentials, script files, other
provider requests or repository installation are involved. A match only
means the terms appear in the repository search; it does not establish
userscript compatibility, version, license or safety. Unknown license is
labeled explicitly.


## Save links for later

Choose **Save listing** on any supported result to keep its named provider and
canonical listing link in this browser. Find them in **Saved listings**. A
bookmark never follows revisions, loads code, or requires a provider account;
reopen the original listing explicitly when ready. Removing a bookmark does
not remove the script or affect the provider. The shelf is bounded to 48
listings and is separate from the inactive script library and its backups.

**Filter saved listings** matches words in the saved name and provider,
not the script source. Filtering is local to the current tab: it does not
change your bookmarks, cancel a metadata check, or send any requests.

**Back up or restore saved listings** saves all bookmarks, including those
hidden by a filter, in a local JSON file. Treat it as private if your own
labels are sensitive. It contains listing addresses, names and providers,
not scripts, provider receipts, or permissions. Opening a backup previews
its entries as text. **Add reviewed listings** keeps existing names and
order, skips repeat URLs, and appends new entries in backup order. If the
full import cannot fit, it adds nothing. No provider is contacted.

### Paste a listing link

Use **Saved listings > Add a listing link** to bookmark a known page with
your own label, including a canonical
[OpenUserJS script page](https://github.com/OpenUserJs/OpenUserJS.org/blob/1c7c6fb7626348fa630240175397289fff678a46/routes.js)
or [GitHub Gist](https://docs.github.com/en/get-started/writing-on-github/editing-and-sharing-content-with-gists/creating-gists).
The saved row is marked as user-added, not verified. URL structure is
checked locally; the page and its visibility are not verified. No
installer, raw code, credentials, query, fragment, or other host is
accepted. Existing labels are kept on duplicate URLs. Saving or reopening
the shelf does not fetch, follow, install, export or sync anything.

For a saved OpenUserJS listing, **Check OpenUserJS metadata** makes one request
to the exact public metadata endpoint for that listing, without cookies,
redirects, or a referrer. It shows the public name, declared version and
license, and description as plain text. Canceling stops the local check;
a request already sent cannot be recalled. The result is temporary, never
changes your saved label, and does not establish the code's identity, license
rights, compatibility, or safety. The feature does not search either provider,
follow a script, fetch executable source, or open another site.
