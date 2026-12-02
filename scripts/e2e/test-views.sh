#!/usr/bin/env bash
set -euo pipefail

# The Relations disposable harness provisions all prerequisite fixtures as well
# as the optional Views users exported by its setup script. Running only the
# Views spec keeps this focused while preserving the same clean database
# and teardown guarantees as the full browser suite.
bash scripts/e2e/test-relations.sh tests/e2e/views.spec.ts
