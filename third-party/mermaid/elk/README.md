# ELK worker in Mermaid 10.9.8: notices and source

Mermaid's browser bundle includes elkjs 0.9.2 and JavaScript generated
from Eclipse Layout Kernel (ELK) and other components. These third-party
parts retain their own licenses. The MIT license for rikaito does not
replace those licenses.

**Source availability.** Source code for the EPL-covered portions is
available under the respective Eclipse Public Licenses shown below.
Download it using these links or follow [the complete source guide](SOURCES.md)
for the exact revisions, build inputs and checksums.

Source code for these EPL-covered portions is also included in the
[corresponding source archive](elkjs-0.9.2-epl-sources.zip)
([SHA-256](elkjs-0.9.2-epl-sources.zip.sha256)). Open its *-sources.jar files as ZIP archives.
The archive retains the applicable notices and includes a source manifest.

- [elkjs 0.9.2](https://codeload.github.com/kieler/elkjs/tar.gz/72b471e65f5c5d7b0e94450b14c14bdf12384f82), [Eclipse Layout Kernel 0.9.0 with #997](https://codeload.github.com/eclipse-elk/elk/tar.gz/c6f44e8a09d092fb69cb220dd1074f543bee35c0)
  and [Xtext/Xtend library sources](https://codeload.github.com/eclipse/xtext-lib/tar.gz/f0b2d120cd58c2c3387e26b99f812ef85d02466a):
  [Eclipse Public License 2.0](licenses/EPL-2.0.md).
- EMF GWT 2.12.4: [Common sources](https://repo.maven.apache.org/maven2/com/genmymodel/emf/gwt/emf-common/2.12.4/emf-common-2.12.4-sources.jar) and [Ecore sources](https://repo.maven.apache.org/maven2/com/genmymodel/emf/gwt/emf-ecore/2.12.4/emf-ecore-2.12.4-sources.jar),
  [Eclipse Public License 1.0](licenses/EPL-1.0.txt).
  The Ecore sources include additional [Xerces notices and Apache Software License 1.1 terms](notices/EMF-Xerces-Apache-1.1.txt).
- GWT runtime and JRE emulation, Guava / Guava GWT and the
  [web-worker browser export](notices/web-worker.txt):
  [Apache License 2.0](licenses/Apache-2.0.txt), subject to the individual
  [source notices](notices/SOURCE-HEADERS.txt).
- Generated wrapper and helper notices: [browser-pack](licenses/browser-pack-MIT.txt),
  [umd](licenses/umd-MIT.txt), [Browserify](licenses/browserify-MIT.txt)
  and [Babel](licenses/Babel-MIT.txt).

This product includes software developed by the Apache Software Foundation (http://www.apache.org/).

[Source copyright and attribution notices](notices/SOURCE-HEADERS.txt)
cover the identified inputs. Additional upstream project notices:
[ELK](notices/ELK-NOTICE.txt), [ELK plug-ins](notices/ELK-about.html.txt),
[Xtext](notices/Xtext-NOTICE.txt), [GWT SDK information](notices/GWT-SDK-about.txt)
[GWT SDK licensing](notices/GWT-SDK-COPYING.txt), and
[GWT date/time data and Xtext overlays](notices/GWT-data-and-overlays.txt). These upstream documents
describe entire projects. They do not imply that all tools, libraries or
examples listed there are part of this browser bundle.

The EPL-covered portions are distributed under their respective EPL versions,
including the warranty disclaimers and liability exclusions in those licenses.
Nothing here limits rights in their source code. Subsequent distribution of
those portions must comply with the applicable EPL, including section 3.
Any additional terms offered by the distributor are offered by that distributor
alone and not by any other contributor.
