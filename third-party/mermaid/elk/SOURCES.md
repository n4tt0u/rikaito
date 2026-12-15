# Source downloads for ELK in Mermaid

To obtain the source, download the applicable archives below. Extract .tar.gz
and .tgz files with a tar utility; open .jar files as ZIP files. The links are
to public source repositories, Maven Central and the npm registry. No build or
account is required to read the source. The Git commit in each source URL pins
the revision; automatically generated tar archive bytes can change even when
the source tree does not. Checksums identify the downloads used for this review.

## EPL-2.0 source and build inputs

- [elkjs 0.9.2 source, including the JavaScript API, GWT entry point, linker, replacements and Gradle build](https://codeload.github.com/kieler/elkjs/tar.gz/72b471e65f5c5d7b0e94450b14c14bdf12384f82)  
  SHA-256: `0aa6b263d031fedcf28afa9ab730a2cfd6caefa5340cfca9bf33a9aef64a20d8`
- [Eclipse Layout Kernel source with the #997 fix (use this tree for the selected plugins)](https://codeload.github.com/eclipse-elk/elk/tar.gz/c6f44e8a09d092fb69cb220dd1074f543bee35c0)  
  SHA-256: `25b3d85c17efb2a4507dffc40dd02976cf536411b96bef76ee03e11b0e7607ce`
- [Eclipse Layout Kernel 0.9.0 base, for comparison](https://codeload.github.com/eclipse-elk/elk/tar.gz/03c0ceb0e9294995957fb9b21bfe84ef1814f0e6)  
  SHA-256: `4cf274bed146e857201779b6a618f46201a0a68c812b6ef09588ca78a84273f6`
- [Eclipse Xtext/Xtend libraries source tree](https://codeload.github.com/eclipse/xtext-lib/tar.gz/f0b2d120cd58c2c3387e26b99f812ef85d02466a)  
  SHA-256: `ab267077003e7bca27411d7d9df977bbc2432924dbf44793a207707a57830026`
- [Xtext Xbase 2.28.0 sources](https://repo.maven.apache.org/maven2/org/eclipse/xtext/org.eclipse.xtext.xbase.lib/2.28.0/org.eclipse.xtext.xbase.lib-2.28.0-sources.jar)  
  SHA-256: `2b35e9ccd4308f605e213371bb26f458b6a84bbd1e3a13cecaac0eba607db69f`
- [Xtend 2.28.0 sources](https://repo.maven.apache.org/maven2/org/eclipse/xtend/org.eclipse.xtend.lib/2.28.0/org.eclipse.xtend.lib-2.28.0-sources.jar)  
  SHA-256: `899f1ffb8d761f11bb5f7b74e46cdd790bd8f9bc398221cd62524eea9344d926`
- [Xtext Xbase GWT module descriptor](https://repo.maven.apache.org/maven2/org/eclipse/xtext/org.eclipse.xtext.xbase.lib.gwt/2.28.0/org.eclipse.xtext.xbase.lib.gwt-2.28.0.jar)  
  SHA-256: `de8c71b57297c83ee4448f8b2a5346bbf89a295dd43b47976c9382219c5b6785`
- [Xtend GWT module descriptor](https://repo.maven.apache.org/maven2/org/eclipse/xtend/org.eclipse.xtend.lib.gwt/2.28.0/org.eclipse.xtend.lib.gwt-2.28.0.jar)  
  SHA-256: `df1ba42d96694042275eb1aa46839689e5ba2044e20eec73baf4c49671d67c6d`

The [elkjs release](https://github.com/kieler/elkjs/releases/tag/0.9.2)
identifies ELK 0.9.0 plus [the rectpacking fix](https://github.com/eclipse-elk/elk/pull/997).
Use [elkjs at its release commit](https://github.com/kieler/elkjs/tree/72b471e65f5c5d7b0e94450b14c14bdf12384f82) and
[the patched ELK tree](https://github.com/eclipse-elk/elk/tree/c6f44e8a09d092fb69cb220dd1074f543bee35c0).
For the 640 .java, .xtend and .melk files selected by
[copyElk in build.gradle](https://github.com/kieler/elkjs/blob/72b471e65f5c5d7b0e94450b14c14bdf12384f82/build.gradle),
the only changes from the base are the three files of #997. This comparison
concerns the selected files, not the entire ELK repository. The build filters
marked regions, adds src/java-additional and src/java, generates Java, then
uses GWT. See [the GWT module](https://github.com/kieler/elkjs/blob/72b471e65f5c5d7b0e94450b14c14bdf12384f82/src/java/org/eclipse/elk/js/ElkJs.gwt.xml)
and src/js for the JavaScript facade. The Xbase library supplies ExclusiveRange.
Xtend is a declared GWT input, not necessarily retained in the optimized output.

## EPL-1.0 source and package information

- [EMF GWT Common 2.12.4 sources](https://repo.maven.apache.org/maven2/com/genmymodel/emf/gwt/emf-common/2.12.4/emf-common-2.12.4-sources.jar)  
  SHA-256: `8dfc4e97ca8eee5474927e2b0c5f3bdbd9a52dcd5dff8c0b433b1e938b843bbe`
- [EMF GWT Ecore 2.12.4 sources, including the two Xerces-derived headers](https://repo.maven.apache.org/maven2/com/genmymodel/emf/gwt/emf-ecore/2.12.4/emf-ecore-2.12.4-sources.jar)  
  SHA-256: `dd3b8c1c3bd0a27c1fbba908bcf0ff21a999148da4e68b3546bcde1dbce7b13a`
- [EMF GWT parent POM, including its license declaration](https://repo.maven.apache.org/maven2/com/genmymodel/emf/gwt/emf-parent/2.12.4/emf-parent-2.12.4.pom)  
  SHA-256: `f3688fb1dcc98b2a87893214a0cf0c1607178bbd7200071594ae7bfc26c14b0d`

These are the com.genmymodel.emf.gwt artifacts named in the elkjs build,
not newer Eclipse EMF releases. See org/eclipse/emf/ecore/xml/type/internal
in the Ecore source for DataValue.java and RegEx.java.

## Other source and reference packages

- [GWT 2.10.0 source tree](https://codeload.github.com/gwtproject/gwt/tar.gz/c32238861c4d58bc559d303ab44f91ddd4e10685)  
  SHA-256: `ec5ef9211075e81b37748e272d8df718f6434d8f95ecd9107f6860514d4ad9d1`
- [GWT user 2.10.0 sources](https://repo.maven.apache.org/maven2/org/gwtproject/gwt-user/2.10.0/gwt-user-2.10.0-sources.jar)  
  SHA-256: `731ff22188418a1dfaca30c8956ea107e87219ba7c4fb32d2f059ede317660b9`
- [GWT dev 2.10.0 compiler sources](https://repo.maven.apache.org/maven2/org/gwtproject/gwt-dev/2.10.0/gwt-dev-2.10.0-sources.jar)  
  SHA-256: `a6fa83d53ea164c26556d791369391d25280a92f5d19657eeb0c865a9af2a097`
- [Guava 31.1-jre source tree](https://codeload.github.com/google/guava/tar.gz/0a17f4a429323589396c38d8ce75ca058faa6c64)  
  SHA-256: `43c0ffa3107290cfa9be6a17670b091af098cde8baf9d7de8e19514558b30b68`
- [Guava 31.1-jre sources](https://repo.maven.apache.org/maven2/com/google/guava/guava/31.1-jre/guava-31.1-jre-sources.jar)  
  SHA-256: `8ab1853cdaf936ec88be80c17302b7c20abafbd4f54d4fb54d7011c529e3a44a`
- [Guava GWT 31.1-jre sources](https://repo.maven.apache.org/maven2/com/google/guava/guava-gwt/31.1-jre/guava-gwt-31.1-jre-sources.jar)  
  SHA-256: `d7e52f41ac6ea010787b5b3c8db7ffb54375d8d0c39c98c2badc9c38de7bf14b`
- [web-worker 1.3.0, matching cjs/browser.js](https://registry.npmjs.org/web-worker/-/web-worker-1.3.0.tgz)  
  SHA-256: `db77b38e89414e730d1afac184f6e13245ec6757d4cd4e8b53e3062657153c58`
- [browser-pack 6.1.0, matching prelude](https://registry.npmjs.org/browser-pack/-/browser-pack-6.1.0.tgz)  
  SHA-256: `13db68f814f0b0b943de116b36eee620f23eb857fba80c342791288cf0320dd1`
- [umd 3.0.3, matching wrapper template](https://registry.npmjs.org/umd/-/umd-3.0.3.tgz)  
  SHA-256: `d4af77eb6e785d8a8a5b1ffc67490807d13b432aad1a222466d8270384b8ef91`
- [Browserify 14.5.0, reference package](https://registry.npmjs.org/browserify/-/browserify-14.5.0.tgz)  
  SHA-256: `7ea41e7970b15183acac2efc98fc7b725f557c97ed617c555f798a9da9cb4adb`
- [Babel 6 license (v6.26.0)](https://raw.githubusercontent.com/babel/babel/cee4cde53e4f452d89229986b9368ecdb41e00da/LICENSE)  
  SHA-256: `f533455c5981c9213689ee68bcc54fb717d8396739781b7e30c344e94323d752`

The generated code includes GWT runtime and Java emulation code, Guava,
and the web-worker browser export. Reference packages describe build
inputs or matching code, not the precise dependency resolution of every
build tool. The full GWT SDK is not shipped here.

## Bundle provenance and generated output

- [elkjs 0.9.2 npm distribution, including both generated workers](https://registry.npmjs.org/elkjs/-/elkjs-0.9.2.tgz)  
  SHA-256: `6774dbc047318f1787cc0ea461fd3ddacddc2b2d901ac52c7fb76a7f7edf2887`
- [Mermaid 10.9.8 source](https://codeload.github.com/mermaid-js/mermaid/tar.gz/49c1a1c7d1faa995b07cc7224543bd0d9a7a9e70)  
  SHA-256: `3c9e3a34f85502026fd2077e1d5c278a8612c0bd7532f0b0a2edf91984119151`
- [Mermaid 10.9.8 npm distribution](https://registry.npmjs.org/mermaid/-/mermaid-10.9.8.tgz)  
  SHA-256: `d41f5a1593dcca5a04d44618089b72dbfb2b3b750bd5c3f20927579312c6d692`
- [Mermaid 10.9.3 baseline source, comparison only](https://codeload.github.com/mermaid-js/mermaid/tar.gz/85ec96a72d06d45cf5d2b88af6ef0aca2d16c187)  
  SHA-256: `9fd4c49f7f583c6564404c8cbb7b51f9dd24b1f461ecfaa2f123a190c7786a4b`
- [Mermaid 10.9.3 npm baseline, comparison only](https://registry.npmjs.org/mermaid/-/mermaid-10.9.3.tgz)  
  SHA-256: `d9458cd3744b9f30ebafd6afb07e075fe1def8a4d1dba486c9a4c518143692b3`

[Mermaid 10.9.8 lockfile](https://github.com/mermaid-js/mermaid/blob/49c1a1c7d1faa995b07cc7224543bd0d9a7a9e70/pnpm-lock.yaml)
and [ELK renderer](https://github.com/mermaid-js/mermaid/blob/49c1a1c7d1faa995b07cc7224543bd0d9a7a9e70/packages/mermaid/src/diagrams/flowchart/elk/flowRenderer-elk.js)
identify elkjs 0.9.2 and lib/elk.bundled.js. That npm bundle includes
lib/elk-worker.min.js. Its readable generated counterpart is lib/elk-worker.js;
neither replaces the input sources above. Mermaid further bundles and minifies
that code. The SHA-256 of dist/mermaid.min.js in 10.9.8 is
`8d607d7ef1d077a8aa202e18e62212bfa992c68bfeabc5cf45d51a128fe6675d`.
The 10.9.3 baseline used the same elkjs package and is not the shipped version.

This is a source guide, not a claim of a bit-for-bit rebuild. In particular,
the original build references a 0.9.0-SNAPSHOT metadata generator without
an immutable artifact identifier. Source trees and generated output are
identified separately for that reason.
