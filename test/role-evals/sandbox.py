"""Offline checks in a separate, restricted macOS Python process."""

import re
import subprocess
import sys
import tempfile
from pathlib import Path


def execute(files, testfile="hidden_test.py", expected=None):
    if not Path("/usr/bin/sandbox-exec").is_file():
        raise RuntimeError("Code replay requires the macOS sandbox.")
    exe = str(Path(sys._base_executable).resolve())
    with tempfile.TemporaryDirectory(prefix="sol-check-") as d:
        wd = Path(d).resolve()
        for name, data in files.items():
            f = wd / name
            if f.parent != wd or f.suffix != ".py":
                raise ValueError("invalid fixture path")
            f.write_text(data.removesuffix("unittest.main()\n") if name == "hidden_test.py" else data)
        (wd / "scratch").mkdir()
        profile = f'''(version 1)
(deny default)
(allow process-exec (literal "{exe}") (subpath "{Path(exe).parent.parent}"))
(allow sysctl-read)
(allow file-read-metadata)
(allow file-read* (literal "/") (subpath "{wd}") (subpath "/opt/homebrew/Cellar") (subpath "/opt/homebrew/opt")
                  (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/Library/Apple")
                  (literal "/dev/urandom") (literal "/dev/random") (literal "/dev/null") (literal "/dev/dtracehelper"))
(allow file-write* (subpath "{wd}/scratch"))
(allow file-map-executable)
(allow mach-lookup (global-name "com.apple.system.logger"))
'''
        runner = """import os,sys,resource,unittest
resource.setrlimit(resource.RLIMIT_CPU,(9,10))
sys.path.insert(0,os.getcwd())
suite=unittest.defaultTestLoader.loadTestsFromName(sys.argv[1][:-3])
r=unittest.TextTestRunner(verbosity=0).run(suite)
sys.exit(0 if r.wasSuccessful() else 1)
"""
        args = ["/usr/bin/sandbox-exec", "-p", profile, exe, "-I", "-S", "-B", "-c", runner, testfile]
        try:
            cp = subprocess.run(
                args,
                check=False,
                cwd=wd,
                env={"LANG": "en_US.UTF-8", "TMPDIR": str(wd / "scratch")},
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=13,
                text=True,
                errors="replace",
            )
        except subprocess.TimeoutExpired:
            return {"n": 0, "passed": False, "log": "time limit"}
        log = cp.stderr
        counts = re.findall(r"^Ran (\d+) tests? in ", log, re.MULTILINE)
        n = int(counts[0]) if len(counts) == 1 else 0
        return {
            "n": n,
            "passed": bool(
                n
                and cp.returncode == 0
                and log.strip().endswith("OK")
                and (expected is None or n == expected)
            ),
            "log": log[-1600:],
            "exit": cp.returncode,
        }
