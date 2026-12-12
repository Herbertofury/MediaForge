# SearchJumper collection preview

MediaForge previews a local grouped SearchJumper JSON file without enabling or permanently importing an engine. It reports simple keyword shapes, static HTTPS bookmark shapes, advanced or unsupported entries, and invalid entries. These are shape checks, not endorsements or reachability checks. A reviewed source file is not persisted or modified.

The preview shows bounded labels and normalized hostnames as text. It does not navigate, load icons, or echo imported destination paths, request headers, form actions, or template values. File reading, UTF-8 decoding and structural analysis run in an on-demand worker, with 512 KiB, 128-group and 1,200-entry limits. Results show 24 entries per page. Selecting a replacement clears the old result and stops pending work.

Primary sources: [SearchJumper schema at the reviewed revision](https://github.com/hoothin/SearchJumper/blob/1d58de1ccd563c54f9fa72a7d38515af65aac34b/schema.json) and [Hoothin's separately MIT-licensed SearchJumperEngines collection](https://github.com/hoothin/SearchJumperEngines/blob/main/LICENSE). Static tests used these exact Git blobs without contacting any destination:

| Collection | Blob | Keyword shapes | Bookmark shapes | Advanced | Invalid |
| --- | --- | ---: | ---: | ---: | ---: |
| AI English | `83813e77f1dfaf7cc9dae51e4266f3b488e8eb73` | 6 | 76 | 5 | 2 |
| Image English | `37dde6a65cbae6cea5f655974ea422f39f5f669c` | 36 | 5 | 39 | 5 |
| Misc English | `0bb110feae935bbd40cc638b887697a274678768` | 24 | 848 | 193 | 2 |

The source bundles are not distributed. Arbitrary custom destinations, persistent import/apply, export, form controls, image-byte transfers, POST, suggestions, and original/hybrid execution are not provided by this preview.

## Explicit search for recognized templates

A literal match for one compiled-in Google, DuckDuckGo, or English Wikipedia keyword template gets a **Review search** button. It does not get an imported link. The review shows the edited words, host and path. A second action opens that one HTTPS search without a referrer, with the text encoded as one value. Changing words or files, changing pages of results, or canceling drops the review. Unknown hosts, different paths, extra query parameters and advanced entries stay preview-only. Nothing persists and no provider is contacted before the send action.
