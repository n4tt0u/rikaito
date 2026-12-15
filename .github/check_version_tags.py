"""Compare origin's published tags with the version changes on main's first parent."""
import subprocess
import tomllib


def git(*args):
    return subprocess.check_output(["git", *args], encoding="utf-8").strip()


def check():
    if git("rev-parse", "--is-shallow-repository") != "false":
        raise SystemExit("Version checks need full history (fetch-depth: 0).")

    # ls-remote sees published tags, not unpushed local ones. Annotated tags
    # have a second (^{} suffix) record for the object the tag points at.
    tags = {}
    for line in git("ls-remote", "--tags", "origin", "refs/tags/v*").splitlines():
        sha, ref = line.split()
        tags[ref] = sha

    failed = False
    previous = None
    for sha in git("rev-list", "--first-parent", "--reverse", "HEAD", "--", "Cargo.toml").splitlines():
        version = tomllib.loads(git("show", f"{sha}:Cargo.toml"))["package"]["version"]
        if version == previous:
            continue
        previous = version
        # The first release covered by the backfill and this policy is 0.25.4.
        if tuple(map(int, version.split("."))) < (0, 25, 4):
            continue
        tag = f"v{version}"
        lock = tomllib.loads(git("show", f"{sha}:Cargo.lock"))
        versions = [p["version"] for p in lock["package"] if p["name"] == "rikaito"]
        if versions != [version]:
            print(f"{tag} Cargo.lock mismatch at {sha}: {versions}")
            failed = True
            continue

        ref = f"refs/tags/{tag}"
        actual = tags.get(ref + "^{}", tags.get(ref))
        if not actual:
            print(f"{tag} missing: expected {sha}")
            failed = True
        elif actual != sha:
            print(f"{tag} wrong: expected {sha}, got {actual}")
            failed = True
        else:
            print(f"{tag} OK {sha}")

    if failed:
        raise SystemExit("See docs/version-tags.md. Do not move or overwrite existing tags.")


if __name__ == "__main__":
    check()
