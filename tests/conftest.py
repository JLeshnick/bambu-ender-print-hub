import os
from pathlib import Path

# Node suites started from pytest get the same pinned settings as `make test-js`.
os.environ.setdefault("NODE_OPTIONS", f"--import={(Path(__file__).parent / 'js/pin-site.mjs').resolve().as_uri()}")
