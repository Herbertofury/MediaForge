import os
from pathlib import Path
import subprocess
import unittest


ROOT = Path(__file__).resolve().parent.parent


def bash_command():
    path = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Git" / "bin" / "bash.exe"
    return str(path) if os.name == "nt" and path.is_file() else "bash"


class BrowserFixturePreparation(unittest.TestCase):
    def invoke(self, body):
        try:
            return subprocess.run([bash_command(), "--noprofile", "--norc", "-c",
                                   "source tools/prepare-ci-browser.sh\n" + body], cwd=ROOT,
                                  text=True, capture_output=True, timeout=15, check=False)
        except FileNotFoundError:
            self.skipTest("Bash is needed for these Linux workflow tests")

    def test_runner_libs_avoid_apt_when_browsers_and_media_tools_boot(self):
        out = self.invoke(r'''
export GITHUB_ACTIONS=true RUNNER_OS=Linux
npx(){ echo "npx $*"; }
verify_chromium(){ echo "both pinned browsers verified"; }
sudo(){ echo "unexpected privileged install"; return 99; }
ffmpeg(){ echo ffmpeg-ready; }
ffprobe(){ echo ffprobe-ready; }
main
''')
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("npx playwright install chromium", out.stdout)
        self.assertIn("booted with runner libraries", out.stdout)
        self.assertNotIn("install-deps", out.stdout)
        self.assertNotIn("unexpected privileged install", out.stdout)
        self.assertIn("ffmpeg-ready", out.stdout)
        self.assertIn("ffprobe-ready", out.stdout)

    def test_missing_media_tool_scopes_apt_and_fails_closed(self):
        fixture = r'''
export GITHUB_ACTIONS=true RUNNER_OS=Linux
npx(){ :; }
verify_chromium(){ :; }
use_official_archive(){ printf 'normalize %s\n' "$*"; }
retry_apt(){ "$@"; }
command(){
  if [[ "$*" == '-v ffprobe' ]]; then return 1; fi
  builtin command "$@"
}
test(){
  if [[ "$*" == '-s /etc/apt/sources.list.d/ubuntu.sources' ]]; then
    [[ "$FAKE_UBUNTU_SOURCES" == 1 ]]; return
  fi
  builtin test "$@"
}
sudo(){
  printf '%s\n' "$*"
  if [[ "${@: -1}" == update ]]; then return "$FAKE_UPDATE_RC"; fi
}
ffmpeg(){ echo ffmpeg-ready; }
ffprobe(){ echo ffprobe-ready; }
'''
        sources = "/etc/apt/sources.list.d/ubuntu.sources"
        apt = f"apt-get -o Dir::Etc::sourcelist={sources} -o Dir::Etc::sourceparts=/dev/null"
        update = apt + " -q -o APT::Update::Error-Mode=any --no-list-cleanup update"
        install = apt + " install -y --no-install-recommends ffmpeg"
        for have_sources, update_rc, expected_rc, calls in (
                (1, 0, 0, [update, install]),
                (1, 100, 100, [update]),
                (0, 0, 1, [])):
            with self.subTest(have_sources=have_sources, update_rc=update_rc):
                out = self.invoke(fixture + f"\nFAKE_UBUNTU_SOURCES={have_sources} "
                                  f"FAKE_UPDATE_RC={update_rc} main\n")
                self.assertEqual(out.returncode, expected_rc, out.stderr)
                self.assertEqual([line for line in out.stdout.splitlines()
                                  if line.startswith("apt-get ")], calls)
                self.assertEqual([line for line in out.stdout.splitlines()
                                  if line.startswith("normalize ")],
                                 [f"normalize {sources}"] if have_sources else [])
                self.assertEqual("ffmpeg-ready" in out.stdout, expected_rc == 0)
                self.assertEqual("ffprobe-ready" in out.stdout, expected_rc == 0)
                if not have_sources:
                    self.assertIn("Official Ubuntu APT sources are unavailable", out.stderr)

    def test_missing_browser_dependency_runs_official_fallback_then_rechecks(self):
        out = self.invoke(r'''
export GITHUB_ACTIONS=true RUNNER_OS=Linux
npx(){ echo "npx $*"; }
checks=0
verify_chromium(){ checks=$((checks+1)); echo "boot $checks"; ((checks>1)); }
use_official_archive(){ echo "use signed archive"; }
sudo(){ echo "unexpected extra apt call"; return 99; }
ffmpeg(){ echo ffmpeg-ready; }
ffprobe(){ echo ffprobe-ready; }
main
''')
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("boot 1", out.stdout)
        self.assertIn("use signed archive", out.stdout)
        self.assertIn("npx playwright install-deps chromium", out.stdout)
        self.assertIn("boot 2", out.stdout)
        self.assertNotIn("unexpected extra apt call", out.stdout)

    def test_mirror_sync_can_retry_but_invalid_signature_must_stop(self):
        out = self.invoke(r'''
sleep(){ :; }
attempts=0
transient(){
  attempts=$((attempts+1))
  if ((attempts==1)); then echo 'File has unexpected size. Mirror sync in progress?' >&2; return 100; fi
  echo 'verified download later'
}
retry_apt transient
test "$attempts" = 2
auth(){
  attempts=$((attempts+1))
  echo 'Hash Sum mismatch; invalid signature' >&2
  return 100
}
if retry_apt auth; then exit 97; fi
test "$attempts" = 3
''')
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("verified download later", out.stdout)
        self.assertEqual(out.stdout.count("Retrying the verified package archive"), 1)

    def test_never_runs_real_installs_outside_linux_ci(self):
        out = self.invoke(r'''
unset GITHUB_ACTIONS RUNNER_OS
npx(){ echo "unexpected"; return 99; }
main
''')
        self.assertEqual(out.returncode, 1)
        self.assertNotIn("unexpected", out.stdout)
        self.assertIn("disposable GitHub Linux runner", out.stderr)


if __name__ == "__main__":
    unittest.main()
