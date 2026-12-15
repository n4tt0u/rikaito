use std::fs::{self, File};
use std::io::{self, Read};
use std::path::Path;

use crate::store::write_atomic;

// This document is included in every MCP initialization response.
const MAX_BYTES: usize = 16 * 1024;

fn check_size(bytes: usize) -> io::Result<()> {
    if bytes > MAX_BYTES {
        return Err(io::Error::other("rules.md exceeds 16 KiB"));
    }
    Ok(())
}

pub fn read(dir: &Path) -> io::Result<String> {
    let file = match File::open(dir.join("rules.md")) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(String::new()),
        Err(e) => return Err(e),
    };
    let mut bytes = Vec::new();
    file.take((MAX_BYTES + 1) as u64).read_to_end(&mut bytes)?;
    check_size(bytes.len())?;
    String::from_utf8(bytes).map_err(io::Error::other)
}

pub fn update(dir: &Path, expected: &str, rules: &str) -> io::Result<()> {
    check_size(rules.len())?;
    fs::create_dir_all(dir)?;
    // Lock a stable file because the rules file is replaced on each write.
    let lock = File::options()
        .create(true)
        .read(true)
        .append(true)
        .open(dir.join(".rules.lock"))?;
    lock.try_lock()?;
    let path = dir.join("rules.md");
    match path.symlink_metadata() {
        Ok(meta) if meta.is_symlink() => {
            return Err(io::Error::other(
                "Cannot replace a symbolic link. Edit its target directly.",
            ));
        }
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    if read(dir)? != expected {
        return Err(io::Error::other(
            "rules.md changed. Call rikaito_get_rules and merge the requested changes.",
        ));
    }
    write_atomic(&path, rules.as_bytes())
}
