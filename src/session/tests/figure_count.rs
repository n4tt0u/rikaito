use super::count_figure_elements;

#[test]
fn counts_svg_and_img_in_document_order() {
    let html = r#"<p>text</p><svg viewBox="0 0 10 10"></svg><img src="data:image/png;base64,AA"><SVG></SVG><img/>"#;
    assert_eq!(count_figure_elements(html), 4);
}

#[test]
fn mermaid_class_must_be_on_the_first_class_attribute() {
    // Browsers keep only the first of a repeated attribute.
    assert_eq!(
        count_figure_elements(r#"<pre class="foo" class="mermaid">x</pre>"#),
        0
    );
    assert_eq!(
        count_figure_elements(r#"<pre class="mermaid" class="foo">x</pre>"#),
        1
    );
}

#[test]
fn lookalike_tag_names_do_not_count() {
    assert_eq!(
        count_figure_elements(r#"<pre-x class="mermaid">x</pre-x>"#),
        0
    );
    assert_eq!(count_figure_elements(r#"<svg-x></svg-x>"#), 0);
}

#[test]
fn counts_mermaid_blocks_as_figures() {
    assert_eq!(
        count_figure_elements(r#"<pre class="mermaid">flowchart TD</pre>"#),
        1
    );
    assert_eq!(
        count_figure_elements(r#"<pre class="foo mermaid">x</pre><svg></svg>"#),
        2
    );
    assert_eq!(count_figure_elements(r#"<pre class='mermaid'>x</pre>"#), 1);
    assert_eq!(count_figure_elements(r#"<pre class=mermaid>x</pre>"#), 1);
    assert_eq!(
        count_figure_elements(r#"<pre class = "mermaid">x</pre>"#),
        1
    );
    assert_eq!(count_figure_elements(r#"<PRE CLASS="mermaid">x</PRE>"#), 1);
    // Not figures: no class, a lookalike token, a differently-cased
    // token (classList matching is case-sensitive), a closing tag.
    assert_eq!(count_figure_elements("<pre>x</pre>"), 0);
    assert_eq!(count_figure_elements(r#"<pre class="mermaid2">x</pre>"#), 0);
    assert_eq!(count_figure_elements(r#"<pre class="MERMAID">x</pre>"#), 0);
    assert_eq!(count_figure_elements(r#"</pre>"#), 0);
    // A class attribute inside another attribute's value is not markup.
    assert_eq!(
        count_figure_elements(r#"<pre data-note="class='mermaid'">x</pre>"#),
        0
    );
    assert_eq!(
        count_figure_elements(r#"<pre data-note="<svg>">x</pre>"#),
        0
    );
}

#[test]
fn ignores_tags_inside_comments_and_lookalike_names() {
    let html = r#"<!-- <img src="x"> --><image></image><svgx></svgx><img src="y">"#;
    assert_eq!(count_figure_elements(html), 1);
    assert_eq!(count_figure_elements("<!-- <svg>"), 0);
    assert_eq!(count_figure_elements(""), 0);
    assert_eq!(count_figure_elements("<p>no figures</p>"), 0);
}

#[test]
fn ignores_tag_like_text_inside_attribute_values() {
    // A comment opener or a tag inside a quoted attribute value is not
    // markup; the figures after it still count, in order.
    let html = r#"<p title="<!--">text</p><svg></svg>"#;
    assert_eq!(count_figure_elements(html), 1);
    let html = r#"<p title="<img src='x'>">text</p><img src="y">"#;
    assert_eq!(count_figure_elements(html), 1);
    let html = r#"<p title="a > b">1 < 2</p><svg></svg>"#;
    assert_eq!(count_figure_elements(html), 1);
    // Closing tags never count.
    assert_eq!(count_figure_elements("</svg></img>"), 0);
}

#[test]
fn counts_chart_blocks_as_figures() {
    assert_eq!(count_figure_elements(r#"<pre class="chart">{}</pre>"#), 1);
    assert_eq!(
        count_figure_elements(r#"<pre class="wide chart">{}</pre>"#),
        1
    );
    assert_eq!(count_figure_elements(r#"<pre class='chart'>{}</pre>"#), 1);
    assert_eq!(count_figure_elements(r#"<pre class=chart>{}</pre>"#), 1);
    assert_eq!(count_figure_elements(r#"<pre class = "chart">{}</pre>"#), 1);
    assert_eq!(count_figure_elements(r#"<PRE CLASS="chart">{}</PRE>"#), 1);
    // The class token must match exactly, like classList.contains.
    assert_eq!(count_figure_elements(r#"<pre class="charts">{}</pre>"#), 0);
    assert_eq!(
        count_figure_elements(r#"<pre class="my-chart">{}</pre>"#),
        0
    );
    assert_eq!(count_figure_elements(r#"<pre class="Chart">{}</pre>"#), 0);
    assert_eq!(count_figure_elements(r#"<pre>{}</pre>"#), 0);
    // A repeated class attribute resolves to the first one.
    assert_eq!(
        count_figure_elements(r#"<pre class="x" class="chart">{}</pre>"#),
        0
    );
    assert_eq!(
        count_figure_elements(r#"<pre class="chart" class="x">{}</pre>"#),
        1
    );
    // A class-looking string inside another attribute's value is not
    // a class attribute.
    assert_eq!(
        count_figure_elements(r#"<pre data-note="class='chart'">{}</pre>"#),
        0
    );
    // Chart blocks interleave with diagrams and images in order.
    let html = r#"<svg></svg><pre class="chart">{}</pre><img src="x"><pre class="chart">{}</pre>"#;
    assert_eq!(count_figure_elements(html), 4);
    // Inside a comment or another tag's attribute value: not markup.
    assert_eq!(count_figure_elements(r#"<!-- <pre class="chart"> -->"#), 0);
    let html = r#"<p title="<pre class='chart'>">text</p>"#;
    assert_eq!(count_figure_elements(html), 0);
    // An unterminated tag never becomes an element.
    assert_eq!(count_figure_elements(r#"<pre class="chart""#), 0);
    // Custom elements whose names merely start with a figure tag are
    // not figures; the front counts elements by their full tag name.
    assert_eq!(
        count_figure_elements(r#"<pre-foo class="chart">{}</pre-foo>"#),
        0
    );
    assert_eq!(count_figure_elements(r#"<svg-icon></svg-icon>"#), 0);
}

#[test]
fn ignores_svg_and_img_inside_spark_spans() {
    let html = r#"<span class="spark"><svg></svg></span><img src="x">"#;
    assert_eq!(count_figure_elements(html), 1);

    // Nested spans inside a spark span keep excluding until the outer spark closes.
    let nested =
        r#"<span class="spark spark-bar"><span><svg></svg></span><img src="a"></span><svg></svg>"#;
    assert_eq!(count_figure_elements(nested), 1);

    // Lookalike class names and regular spans still count their figures.
    assert_eq!(
        count_figure_elements(r#"<span class="spark-line"><svg></svg></span>"#),
        1
    );
    assert_eq!(count_figure_elements(r#"<span><img src="a"></span>"#), 1);
}

#[test]
fn counts_figures_inside_cols_with_outer_figures_regardless_of_nesting() {
    let html = r#"
            <img src="data:image/png;base64,AA">
            <div class="cols">
                <div>
                    <h3>案A</h3>
                    <svg viewBox="0 0 10 10"></svg>
                    <pre class="mermaid">flowchart TD</pre>
                </div>
                <div>
                    <h3>案B</h3>
                    <pre class="chart">{}</pre>
                    <img src="data:image/png;base64,BB">
                </div>
            </div>
            <svg viewBox="0 0 10 10"></svg>
        "#;
    assert_eq!(count_figure_elements(html), 6);

    let nested = r#"
            <div class="cols">
                <div>
                    <section>
                        <figure>
                            <svg viewBox="0 0 10 10"></svg>
                        </figure>
                    </section>
                </div>
                <div>
                    <details>
                        <summary>図</summary>
                        <img src="data:image/png;base64,CC">
                        <pre class="chart">{}</pre>
                    </details>
                    <pre class="mermaid">sequenceDiagram</pre>
                </div>
            </div>
        "#;
    assert_eq!(count_figure_elements(nested), 4);

    let with_spark = r#"
            <div class="cols">
                <div><span class="spark"><svg></svg></span><img src="data:image/png;base64,AA"></div>
                <div><pre class="chart">{}</pre></div>
            </div>
        "#;
    assert_eq!(count_figure_elements(with_spark), 2);
}

#[test]
fn counts_figures_inside_free_zones_in_document_order() {
    // Mirrors the fixture in tests/frontend.test.js:
    // "free zone: figures() includes svg, img, pre.chart, and pre.mermaid inside .free in document order, keeping stored drawings and page drawing support"
    let html = r#"
            <img id="before-img" alt="前の画像" src="data:image/png;base64,iVBORw0KGgo=" />
            <svg id="before-svg" viewBox="0 0 100 100"><rect x="0" y="0" width="50" height="50" /></svg>
            <div id="free-figs" class="free">
              <svg id="free-svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20" /></svg>
              <img id="free-img" alt="自由画像" src="data:image/png;base64,iVBORw0KGgo=" />
              <pre id="free-chart" class="chart">{"type":"bar","labels":["A"],"series":[{"values":[1]}]}</pre>
              <pre id="free-mermaid" class="mermaid">flowchart TD
  A --> B</pre>
            </div>
            <pre id="after-chart" class="chart">{"type":"bar","labels":["B"],"series":[{"values":[2]}]}</pre>
            <img id="after-img" alt="後の画像" src="data:image/png;base64,iVBORw0KGgo=" />
        "#;
    assert_eq!(count_figure_elements(html), 8);

    let updated_html = r#"
            <img id="before-img" alt="前の画像" src="data:image/png;base64,iVBORw0KGgo=" />
            <svg id="before-svg" viewBox="0 0 100 100"><rect x="0" y="0" width="50" height="50" /></svg>
            <div id="free-figs" class="free">
              <svg id="free-svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20" /></svg>
              <img id="free-img" alt="自由画像" src="data:image/png;base64,iVBORw0KGgo=" />
              <pre id="free-chart" class="chart">{"type":"bar","labels":["A"],"series":[{"values":[1]}]}</pre>
              <pre id="free-mermaid" class="mermaid">flowchart TD
  A --> B</pre>
              <svg id="free-svg-2" viewBox="0 0 50 50"><rect x="0" y="0" width="20" height="20" /></svg>
              <pre id="free-chart-2" class="chart">{}</pre>
            </div>
            <pre id="after-chart" class="chart">{"type":"bar","labels":["B"],"series":[{"values":[2]}]}</pre>
            <img id="after-img" alt="後の画像" src="data:image/png;base64,iVBORw0KGgo=" />
        "#;
    assert_eq!(count_figure_elements(updated_html), 10);
}
