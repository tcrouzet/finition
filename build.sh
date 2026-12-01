#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

npx --no-install jiti scripts/toolbox.ts
npm run build
