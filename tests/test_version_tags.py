"""Exercise the release check against temporary Git histories, never the project."""
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

CHECK = Path(__file__).resolve().parents[1] / ".github" / "check_version_tags.py"


class VersionTagTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "commit.gpgsign", "false")
        self.git("config", "tag.gpgsign", "false")
        self.git("init", "-q", "--bare", "remote.git")
        self.git("remote", "add", "origin", str(self.repo / "remote.git"))
        self.version("0.25.3")
        self.bump = self.version("0.25.4")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True).strip()

    def version(self, version, lock=None):
        (self.repo / "Cargo.toml").write_text(
            f'[package]\nname = "rikaito"\nversion = "{version}"\n', encoding="utf-8"
        )
        (self.repo / "Cargo.lock").write_text(
            f'version = 4\n[[package]]\nname = "rikaito"\nversion = "{lock or version}"\n',
            encoding="utf-8",
        )
        self.git("add", "Cargo.toml", "Cargo.lock")
        self.git("commit", "-qm", version)
        return self.git("rev-parse", "HEAD")

    def check(self, expected=0):
        result = subprocess.run(
            [sys.executable, CHECK], cwd=self.repo, text=True, capture_output=True
        )
        self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
        return result.stdout

    def test_correct_tags_and_rerun_after_unversioned_changes(self):
        self.git("tag", "v0.25.4")
        self.version("0.25.5")
        self.git("tag", "-a", "v0.25.5", "-m", "annotated")
        self.git("push", "-q", "origin", "v0.25.4", "v0.25.5")
        with (self.repo / "Cargo.toml").open("a", encoding="utf-8") as f:
            f.write("# No version change\n")
        self.git("commit", "-qam", "internal change")
        self.git("commit", "-q", "--allow-empty", "-m", "docs")
        before = self.git("ls-remote", "--tags", "origin")
        self.assertIn(f"v0.25.4 OK {self.bump}", self.check())
        self.assertIn("v0.25.5 OK", self.check())
        self.assertEqual(self.git("ls-remote", "--tags", "origin"), before)

    def test_local_only_tag_is_missing_even_after_another_bump(self):
        self.git("tag", "v0.25.4")
        self.version("0.25.5")
        self.git("push", "-q", "origin", "HEAD:refs/tags/v0.25.5")
        self.assertIn(f"v0.25.4 missing: expected {self.bump}", self.check(1))
        self.git("push", "-q", "origin", "v0.25.4")
        self.check()

    def test_tag_must_point_at_the_version_change_not_the_same_version_later(self):
        self.git("commit", "-q", "--allow-empty", "-m", "later")
        self.git("push", "-q", "origin", "HEAD:refs/tags/v0.25.4")
        actual = self.git("rev-parse", "HEAD")
        self.assertIn(f"v0.25.4 wrong: expected {self.bump}, got {actual}", self.check(1))
        self.assertEqual(self.git("ls-remote", "--tags", "origin").split()[0], actual)

    def test_version_lands_on_main_at_the_merge_not_the_feature_commit(self):
        self.git("switch", "-qc", "feature")
        self.version("0.25.5")
        self.git("switch", "-q", "main")
        self.git("merge", "--no-ff", "-qm", "merge", "feature")
        merge = self.git("rev-parse", "HEAD")
        self.git("push", "-q", "origin", f"{self.bump}:refs/tags/v0.25.4", "HEAD:refs/tags/v0.25.5")
        self.assertIn(f"v0.25.5 OK {merge}", self.check())

    def test_lock_version_must_match_before_suggesting_a_tag(self):
        self.git("push", "-q", "origin", "HEAD:refs/tags/v0.25.4")
        self.version("0.25.5", lock="0.25.4")
        self.assertIn("v0.25.5 Cargo.lock mismatch", self.check(1))


if __name__ == "__main__":
    unittest.main()
