# Workshop chapter draft

From the MediaForge sidebar on the source tab, open **Script Workshop**,
then **DownloadAllContent → Save selected chapters**. Select text on the
source page, read and review it in Workshop, optionally edit its title,
and add it to the draft. Repeat on another page of the same source tab.
Move or remove entries, then explicitly download one UTF-8 text file.

Add or discard the current preview before reading another passage.
Requesting a second read never replaces the preview, even after the source
page changes. **Discard chapter preview** clears only the unadded text and
its title, leaving the ordered draft intact.

No automatic fetching, sessions, links, checkout data, scripts or
dependencies are imported. A user-initiated read uses the top document’s
active selection only and refuses text in editors, empty or oversized
selections, and other extension documents. The draft is temporary and
only in the current Workshop tab. It holds up to 12 passages and
preserves selected line breaks, not HTML layout or embedded media.

This is a first-party one-tab route for ordered selected text. It is not
a DownloadAllContent port, automatic chapter pagination, source-specific
rule support, or preservation of an entire website.

## Read a main article without selecting it by hand

On a page with exactly one visible HTML article, choose **Read the main
article**. It collects visible headings, paragraphs, list items, captions,
quotes and preformatted text, keeping ordinary paragraph and line breaks.
It leaves out navigation, sidebars, forms/editors, and hidden subtrees. It
never reads embedded frames or follows links. Review and Add are still
separate from Download. If the page has no unique article or is too complex
for the bounded reader, select a passage instead.

## Review the next page without prefetching

In the chapter panel, open **Review the site's next-page link**. Workshop
reads the page's declared rel=next links by default. If all declarations identify
one different page on the same origin, Workshop shows that exact URL.
Press **Open reviewed next page** to ask the source tab to navigate.
The source frame rechecks its current URL and the declaration immediately
before opening. No prefetch, new tab, or content capture happens during
review. The site can still redirect normally after you authorize navigation.

Choose **Open and preview the next article** to combine that same reviewed
navigation with a text preview. Workshop waits for the exact approved page
in the source tab, then offers the normal review step without adding a
chapter automatically. It will not capture an unexpected redirect. You can
stop waiting without changing your draft; the page may still finish loading.
The wait is bounded, and only starts after you choose this action.
The packaged browser fixture checks exact text, an unexpected redirect,
explicit cancellation, and no destination request before confirmation.
The disposable Firefox test build also previews the exact local destination
and confirms that the existing draft is unchanged.
Set `MFGX_NEXT_PREVIEW_LIVE=1` to also check the official Python tutorial.
In the live Chromium check, the [virtual-environment chapter](https://docs.python.org/3/tutorial/venv.html)
opened and previewed [What Now?](https://docs.python.org/3/tutorial/whatnow.html).
The longer control-flow chapter opened correctly but was too complex for
the bounded reader, so it offered the manual-selection route instead.
Unlike [Pagetual's configurable pagination](https://github.com/hoothin/UserScripts/blob/master/Pagetual/README.md),
this flow does not stitch pages, run site rules, or preload a destination.

Windows packaged tests refused changed, conflicting, and cross-origin
links and kept the draft after valid navigation. Chromium additionally
followed the declared next link on the [official Python tutorial](https://docs.python.org/3/tutorial/introduction.html)
only after separate review and confirmation. Set MFGX_NEXT_LIVE=1
for this optional live check. Automatic infinite scrolling and running
Pagetual's script are not part of this route.

### Stage an example selector from a local Pagetual collection

From the source tab, open Workshop, choose **Review a Pagetual rule
collection**, and pick the local JSON file. For a simple next link with a
complete example address, **Use example selector** fills in the anchor
ID or class. **Find the next-page link** checks only if the open source tab
matches that exact address. Review the same-origin destination separately
before opening it. The file's URL expression, article selector, and hooks
are never evaluated, and changing the collection clears the staged review.
Manual selector entry is still available for other documents. Repeated
visible matching links, such as the same Next link above and below a
chapter, are accepted only when all lead to exactly the same reviewed
address. A conflicting link stops the review. This is a
single-page handoff, not a rule engine or an automatic paginator.

## Read reviewed chapters offline

Choose **Download offline reader** to save a self-contained HTML file in
the draft's current order, or keep using the unchanged UTF-8 text download.
The reader has keyboard-friendly contents and return links and uses the
browser's light or dark preference. Only reviewed text, chapter titles and
plain-text source hostnames are copied. Source markup is literal text;
the reader has no scripts, remote links, images, embedded pages or network
dependencies. This does not mirror a site or download unreviewed chapters.


### Semantic documentation pages

If there is no visible semantic article, Workshop accepts exactly one visible
HTML main or ARIA main landmark. It refuses competing main regions and keeps
navigation, sidebars, hidden regions and editors out of the reviewed text.
It opens no other page until you review the site's declared destination and
choose to open it. This is not automatic pagination or all-site extraction.

On the live [Python 3.14 tutorial](https://docs.python.org/3.14/tutorial/appetite.html),
the preceding build refused the page because it has no article element. The
candidate showed the reviewed main text, then navigated to the next chapter only
after explicit selection. No chapter was silently stored. The hosted browser
fixture separately exercises hidden, editor and ambiguous-main cases.
