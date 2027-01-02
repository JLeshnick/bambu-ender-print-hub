.PHONY: check test test-js lint-py lint-pyflakes lint-sh lint-js lint-json dev test-ui

PY_FILES := $(shell git ls-files "*.py")
SH_FILES := $(shell git ls-files "*.sh")
JS_FILES := $(shell git ls-files "*.js" "*.mjs" | grep -v '^ha-config/www/vendor/')

check: lint-py lint-pyflakes lint-sh lint-json lint-js test
	@echo "==> make check: ALL PASSED"

lint-py:
	@echo "==> Checking Python syntax..."
	@PYTHONPYCACHEPREFIX=/tmp/bambu-pycache python3 -m py_compile $(PY_FILES)

# py_compile only parses; ruff's F (pyflakes) rules catch undefined names,
# missing imports and unused imports. This is what would have caught the
# sys / _find_live_3mf NameErrors.
lint-pyflakes:
	@echo "==> Checking Python names with ruff (pyflakes rules)..."
	@if python3 -m ruff --version >/dev/null 2>&1; then \
		python3 -m ruff check --select F --output-format concise $(PY_FILES); \
	else \
		echo "==> ruff not installed (pip install ruff); skipping locally, CI enforces it"; \
	fi

lint-sh:
	@echo "==> Checking shell script syntax..."
	@for f in $(SH_FILES); do bash -n "$$f" || exit 1; done

lint-json:
	@echo "==> Validating JSON files..."
	@python3 -m json.tool ha-config/dashboard-3d-printing.json > /dev/null

lint-js:
	@if command -v node >/dev/null 2>&1; then \
		echo "==> Checking JS syntax with node --check..."; \
		for f in $(JS_FILES); do node --check "$$f" || exit 1; done; \
		if command -v npx >/dev/null 2>&1 && npx --no-install eslint --version >/dev/null 2>&1; then \
			echo "==> Checking JS names with eslint (no-undef / no-unused-vars)..."; \
			npx --no-install eslint $(JS_FILES); \
		else \
			echo "==> eslint not installed; skipping locally, CI enforces it"; \
		fi; \
	else \
		echo "==> Skipping node --check (node not installed on host)"; \
	fi

test: test-js
	@echo "==> Running unit tests..."
	@if command -v pytest >/dev/null 2>&1; then \
		PYTHONDONTWRITEBYTECODE=1 pytest -q tests/; \
	else \
		PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -v; \
	fi

# These suites are argv-driven scripts (module path in argv), not node:test files.
test-js:
	@if command -v node >/dev/null 2>&1; then \
		set -e; \
		export NODE_OPTIONS="--import=./tests/js/pin-site.mjs"; \
		echo "==> Running JS unit tests..."; \
		node tests/js/preflight.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/preflight.js").resolve().as_uri())')"; \
		node tests/js/color.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/color.js").resolve().as_uri())')"; \
		node tests/js/ender-state.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/ender-state.js").resolve().as_uri())')"; \
		node tests/js/printer-filter.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/printer-filter.js").resolve().as_uri())')" "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/ender-assets.js").resolve().as_uri())')"; \
		node tests/js/deploy-ui.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/deploy-ui.js").resolve().as_uri())')"; \
		node tests/js/print-modal-telemetry.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/modal/print-modal-telemetry.js").resolve().as_uri())')"; \
		node tests/js/print-modal-events.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/modal/print-modal-events.js").resolve().as_uri())')" "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/modal/print-modal-telemetry.js").resolve().as_uri())')"; \
		node tests/js/api-cache.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/api.js").resolve().as_uri())')"; \
		node tests/js/phase6-shelf.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/spool-shelf-shared.js").resolve().as_uri())')" "$$(python3 -c 'from pathlib import Path; print(Path("dev/fixtures.js").resolve().as_uri())')" "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/api.js").resolve().as_uri())')"; \
		node tests/js/x2d-state.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/x2d-state.js").resolve().as_uri())')" "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/ender-state.js").resolve().as_uri())')" "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/util.js").resolve().as_uri())')"; \
		node tests/js/phase8-edits.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/util.js").resolve().as_uri())')"; \
		node tests/js/phase8-viewer.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/gcode-parse.js").resolve().as_uri())')"; \
		node tests/js/hardware-icons.test.mjs "$$(python3 -c 'from pathlib import Path; print(Path("ha-config/www/bambu-hub/core/hardware-icons.js").resolve().as_uri())')"; \
		node tests/js/live-modal-chamber.test.mjs; \
	else \
		echo "==> Skipping JS unit tests (node not installed on host)"; \
	fi

dev:
	@echo "==> Serving local UI harness at http://127.0.0.1:8765/dev/harness.html"
	@python3 -m http.server 8765 --bind 127.0.0.1

test-ui:
	@node tests/playwright_ui.mjs
	@node tests/playwright_modals.mjs
