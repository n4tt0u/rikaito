# Third-party notices

rikaito's own code and documentation are under the [MIT License](LICENSE). The MIT license for rikaito does not relicense third-party software or assets. This document describes the JavaScript bundled in this source tree. Locked development and Rust dependencies are not copies of their source distributions; see **Binary packages** below before distributing a built executable.

## Mermaid

- Bundled artifact: [web/vendor/mermaid.min.js](web/vendor/mermaid.min.js).
- Based on **Mermaid 10.9.8** ([published npm package](https://registry.npmjs.org/mermaid/-/mermaid-10.9.8.tgz)). This copy is modified: rikaito replaces the numeric entity decoder inside @braintree/sanitize-url, not the rest of the URL handling or the ELK worker. See the [source, exact byte edits and verification steps](third-party/mermaid/decoder/README.md).
- Original npm UMD SHA-256: `8d607d7ef1d077a8aa202e18e62212bfa992c68bfeabc5cf45d51a128fe6675d`.
- Vendored UMD SHA-256: `e066c8666a47c93686907e351326aa0802e65d9128c07780e867e21498529fa9`.
- Upstream source: [Mermaid's npm source commit](https://github.com/mermaid-js/mermaid/tree/49c1a1c7d1faa995b07cc7224543bd0d9a7a9e70). The npm tarball for this version does not include a LICENSE file. The [Mermaid MIT notice](web/vendor/MERMAID-LICENSE.txt) is copied verbatim from that commit.
- [Bundled JavaScript dependencies, licenses, and inventory method](third-party/mermaid/dependencies/README.md).
- [Generated code, glyphs, and upstream adaptations](third-party/mermaid/dependencies/supplement/README.md).
- [ELK/elkjs, corresponding source, and notices](third-party/mermaid/elk/README.md).
- [Cytoscape.js inline adaptations and embedded C4 assets](third-party/mermaid/inline/README.md).

## Binary packages

This candidate is for source publication. A ready-built rikaito executable embeds the Mermaid JavaScript; it must be distributed with the applicable notices and source information above. In addition, review the Rust code actually included for each target and release configuration and accompany the package with the applicable Rust dependency copyright notices and licenses. A locked dependency list or the application MIT notice alone is not that distribution's notice bundle.

