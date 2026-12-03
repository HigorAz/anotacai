#!/usr/bin/env bash
# The whole gate, run on this Mac: what .github/workflows/ci.yml checks on GitHub's machines (when the repository
# is public), and beside it the builds and the end-to-end tests, which run nowhere else.
#
# Usage: scripts/ci-local.sh [--no-status]
# Run it in a clean worktree at the commit to check. It installs from the lock, runs `npm run check`, scans the
# whole history for secrets, builds the macOS app and the test build, and runs the end-to-end tests on them. The
# log goes to .superpowers/ci/<commit>.log in the main checkout. Unless --no-status is given, the result is set on
# that commit in GitHub as the status "local-ci (macOS)", which a pull request shows like any other check.
set -uo pipefail

post=1
[ "${1:-}" = "--no-status" ] && post=0

if [ -n "$(git status --porcelain)" ]; then
  echo "ci-local: the worktree has changes; commit or remove them first" >&2
  exit 2
fi

sha=$(git rev-parse HEAD)
root=$(git rev-parse --path-format=absolute --git-common-dir)/..
dir="$root/.superpowers/ci"
mkdir -p "$dir"
log="$dir/$sha.log"
context='local-ci (macOS)'

status() { # state, description; fails when GitHub could not be told
  [ "$post" = 1 ] || return 0
  gh api -X POST "repos/{owner}/{repo}/statuses/$sha" -f state="$1" -f context="$context" \
    -f description="$2" >/dev/null
}

# A run that ends before its last line (Control+C, a closed terminal, a kill) says so on the commit: "pending"
# left there for good reads as a run that is still going. `told` is set once the result is on the commit.
told=0
ended() {
  # A second Control+C must not stop the telling itself.
  trap '' INT TERM HUP
  case "$told" in 1) return 0 ;; esac
  told=1
  echo "ci-local: stopped before the end" | tee -a "$log" >&2
  status failure "stopped before the end" || echo "ci-local: could not set the status on GitHub" >&2
}
trap ended EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

step() { # name, command...
  local name=$1
  shift
  echo "== $name ($(date '+%H:%M:%S'), $(uptime | sed 's/.*load/load/'))" | tee -a "$log"
  if ! "$@" >>"$log" 2>&1; then
    # From here the result is being told: a stop that comes now must not take its place or cut it short.
    trap '' INT TERM HUP
    echo "ci-local: $name failed; see $log" | tee -a "$log" >&2
    status failure "$name failed" || echo "ci-local: could not set the status on GitHub" >&2
    told=1
    exit 1
  fi
}

: >"$log"
echo "ci-local at $sha on $(sw_vers -productVersion 2>/dev/null || uname -sr), $(date '+%Y-%m-%d %H:%M')" | tee -a "$log"
# Told first: a commit GitHub does not know (not pushed yet) could never carry the result, and seven minutes
# later a green line here would have meant nothing for the pull request.
if ! status pending "running"; then
  told=1
  echo "ci-local: could not set the status on GitHub; push the commit first, or pass --no-status" >&2
  exit 1
fi
step 'npm ci' npm ci --no-audit --no-fund
# CI is set for the tests, and for them alone (a build with it may try to publish). The unit tests give their
# time limits the room a loaded machine needs, as they did on GitHub's: this run is loaded too.
step 'npm run check' env CI=1 npm run check
step 'gitleaks' gitleaks git --no-banner --redact --exit-code 1 .
step 'dist:mac' npm run dist:mac
step 'dist:e2e' npm run dist:e2e
# With CI, playwright.config.ts refuses a test.only, which would hide the other tests.
step 'e2e' env CI=1 npm run e2e
grep -E 'Tests +[0-9]|[0-9]+ passed' "$log" | tail -3
trap '' INT TERM HUP
told=1
if ! status success "check, gitleaks, dist:mac, e2e"; then
  echo "ci-local: the checks passed at $sha, but the status could not be set on GitHub" >&2
  exit 1
fi
echo "ci-local: passed at $sha"
