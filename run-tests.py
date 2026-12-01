import sys
import shutil
import subprocess
import re
from pathlib import Path
from typing import Optional


def find_cmd(*names: str) -> Optional[str]:
    for n in names:
        p = shutil.which(n)
        if p:
            return p
    return None


def version_of(cmd: str) -> str:
    try:
        out = subprocess.run(
            [cmd, "--version"],
            capture_output=True, text=True, timeout=5,
        )
        return out.stdout.strip() or out.stderr.strip()
    except Exception:
        return "(version unknown)"


def find_js_tests(folder: Path) -> list[Path]:
    pats = ("*.test.js", "test-*.js", "*-test.js")
    files: set[Path] = set()
    for pat in pats:
        files.update(folder.glob(pat))
    if not files:
        files.update(folder.glob("*.js"))
    return sorted(files)


_PYTEST_MARKERS = re.compile(
    r"^\s*(?:"
    r"def\s+test_|"                     # def test_xxx(...)
    r"class\s+Test\w*|"                 # class TestXxx:
    r"import\s+pytest|from\s+pytest|"   # import pytest / from pytest import
    r"import\s+unittest|from\s+unittest|"  # unittest.TestCase style
    r"@pytest\."                        # @pytest.mark.*
    r")",
    re.MULTILINE,
)


def looks_like_pytest(path: Path) -> bool:
    """True if the file has pytest/unittest test markers, or is named test_*.py / *_test.py."""
    if path.name.startswith("test_") or path.name.endswith("_test.py"):
        return True
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return False
    return bool(_PYTEST_MARKERS.search(text))


def main() -> int:
    base = Path(__file__).resolve().parent
    tests_dir = base / "tests"

    if not tests_dir.exists():
        print("No tests found.")
        return 1

    js_files = find_js_tests(tests_dir)
    py_files = sorted(tests_dir.glob("*.py"))

    if not js_files and not py_files:
        print(f"No test files found in {tests_dir}")
        return 1

    node = find_cmd("node") if js_files else None
    python = find_cmd("python3", "python", "py") if py_files else None

    if js_files and not node:
        print("ERROR: 'node' not found in PATH (required for JS tests)")
        return 1
    if py_files and not python:
        print("ERROR: 'python'/'python3' not found in PATH (required for Python tests)")
        return 1

    if node:
        print(f"node:   {node}  [{version_of(node)}]")
    if python:
        print(f"python: {python}  [{version_of(python)}]")

    rc = 0

    # --- JS tests -----------------------------------------------------------
    if js_files:
        assert node is not None
        print(f"\n=== Running {len(js_files)} JS test file(s) via `node --test` ===")
        for f in js_files:
            print(f"  - {f.name}")
        result = subprocess.run(
            [node, "--test", *[str(f) for f in js_files]],
            cwd=base,
        )
        if result.returncode != 0:
            print(f"node --test exited with code {result.returncode}")
            rc = 1

    # --- Python tests -------------------------------------------------------
    if py_files:
        assert python is not None

        pytest_like = [f for f in py_files if looks_like_pytest(f)]
        script_like = [f for f in py_files if f not in pytest_like]

        has_pytest = subprocess.run(
            [python, "-m", "pytest", "--version"],
            capture_output=True,
        ).returncode == 0

        if pytest_like:
            print(f"\n=== Running {len(pytest_like)} Python test file(s) ===")
            for f in pytest_like:
                print(f"  - {f.name}  (pytest)")

            if not has_pytest:
                # No pytest — run each file directly as a fallback.
                print("  (pytest not installed — running each file directly)")
                for f in pytest_like:
                    r = subprocess.run([python, str(f)], cwd=base)
                    if r.returncode != 0:
                        print(f"{f.name} exited with code {r.returncode}")
                        rc = 1
            else:
                print("  (using pytest)")
                r = subprocess.run(
                    [python, "-m", "pytest", "-v", *[str(f) for f in pytest_like]],
                    cwd=base,
                )
                # 0 = passed, 5 = no tests collected (treat as fallback → run directly)
                if r.returncode == 5:
                    print("  (pytest collected no tests — running files directly instead)")
                    for f in pytest_like:
                        rr = subprocess.run([python, str(f)], cwd=base)
                        if rr.returncode != 0:
                            print(f"{f.name} exited with code {rr.returncode}")
                            rc = 1
                elif r.returncode != 0:
                    print(f"pytest exited with code {r.returncode}")
                    rc = 1

        if script_like:
            print(f"\n=== Running {len(script_like)} Python script(s) directly ===")
            for f in script_like:
                print(f"  - {f.name}")
                r = subprocess.run([python, str(f)], cwd=base)
                if r.returncode != 0:
                    print(f"{f.name} exited with code {r.returncode}")
                    rc = 1

    print("\n" + ("All tests passed." if rc == 0 else "Some tests FAILED."))
    return rc


if __name__ == "__main__":
    sys.exit(main())