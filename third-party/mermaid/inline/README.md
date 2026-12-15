# Items retained from Mermaid 10.9.8

These source and license references supplement the upstream [Mermaid license](../../../web/vendor/MERMAID-LICENSE.txt). The notices do not change any third-party license or apply rikaito's own MIT license to third-party code.

## Adaptations carried by Cytoscape.js

Four attribution fragments are unchanged from Mermaid 10.9.3 to 10.9.8 and match source comments from [Cytoscape.js 3.28.1](https://github.com/cytoscape/cytoscape.js/tree/3eb3e1278c9f30b52deadc7c5b6d44df33fcc62f) after whitespace normalization. See [retained inline notices](retained-cytoscape-inline-notices.txt) and [the Cytoscape.js MIT license](cytoscape-license.txt).

For the upstream works named by those comments, the following license texts are preserved as attribution references. A reference to a standalone project does not mean the entire project or a particular reference version is included.

- [Bézier easing: original license file](https://github.com/gre/bezier-easing/blob/7f221d9cc4f0cce9b07916f569dcd8c2ba5116a9/LICENSE) ([local copy](bezier.txt)).
- [Framer: original license file](https://github.com/koenbok/Framer/blob/477b95a8433522620c553d147cea109d5213bacd/LICENSE) ([local copy](framer.txt)).
- jQuery event-derived adaptation: [jQuery 2.2.4 notice](https://github.com/jquery/jquery/blob/f5416725afefb0c8ff3beb4ed4ff4b8ab3d22f0d/LICENSE.txt) ([local copy](jquery-2.txt)); [jQuery 3.7.1 notice](https://github.com/jquery/jquery/blob/f79d5f1a337528940ab7029d4f8bbba72326f269/LICENSE.txt) ([local copy](jquery-3.txt)). The Cytoscape.js source labels the adaptation, not the exact upstream jQuery snapshot.
- The copyright and MIT permission for the Thenable adaptation are reproduced in the retained inline notices. The attribution comes directly from the Cytoscape.js source.

## Inline C4 images

The two distinct 48 × 48 PNGs are byte-identical to the PNGs in Mermaid's [C4 drawing source at the release commit](https://github.com/mermaid-js/mermaid/blob/49c1a1c7d1faa995b07cc7224543bd0d9a7a9e70/packages/mermaid/src/diagrams/c4/svgDraw.js#L203-L211). Both were already present in the [initial Mermaid C4 source addition](https://github.com/mermaid-js/mermaid/commit/015c112103fef2fa457bc2afbeb09ed76f2b4d71). The source does not give a separate attribution for them. These assets are identified as part of the upstream Mermaid distribution rather than attributed to the unrelated project whose syntax it supports.

| PNG | SHA-256 |
| --- | --- |
| Shared `person` image | `a478952c7c693ef3cdef58bcd2dfac5664701a8983aa9c935325790ec000159c` |
| `external_person` image | `390c3f36e59095c27c3649341364583d33dda4b0e2c6947bd817f2a252a1693a` |
