#!/bin/sh
set -eu
mkdir -p /logs/verifier
cd /app
if python - <<'PY'
from duration import format_duration

for seconds, expected in [(0, "0:00"), (9, "0:09"), (59, "0:59"), (3600, "60:00"), (3601, "60:01")]:
    assert format_duration(seconds) == expected
try:
    format_duration(-1)
except ValueError:
    pass
else:
    raise AssertionError("negative durations should fail")
PY
then
    printf '1\n' > /logs/verifier/reward.txt
else
    printf '0\n' > /logs/verifier/reward.txt
fi
