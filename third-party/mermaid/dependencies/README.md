# Mermaid 10.9.8 — dependency notices

These notices describe the upstream [Mermaid 10.9.8 UMD distribution](https://registry.npmjs.org/mermaid/-/mermaid-10.9.8.tgz) (`dist/mermaid.min.js`). Mermaid itself uses the [MIT license](licenses/mermaid.txt), from the [upstream source at the release commit](https://github.com/mermaid-js/mermaid/blob/49c1a1c7d1faa995b07cc7224543bd0d9a7a9e70/LICENSE). Third-party code retains its own terms. This inventory does not relicense any component.

Original npm UMD SHA-256: `8d607d7ef1d077a8aa202e18e62212bfa992c68bfeabc5cf45d51a128fe6675d`.

The [local decoder change](../decoder/README.md) replaces the upstream numeric entity helper; the shipped UMD is not a byte-for-byte copy. Its SHA-256 is `e066c8666a47c93686907e351326aa0802e65d9128c07780e867e21498529fa9`.

## Scope and verification

- The [pinned lockfile](https://github.com/mermaid-js/mermaid/blob/49c1a1c7d1faa995b07cc7224543bd0d9a7a9e70/pnpm-lock.yaml) and [build config](https://github.com/mermaid-js/mermaid/blob/49c1a1c7d1faa995b07cc7224543bd0d9a7a9e70/.vite/build.ts) identify a conservative set of **102 npm package versions**. This includes the non-type runtime dependencies of `packages/mermaid`, the `js-yaml` import in [frontmatter.ts](https://github.com/mermaid-js/mermaid/blob/49c1a1c7d1faa995b07cc7224543bd0d9a7a9e70/packages/mermaid/src/diagram-api/frontmatter.ts), and their locked ordinary/optional dependencies, excluding `@types/*`. The UMD build externalizes `require`, `fs` and `path`. The additional dependency exclusions in the core-only build do not apply to this UMD file.
- This is not an exact list of modules retained after tree shaking. The published file has no source map. Some entries are included out of caution and may be unused; generated or copied code can also exist outside the package graph. See the separate notices for additional components, inline adaptations and ELK source information.
- [Inventory and hashes](inventory.json) lists the npm tarball, lockfile integrity, dependency edges and SHA-256 of each notice. All 102 archives were checked against the lockfile. Unless noted, license texts are unaltered bytes from the package archive. Byte-identical files are shared. The conditions column summarizes the package field; read the complete text for additional terms or credits, including D3’s embedded notices.
- For **21 micromark packages**, the published readmes each credit Titus Wormer and link to the shared MIT license. Each readme matches the corresponding file at the npm gitHead revision byte for byte. The [shared text](https://github.com/micromark/micromark/blob/94b7679646bc0221899bba034f52f4abb3700f81/license) is taken from that revision; package versions below come from the locked, verified npm archives, not the earlier version fields at gitHead.
- [dagre-d3-es 7.0.13](licenses/dagre-d3-es-7.0.13.txt) includes attribution for dagre-d3, dagre and graphlib. The [Cytoscape patch](https://github.com/mermaid-js/mermaid/blob/49c1a1c7d1faa995b07cc7224543bd0d9a7a9e70/patches/cytoscape@3.28.1.patch) changes package entry points, not the text of its license. DOMPurify’s full dual-license notice is preserved.

## Packages

| Package and tarball | Source | Declared terms | Notice |
| --- | --- | --- | --- |
| [`@braintree/sanitize-url@6.0.4`](https://registry.npmjs.org/@braintree/sanitize-url/-/sanitize-url-6.0.4.tgz) | direct | MIT | [text](licenses/braintree-sanitize-url-6.0.4.txt) |
| [`argparse@2.0.1`](https://registry.npmjs.org/argparse/-/argparse-2.0.1.tgz) | transitive | Python-2.0 | [text](licenses/argparse-2.0.1.txt) |
| [`character-entities@2.0.2`](https://registry.npmjs.org/character-entities/-/character-entities-2.0.2.tgz) | transitive | MIT | [text](licenses/character-entities-2.0.2.txt) |
| [`commander@7.2.0`](https://registry.npmjs.org/commander/-/commander-7.2.0.tgz) | transitive | MIT | [text](licenses/commander-7.2.0.txt) |
| [`commander@8.3.0`](https://registry.npmjs.org/commander/-/commander-8.3.0.tgz) | transitive | MIT | [text](licenses/commander-7.2.0.txt) |
| [`cose-base@1.0.3`](https://registry.npmjs.org/cose-base/-/cose-base-1.0.3.tgz) | transitive | MIT | [text](licenses/cose-base-1.0.3.txt) |
| [`cytoscape-cose-bilkent@4.1.0`](https://registry.npmjs.org/cytoscape-cose-bilkent/-/cytoscape-cose-bilkent-4.1.0.tgz) | direct | MIT | [text](licenses/cytoscape-cose-bilkent-4.1.0.txt) |
| [`cytoscape@3.28.1`](https://registry.npmjs.org/cytoscape/-/cytoscape-3.28.1.tgz) | direct | MIT | [text](licenses/cytoscape-3.28.1.txt) |
| [`d3-array@2.12.1`](https://registry.npmjs.org/d3-array/-/d3-array-2.12.1.tgz) | transitive | BSD-3-Clause | [text](licenses/d3-array-2.12.1.txt) |
| [`d3-array@3.2.4`](https://registry.npmjs.org/d3-array/-/d3-array-3.2.4.tgz) | transitive | ISC | [text](licenses/d3-array-3.2.4.txt) |
| [`d3-axis@3.0.0`](https://registry.npmjs.org/d3-axis/-/d3-axis-3.0.0.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-brush@3.0.0`](https://registry.npmjs.org/d3-brush/-/d3-brush-3.0.0.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-chord@3.0.1`](https://registry.npmjs.org/d3-chord/-/d3-chord-3.0.1.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-color@3.1.0`](https://registry.npmjs.org/d3-color/-/d3-color-3.1.0.tgz) | transitive | ISC | [text](licenses/d3-color-3.1.0.txt) |
| [`d3-contour@4.0.2`](https://registry.npmjs.org/d3-contour/-/d3-contour-4.0.2.tgz) | transitive | ISC | [text](licenses/d3-contour-4.0.2.txt) |
| [`d3-delaunay@6.0.4`](https://registry.npmjs.org/d3-delaunay/-/d3-delaunay-6.0.4.tgz) | transitive | ISC | [text](licenses/d3-delaunay-6.0.4.txt) |
| [`d3-dispatch@3.0.1`](https://registry.npmjs.org/d3-dispatch/-/d3-dispatch-3.0.1.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-drag@3.0.0`](https://registry.npmjs.org/d3-drag/-/d3-drag-3.0.0.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-dsv@3.0.1`](https://registry.npmjs.org/d3-dsv/-/d3-dsv-3.0.1.tgz) | transitive | ISC | [text](licenses/d3-dsv-3.0.1.txt) |
| [`d3-ease@3.0.1`](https://registry.npmjs.org/d3-ease/-/d3-ease-3.0.1.tgz) | transitive | BSD-3-Clause | [text](licenses/d3-ease-3.0.1.txt) |
| [`d3-fetch@3.0.1`](https://registry.npmjs.org/d3-fetch/-/d3-fetch-3.0.1.tgz) | transitive | ISC | [text](licenses/d3-fetch-3.0.1.txt) |
| [`d3-force@3.0.0`](https://registry.npmjs.org/d3-force/-/d3-force-3.0.0.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-format@3.1.0`](https://registry.npmjs.org/d3-format/-/d3-format-3.1.0.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-geo@3.1.0`](https://registry.npmjs.org/d3-geo/-/d3-geo-3.1.0.tgz) | transitive | ISC | [text](licenses/d3-geo-3.1.0.txt) |
| [`d3-hierarchy@3.1.2`](https://registry.npmjs.org/d3-hierarchy/-/d3-hierarchy-3.1.2.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-interpolate@3.0.1`](https://registry.npmjs.org/d3-interpolate/-/d3-interpolate-3.0.1.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-path@1.0.9`](https://registry.npmjs.org/d3-path/-/d3-path-1.0.9.tgz) | transitive | BSD-3-Clause | [text](licenses/d3-path-1.0.9.txt) |
| [`d3-path@3.1.0`](https://registry.npmjs.org/d3-path/-/d3-path-3.1.0.tgz) | transitive | ISC | [text](licenses/d3-path-3.1.0.txt) |
| [`d3-polygon@3.0.1`](https://registry.npmjs.org/d3-polygon/-/d3-polygon-3.0.1.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-quadtree@3.0.1`](https://registry.npmjs.org/d3-quadtree/-/d3-quadtree-3.0.1.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-random@3.0.1`](https://registry.npmjs.org/d3-random/-/d3-random-3.0.1.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-sankey@0.12.3`](https://registry.npmjs.org/d3-sankey/-/d3-sankey-0.12.3.tgz) | direct | BSD-3-Clause | [text](licenses/d3-sankey-0.12.3.txt) |
| [`d3-scale-chromatic@3.0.0`](https://registry.npmjs.org/d3-scale-chromatic/-/d3-scale-chromatic-3.0.0.tgz) | transitive | ISC | [text](licenses/d3-scale-chromatic-3.0.0.txt) |
| [`d3-scale@4.0.2`](https://registry.npmjs.org/d3-scale/-/d3-scale-4.0.2.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-selection@3.0.0`](https://registry.npmjs.org/d3-selection/-/d3-selection-3.0.0.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-shape@1.3.7`](https://registry.npmjs.org/d3-shape/-/d3-shape-1.3.7.tgz) | transitive | BSD-3-Clause | [text](licenses/d3-shape-1.3.7.txt) |
| [`d3-shape@3.2.0`](https://registry.npmjs.org/d3-shape/-/d3-shape-3.2.0.tgz) | transitive | ISC | [text](licenses/d3-color-3.1.0.txt) |
| [`d3-time-format@4.1.0`](https://registry.npmjs.org/d3-time-format/-/d3-time-format-4.1.0.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-time@3.1.0`](https://registry.npmjs.org/d3-time/-/d3-time-3.1.0.tgz) | transitive | ISC | [text](licenses/d3-color-3.1.0.txt) |
| [`d3-timer@3.0.1`](https://registry.npmjs.org/d3-timer/-/d3-timer-3.0.1.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-transition@3.0.1`](https://registry.npmjs.org/d3-transition/-/d3-transition-3.0.1.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3-zoom@3.0.0`](https://registry.npmjs.org/d3-zoom/-/d3-zoom-3.0.0.tgz) | transitive | ISC | [text](licenses/d3-axis-3.0.0.txt) |
| [`d3@7.8.5`](https://registry.npmjs.org/d3/-/d3-7.8.5.tgz) | direct | ISC | [text](licenses/d3-array-3.2.4.txt) |
| [`d3@7.9.0`](https://registry.npmjs.org/d3/-/d3-7.9.0.tgz) | direct | ISC | [text](licenses/d3-array-3.2.4.txt) |
| [`dagre-d3-es@7.0.13`](https://registry.npmjs.org/dagre-d3-es/-/dagre-d3-es-7.0.13.tgz) | direct | MIT | [text](licenses/dagre-d3-es-7.0.13.txt) |
| [`dayjs@1.11.10`](https://registry.npmjs.org/dayjs/-/dayjs-1.11.10.tgz) | direct | MIT | [text](licenses/dayjs-1.11.10.txt) |
| [`debug@4.3.4`](https://registry.npmjs.org/debug/-/debug-4.3.4.tgz) | transitive | MIT | [text](licenses/debug-4.3.4.txt) |
| [`decode-named-character-reference@1.0.2`](https://registry.npmjs.org/decode-named-character-reference/-/decode-named-character-reference-1.0.2.tgz) | transitive | MIT | [text](licenses/decode-named-character-reference-1.0.2.txt) |
| [`delaunator@5.0.1`](https://registry.npmjs.org/delaunator/-/delaunator-5.0.1.tgz) | transitive | ISC | [text](licenses/delaunator-5.0.1.txt) |
| [`dequal@2.0.3`](https://registry.npmjs.org/dequal/-/dequal-2.0.3.tgz) | transitive | MIT | [text](licenses/dequal-2.0.3.txt) |
| [`diff@5.1.0`](https://registry.npmjs.org/diff/-/diff-5.1.0.tgz) | transitive | BSD-3-Clause | [text](licenses/diff-5.1.0.txt) |
| [`dompurify@3.4.2`](https://registry.npmjs.org/dompurify/-/dompurify-3.4.2.tgz) | direct | (MPL-2.0 OR Apache-2.0) | [text](licenses/dompurify-3.4.2.txt) |
| [`elkjs@0.9.2`](https://registry.npmjs.org/elkjs/-/elkjs-0.9.2.tgz) | direct | EPL-2.0 | [text](licenses/elkjs-0.9.2.txt) |
| [`has-flag@4.0.0`](https://registry.npmjs.org/has-flag/-/has-flag-4.0.0.tgz) | transitive | MIT | [text](licenses/has-flag-4.0.0.txt) |
| [`heap@0.2.7`](https://registry.npmjs.org/heap/-/heap-0.2.7.tgz) | transitive | MIT | [text](licenses/heap-0.2.7.txt) |
| [`iconv-lite@0.6.3`](https://registry.npmjs.org/iconv-lite/-/iconv-lite-0.6.3.tgz) | transitive | MIT | [text](licenses/iconv-lite-0.6.3.txt) |
| [`internmap@1.0.1`](https://registry.npmjs.org/internmap/-/internmap-1.0.1.tgz) | transitive | ISC | [text](licenses/internmap-1.0.1.txt) |
| [`internmap@2.0.3`](https://registry.npmjs.org/internmap/-/internmap-2.0.3.tgz) | transitive | ISC | [text](licenses/internmap-1.0.1.txt) |
| [`js-yaml@4.1.0`](https://registry.npmjs.org/js-yaml/-/js-yaml-4.1.0.tgz) | import | MIT | [text](licenses/js-yaml-4.1.0.txt) |
| [`katex@0.16.45`](https://registry.npmjs.org/katex/-/katex-0.16.45.tgz) | direct | MIT | [text](licenses/katex-0.16.45.txt) |
| [`khroma@2.1.0`](https://registry.npmjs.org/khroma/-/khroma-2.1.0.tgz) | direct | MIT (license file) | [text](licenses/khroma-2.1.0.txt) |
| [`kleur@4.1.5`](https://registry.npmjs.org/kleur/-/kleur-4.1.5.tgz) | transitive | MIT | [text](licenses/dequal-2.0.3.txt) |
| [`layout-base@1.0.2`](https://registry.npmjs.org/layout-base/-/layout-base-1.0.2.tgz) | transitive | MIT | [text](licenses/layout-base-1.0.2.txt) |
| [`lodash-es@4.18.1`](https://registry.npmjs.org/lodash-es/-/lodash-es-4.18.1.tgz) | direct | MIT | [text](licenses/lodash-es-4.18.1.txt) |
| [`lodash@4.18.1`](https://registry.npmjs.org/lodash/-/lodash-4.18.1.tgz) | transitive | MIT | [text](licenses/lodash-es-4.18.1.txt) |
| [`mdast-util-from-markdown@1.3.1`](https://registry.npmjs.org/mdast-util-from-markdown/-/mdast-util-from-markdown-1.3.1.tgz) | direct | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`mdast-util-to-string@3.2.0`](https://registry.npmjs.org/mdast-util-to-string/-/mdast-util-to-string-3.2.0.tgz) | transitive | MIT | [text](licenses/character-entities-2.0.2.txt) |
| [`micromark-core-commonmark@1.1.0`](https://registry.npmjs.org/micromark-core-commonmark/-/micromark-core-commonmark-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-factory-destination@1.1.0`](https://registry.npmjs.org/micromark-factory-destination/-/micromark-factory-destination-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-factory-label@1.1.0`](https://registry.npmjs.org/micromark-factory-label/-/micromark-factory-label-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-factory-space@1.1.0`](https://registry.npmjs.org/micromark-factory-space/-/micromark-factory-space-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-factory-title@1.1.0`](https://registry.npmjs.org/micromark-factory-title/-/micromark-factory-title-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-factory-whitespace@1.1.0`](https://registry.npmjs.org/micromark-factory-whitespace/-/micromark-factory-whitespace-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-character@1.2.0`](https://registry.npmjs.org/micromark-util-character/-/micromark-util-character-1.2.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-chunked@1.1.0`](https://registry.npmjs.org/micromark-util-chunked/-/micromark-util-chunked-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-classify-character@1.1.0`](https://registry.npmjs.org/micromark-util-classify-character/-/micromark-util-classify-character-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-combine-extensions@1.1.0`](https://registry.npmjs.org/micromark-util-combine-extensions/-/micromark-util-combine-extensions-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-decode-numeric-character-reference@1.1.0`](https://registry.npmjs.org/micromark-util-decode-numeric-character-reference/-/micromark-util-decode-numeric-character-reference-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-decode-string@1.1.0`](https://registry.npmjs.org/micromark-util-decode-string/-/micromark-util-decode-string-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-encode@1.1.0`](https://registry.npmjs.org/micromark-util-encode/-/micromark-util-encode-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-html-tag-name@1.2.0`](https://registry.npmjs.org/micromark-util-html-tag-name/-/micromark-util-html-tag-name-1.2.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-normalize-identifier@1.1.0`](https://registry.npmjs.org/micromark-util-normalize-identifier/-/micromark-util-normalize-identifier-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-resolve-all@1.1.0`](https://registry.npmjs.org/micromark-util-resolve-all/-/micromark-util-resolve-all-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-sanitize-uri@1.2.0`](https://registry.npmjs.org/micromark-util-sanitize-uri/-/micromark-util-sanitize-uri-1.2.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-subtokenize@1.1.0`](https://registry.npmjs.org/micromark-util-subtokenize/-/micromark-util-subtokenize-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-symbol@1.1.0`](https://registry.npmjs.org/micromark-util-symbol/-/micromark-util-symbol-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark-util-types@1.1.0`](https://registry.npmjs.org/micromark-util-types/-/micromark-util-types-1.1.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`micromark@3.2.0`](https://registry.npmjs.org/micromark/-/micromark-3.2.0.tgz) | transitive | MIT | [text](licenses/mdast-util-from-markdown-1.3.1.txt) |
| [`mri@1.2.0`](https://registry.npmjs.org/mri/-/mri-1.2.0.tgz) | transitive | MIT | [text](licenses/dequal-2.0.3.txt) |
| [`ms@2.1.2`](https://registry.npmjs.org/ms/-/ms-2.1.2.tgz) | transitive | MIT | [text](licenses/ms-2.1.2.txt) |
| [`non-layered-tidy-tree-layout@2.0.2`](https://registry.npmjs.org/non-layered-tidy-tree-layout/-/non-layered-tidy-tree-layout-2.0.2.tgz) | direct | MIT | [text](licenses/non-layered-tidy-tree-layout-2.0.2.txt) |
| [`robust-predicates@3.0.2`](https://registry.npmjs.org/robust-predicates/-/robust-predicates-3.0.2.tgz) | transitive | Unlicense | [text](licenses/robust-predicates-3.0.2.txt) |
| [`rw@1.3.3`](https://registry.npmjs.org/rw/-/rw-1.3.3.tgz) | transitive | BSD-3-Clause | [text](licenses/rw-1.3.3.txt) |
| [`sade@1.8.1`](https://registry.npmjs.org/sade/-/sade-1.8.1.tgz) | transitive | MIT | [text](licenses/sade-1.8.1.txt) |
| [`safer-buffer@2.1.2`](https://registry.npmjs.org/safer-buffer/-/safer-buffer-2.1.2.tgz) | transitive | MIT | [text](licenses/safer-buffer-2.1.2.txt) |
| [`stylis@4.3.1`](https://registry.npmjs.org/stylis/-/stylis-4.3.1.tgz) | direct | MIT | [text](licenses/stylis-4.3.1.txt) |
| [`supports-color@8.1.1`](https://registry.npmjs.org/supports-color/-/supports-color-8.1.1.tgz) | transitive | MIT | [text](licenses/supports-color-8.1.1.txt) |
| [`ts-dedent@2.2.0`](https://registry.npmjs.org/ts-dedent/-/ts-dedent-2.2.0.tgz) | direct | MIT | [text](licenses/ts-dedent-2.2.0.txt) |
| [`unist-util-stringify-position@3.0.3`](https://registry.npmjs.org/unist-util-stringify-position/-/unist-util-stringify-position-3.0.3.tgz) | transitive | MIT | [text](licenses/unist-util-stringify-position-3.0.3.txt) |
| [`uuid@9.0.1`](https://registry.npmjs.org/uuid/-/uuid-9.0.1.tgz) | direct | MIT | [text](licenses/uuid-9.0.1.txt) |
| [`uvu@0.5.6`](https://registry.npmjs.org/uvu/-/uvu-0.5.6.tgz) | transitive | MIT | [text](licenses/dequal-2.0.3.txt) |
| [`web-worker@1.3.0`](https://registry.npmjs.org/web-worker/-/web-worker-1.3.0.tgz) | direct | Apache-2.0 | [text](licenses/web-worker-1.3.0.txt) |
