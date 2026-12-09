# Workshop chapter draft

From the MediaForge sidebar on the source tab, open **Script Workshop**,
then **DownloadAllContent → Save selected chapters**. Select text on the
source page, read and review it in Workshop, optionally edit its title,
and add it to the draft. Repeat on another page of the same source tab.
Move or remove entries, then explicitly download one UTF-8 text file.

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
reads the page's declared rel=next links only. If all declarations identify
one different page on the same origin, Workshop shows that exact URL.
Press **Open reviewed next page** to ask the source tab to navigate.
The source frame rechecks its current URL and the declaration immediately
before opening. No prefetch, new tab, or content capture happens during
review. The site can still redirect normally after you authorize navigation.

Windows packaged tests refused changed, conflicting, and cross-origin
links and kept the draft after valid navigation. Chromium additionally
followed the declared next link on the [official Python tutorial](https://docs.python.org/3/tutorial/introduction.html)
only after separate review and confirmation. Set MFGX_NEXT_LIVE=1
for this optional live check. Automatic infinite scrolling, running
Pagetual's script, and custom site rules are not part of this route.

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
