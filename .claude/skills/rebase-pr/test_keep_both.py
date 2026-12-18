"""Tests for keep_both.py. Run: python3 -m unittest discover -s .claude/skills/rebase-pr -p 'test_*.py'"""

import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "keep_both.py")
HELPERS = "apps/web/tests/db/helpers.ts"


def git(repo, *args, check=True):
    return subprocess.run(["git", "-C", repo, *args], capture_output=True, text=True, check=check)


def write(repo, path, text):
    full = os.path.join(repo, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w") as f:
        f.write(text)


def read(repo, path):
    with open(os.path.join(repo, path)) as f:
        return f.read()


class KeepBothTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = self.tmp.name
        git(self.repo, "init", "-q", "-b", "main")
        git(self.repo, "config", "user.email", "t@example.test")
        git(self.repo, "config", "user.name", "t")
        git(self.repo, "config", "commit.gpgsign", "false")

    def tearDown(self):
        self.tmp.cleanup()

    def conflict(self, path, base, main_text, pr_text):
        """Commit base, then main_text on main and pr_text on pr; rebase pr on main (conflicts)."""
        write(self.repo, path, base)
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-qm", "base")
        git(self.repo, "switch", "-qc", "pr")
        write(self.repo, path, pr_text)
        git(self.repo, "commit", "-qam", "pr")
        git(self.repo, "switch", "-q", "main")
        write(self.repo, path, main_text)
        git(self.repo, "commit", "-qam", "main")
        git(self.repo, "switch", "-q", "pr")
        rebase = git(self.repo, "rebase", "main", check=False)
        self.assertNotEqual(rebase.returncode, 0, "scenario must conflict")

    def keep_both(self, *paths):
        return subprocess.run(
            [sys.executable, SCRIPT, *paths], cwd=self.repo, capture_output=True, text=True, check=False
        )

    def test_keeps_both_appended_fixtures_main_first(self):
        base = "export const F = {\n  a: 1,\n};\n"
        self.conflict(
            HELPERS,
            base,
            "export const F = {\n  a: 1,\n  fromMain: 2,\n};\n",
            "export const F = {\n  a: 1,\n  fromPr: 3,\n};\n",
        )
        result = self.keep_both(HELPERS)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(read(self.repo, HELPERS), "export const F = {\n  a: 1,\n  fromMain: 2,\n  fromPr: 3,\n};\n")
        # Resolved and staged: no unmerged paths left.
        self.assertEqual(git(self.repo, "diff", "--name-only", "--diff-filter=U").stdout, "")

    def test_keeps_both_appended_lines_in_env_example_and_docs_logs(self):
        for path in (".env.example", "docs/build-log.md"):
            with self.subTest(path=path):
                self.tearDown()
                self.setUp()
                self.conflict(path, "A=\n", "A=\nB=\n", "A=\nC=\n")
                result = self.keep_both(path)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertEqual(read(self.repo, path), "A=\nB=\nC=\n")

    def test_refuses_when_both_sides_changed_the_same_existing_line(self):
        self.conflict(HELPERS, "x = 1;\n", "x = 2;\n", "x = 3;\n")
        result = self.keep_both(HELPERS)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not append-only", result.stderr)
        # File left untouched, still conflicted, for a human to look at.
        self.assertIn("<<<<<<<", read(self.repo, HELPERS))
        self.assertIn(HELPERS, git(self.repo, "diff", "--name-only", "--diff-filter=U").stdout)

    def test_refuses_files_outside_the_allow_list(self):
        path = "apps/web/src/engine/eligibility/limits.ts"
        self.conflict(path, "a\n", "a\nmain\n", "a\npr\n")
        result = self.keep_both(path)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not on the append-only list", result.stderr)
        self.assertIn("<<<<<<<", read(self.repo, path))

    def test_refuses_a_file_that_is_not_conflicted(self):
        write(self.repo, ".env.example", "A=\n")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-qm", "base")
        result = self.keep_both(".env.example")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not in conflict", result.stderr)


if __name__ == "__main__":
    unittest.main()
