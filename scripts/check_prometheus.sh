#!/bin/sh
# Read-only, offline rule execution once the pinned image has been obtained.
set -eu
cd "$(dirname "$0")/../deploy/monitoring"
image=prom/prometheus:v3.17.0@sha256:a6f2ddb4d32d78318cb4b13444db5bc15121785be19b74599ae1067a9a20761c
run_promtool() {
    docker run --rm --network=none --read-only --cap-drop=ALL --tmpfs /tmp:size=64m,mode=1777 \
        --security-opt=no-new-privileges:true \
        -v "$PWD:/rules:ro" -w /rules --entrypoint=/bin/promtool "$image" "$@"
}
run_promtool check config --syntax-only prometheus.example.yml
run_promtool check rules alerts.yml
run_promtool test rules alerts.test.yml
