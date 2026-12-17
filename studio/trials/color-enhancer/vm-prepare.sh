#!/bin/bash
# Runtime for the color-enhancer prototype inside the project's VM (run by scripts/vm-prepare.sh).
# Result: Python 3.11 at ~/venv/bin/python with Kivy, NumPy, SciPy, Numba, Pillow and pytest.
set -euo pipefail
export PATH=/opt/homebrew/bin:$PATH HOMEBREW_NO_AUTO_UPDATE=1
brew install python@3.11
/opt/homebrew/bin/python3.11 -m venv ~/venv
~/venv/bin/pip install --upgrade pip
~/venv/bin/pip install "kivy[base]" numpy scipy numba pillow pytest
~/venv/bin/python -c "import kivy, numpy, scipy, numba, PIL, pytest; print('runtime ok: kivy', kivy.__version__, 'numpy', numpy.__version__)"
