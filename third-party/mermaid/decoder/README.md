# Local change to Mermaid 10.9.8

The bundled UMD is derived from [Mermaid 10.9.8 on npm](https://registry.npmjs.org/mermaid/-/mermaid-10.9.8.tgz). The original numeric entity conversion inside [@braintree/sanitize-url 6.0.4](../dependencies/licenses/braintree-sanitize-url-6.0.4.txt) referred to an example whose history includes a public snippet with no separate license notice. We replaced that conversion rather than inferring a grant from the snippet's publication. The [historical attribution](../dependencies/supplement/README.md) is retained for context.

The [local helper](decoder.js) is covered by [rikaito’s MIT license](../../../LICENSE). It walks the text by cursor, copies literal spans, scans ASCII word characters, consumes an optional semicolon and emits one UTF-16 code unit per recognized token. It retains the surrounding package’s control filter and numeric coercion. It does not reuse the earlier replacement callback or its token expression. This is a reviewed compatibility rewrite, not a claim of a formal clean-room process. No other third-party code is relicensed. In particular, the ELK worker is unchanged.

## Reproduce from the verified npm file

1. Obtain the [npm archive](https://registry.npmjs.org/mermaid/-/mermaid-10.9.8.tgz). The archive integrity value is recorded in the [upstream inventory](../dependencies/inventory.json). Extract `package/dist/mermaid.min.js` **outside** the project. No install or package script is needed.
2. From the project root, use Node.js to check the file already bundled here. Substitute the extracted file’s actual path for `path/to/package/dist/mermaid.min.js`.

```sh
node third-party/mermaid/decoder/apply.cjs --check path/to/package/dist/mermaid.min.js web/vendor/mermaid.min.js
```

For a separate output, use `--create` instead of `--check` and supply a new destination filename. The tool refuses to overwrite an existing destination. Neither mode executes the supplied JavaScript.

[patch.json](patch.json) uses zero-based byte offsets relative to the original npm file, not character offsets. The first edit drops the previous token expression; the second replaces the previous function with the exact UTF-8 bytes of `decoder.js`, including its boundary newlines. [apply.cjs](apply.cjs) checks the whole input, both removed spans, the local source and the complete derived output. The removed text is not carried in this patch. A different upstream build requires a fresh review, not a blind patch.

- npm UMD SHA-256: `8d607d7ef1d077a8aa202e18e62212bfa992c68bfeabc5cf45d51a128fe6675d`
- Vendored UMD SHA-256: `e066c8666a47c93686907e351326aa0802e65d9128c07780e867e21498529fa9`

The npm package hash and the derived UMD hash refer to different artifacts. See the [top-level third-party notices](../../../THIRD_PARTY_NOTICES.md).
