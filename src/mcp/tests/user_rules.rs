use super::*;

#[tokio::test]
async fn rules_create_conflict_clear_and_read_failure() {
    let tmp = TempDir::new("rules");
    let dir = tmp.path().join("new");
    let path = dir.join("rules.md");
    let server =
        RikaitoMcp::new(Arc::new(|_| panic!("unexpected browser open"))).with_persistence(dir, 30);
    let change = |expected: &str, rules: &str| {
        Parameters(UpdateRules {
            expected: expected.into(),
            rules: rules.into(),
        })
    };
    let read = server.rikaito_get_rules().await.unwrap();
    assert_eq!(read.content[0].as_text().unwrap().text, r#"{"rules":""}"#);
    assert!(!path.exists());
    let created = server
        .rikaito_update_rules(change("", "SVG"))
        .await
        .unwrap();
    assert_eq!(created.is_error, Some(false));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "SVG");
    std::fs::write(&path, "table").unwrap();
    let stale = server
        .rikaito_update_rules(change("SVG", "chart"))
        .await
        .unwrap();
    assert_eq!(stale.is_error, Some(true));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "table");
    let cleared = server
        .rikaito_update_rules(change("table", ""))
        .await
        .unwrap();
    assert_eq!(cleared.is_error, Some(false));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "");
    std::fs::write(&path, [0xff]).unwrap();
    assert!(
        server
            .get_info()
            .instructions
            .unwrap()
            .contains("rikaito_present")
    );
    assert_eq!(
        server.rikaito_get_rules().await.unwrap().is_error,
        Some(true)
    );
    let invalid = server
        .rikaito_update_rules(change("", "chart"))
        .await
        .unwrap();
    assert_eq!(invalid.is_error, Some(true));
    assert_eq!(std::fs::read(path).unwrap(), [0xff]);
    assert!(server.state.lock().await.active.is_none());
}

#[tokio::test]
async fn rules_disabled_without_persistence() {
    let server = RikaitoMcp::new(Arc::new(|_| Ok(())));
    assert_eq!(
        server.rikaito_get_rules().await.unwrap().is_error,
        Some(true)
    );
    let update = server
        .rikaito_update_rules(Parameters(UpdateRules {
            expected: String::new(),
            rules: "SVG".into(),
        }))
        .await
        .unwrap();
    assert_eq!(update.is_error, Some(true));
}

#[test]
fn rules_limit_is_in_bytes_and_failed_updates_preserve_the_file() {
    let tmp = TempDir::new("rules-size");
    let dir = tmp.path();
    let at_limit = "図".repeat(5461) + "\n";
    let too_long = format!("{at_limit}x");
    rules::update(dir, "", &at_limit).unwrap();
    assert!(rules::update(dir, &at_limit, &too_long).is_err());
    assert_eq!(rules::read(dir).unwrap(), at_limit);
    std::fs::write(dir.join("rules.md"), &too_long).unwrap();
    assert!(rules::read(dir).is_err());
    assert!(rules::update(dir, &too_long, "").is_err());
    assert_eq!(
        std::fs::read_to_string(dir.join("rules.md")).unwrap(),
        too_long
    );
}

#[cfg(unix)]
#[test]
fn rules_read_but_never_replace_a_symlink() {
    let tmp = TempDir::new("rules-link");
    let dir = tmp.path();
    let source = dir.join("source.md");
    let link = dir.join("rules.md");
    std::fs::write(&source, "SVG").unwrap();
    std::os::unix::fs::symlink(&source, &link).unwrap();
    assert_eq!(rules::read(dir).unwrap(), "SVG");
    assert!(rules::update(dir, "SVG", "table").is_err());
    assert!(link.is_symlink());
    assert_eq!(std::fs::read_to_string(&source).unwrap(), "SVG");
    std::fs::remove_file(source).unwrap();
    assert!(rules::update(dir, "", "table").is_err());
    assert!(link.is_symlink());
}
