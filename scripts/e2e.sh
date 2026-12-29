#!/bin/bash
# One command for the end-to-end suite: every tests/browser/*_test.mjs (Playwright + headless Chromium, software WebGPU through
# SwiftShader), in a fixed order (smoke first, then by name), with a summary at the end. See docs/dev/E2E.md.
#   scripts/e2e.sh                     assemble the site, run every test, print a summary; exit 1 if any test fails
#   scripts/e2e.sh --all               also the manual diagnostics (tests/browser/slurm-only.txt, reason "manual: ..."), skipped otherwise
#   scripts/e2e.sh --list              list the tests: name, where it runs (ci | slurm-only), its shard of CI, live support, reason
#   scripts/e2e.sh --list --shard 3    only the tests of that shard
#   scripts/e2e.sh --only smoke,trace  run only these tests (names without _test.mjs; the fixed order is kept; manual ones too)
#   scripts/e2e.sh --shard 3           run only the tests of that shard of CI (.github/workflows/ci.yml), with the settings they have there
#   scripts/e2e.sh --live URL          run the tests that support a deployed site (they read LIVE) against URL; builds nothing
#   scripts/e2e.sh --live local        the same against the local tree, assembled and served on 127.0.0.1
#   scripts/e2e.sh --serve             assemble the local tree and serve it on 127.0.0.1 until interrupted
# Options: --site DIR      use an assembled tree (scripts/assemble_pages.sh) instead of assembling one
#          --ng-dist DIR   Neuroglancer build to reuse (default: $NG_DIST, else build/ng-dist, built from the pin if missing)
#          --out DIR       logs, screenshots and results (default: a new directory under $TMPDIR, never inside the repo)
#          --timeout SEC   per test (default 2400)          --keep-site   keep the assembled tree in --out
# A test that fails only because a Playwright call hung (E2E-TIMEOUT, tests/browser/guard.mjs) is run once more and reported as RETRIED;
#   E2E_RETRY=0 turns that off (live-check.yml sets it). E2E_CALL_TIMEOUT_S (default 90) is the limit of each Playwright call.
# Needs Node 22 and the npm packages (npm ci --ignore-scripts) with Playwright's Chromium (npx playwright install chromium).
# Tests are found by glob, so a new test runs without editing this script. tests/browser/slurm-only.txt names the tests that CI
# does not run, with the reason; tests/test_e2e_coverage.py checks that every other test is run in .github/workflows/ci.yml.
set -uo pipefail
{   # one compound command: bash reads the whole script before running it, so a checkout or edit mid-run cannot break the run
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TESTS_DIR="$ROOT/tests/browser" CI_YML="$ROOT/.github/workflows/ci.yml" SLURM_ONLY="$ROOT/tests/browser/slurm-only.txt"

usage() { sed -n '2,/^set -uo/{/^set -uo/d;s/^# \{0,1\}//;p}' "${BASH_SOURCE[0]}"; }
die() { echo "e2e.sh: $*" >&2; exit 2; }

LIST=0 SERVE=0 KEEP=0 ALLT=0 ONLY="" SHARD="" LIVE_URL="" SITE_ARG="" NGD="${NG_DIST:-}" OUT="${E2E_OUT:-}" TMO="${E2E_TIMEOUT:-2400}"
while [ $# -gt 0 ]; do
  case "$1" in
    --list) LIST=1 ;;
    --all) ALLT=1 ;;
    --serve) SERVE=1 ;;
    --keep-site) KEEP=1 ;;
    --only | --shard | --live | --site | --ng-dist | --out | --timeout)
      [ $# -ge 2 ] && [ -n "$2" ] || die "$1 needs a value"
      case "$1" in --only) ONLY="$2" ;; --shard) SHARD="$2" ;; --live) LIVE_URL="$2" ;; --site) SITE_ARG="$2" ;; --ng-dist) NGD="$2" ;; --out) OUT="$2" ;; --timeout) TMO="$2" ;; esac
      shift ;;
    -h | --help) usage; exit 0 ;;
    *) echo "e2e.sh: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done
case "$TMO" in '' | *[!0-9]*) die "--timeout needs a whole number of seconds" ;; esac

# ---- discovery and classification (no node, no site needed)
discover() {   # smoke first, then every other test in C-locale name order
  local f n; local -a rest=()
  for f in "$TESTS_DIR"/*_test.mjs; do
    [ -f "$f" ] || continue
    n="$(basename "$f" _test.mjs)"
    [[ "$n" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "e2e.sh: skipping $f (unexpected characters in the name)" >&2; continue; }
    if [ "$n" = smoke ]; then echo smoke; else rest+=("$n"); fi
  done
  [ ${#rest[@]} -eq 0 ] || printf '%s\n' "${rest[@]}" | LC_ALL=C sort
}
slurm_reason() {   # the reason given in tests/browser/slurm-only.txt ("<name> <reason>" per line), empty if not listed
  [ -f "$SLURM_ONLY" ] || return 0
  awk -v n="$1" '$1 == n && $1 !~ /^#/ { $1 = ""; sub(/^[ \t]+/, ""); print; exit }' "$SLURM_ONLY"
}
in_ci() { grep -Eq "tests/browser/$1_test\.mjs" "$CI_YML"; }
supports_live() { grep -q 'process\.env\.LIVE' "$TESTS_DIR/$1_test.mjs"; }
shards() {   # "<shard> <test>" per line: a step of ci.yml names its shard in `if: matrix.shard == N`, before its `run:`
  awk '
    /^ *- name:/ { s = "" }
    match($0, /matrix\.shard == [0-9]+/) { s = substr($0, RSTART + 16, RLENGTH - 16) + 0 }
    s && match($0, /tests\/browser\/[A-Za-z0-9_-]+_test\.mjs/) { print s, substr($0, RSTART + 14, RLENGTH - 23) }
  ' "$CI_YML"
}
is_manual() { [[ "$(slurm_reason "$1")" == manual:* ]]; }
classify() {   # ci | slurm-only | both (an error) | unlisted (an error)
  local r; r="$(slurm_reason "$1")"
  if in_ci "$1"; then if [ -n "$r" ]; then echo both; else echo ci; fi
  elif [ -n "$r" ]; then echo slurm-only; else echo unlisted; fi
}

mapfile -t ALL < <(discover)
[ ${#ALL[@]} -gt 0 ] || die "no tests found in $TESTS_DIR"

if [ -n "$SHARD" ]; then
  [ -z "$ONLY" ] || die "--shard and --only exclude each other"
  [[ "$SHARD" =~ ^[0-9]+$ ]] || die "--shard needs a number"
  ONLY="$(shards | awk -v k="$SHARD" '$1 == k { print $2 }' | paste -sd, -)"
  [ -n "$ONLY" ] || die "ci.yml has no tests in shard $SHARD"
fi

if [ "$LIST" = 1 ]; then
  bad=0
  declare -A SHARD_OF=(); while read -r k n; do SHARD_OF[$n]=$k; done < <(shards)
  for n in "${ALL[@]}"; do
    k="${SHARD_OF[$n]:--}"; [ -z "$SHARD" ] || [ "$k" = "$SHARD" ] || continue
    c="$(classify "$n")"; case "$c" in both | unlisted) bad=1 ;; esac
    [ "$k" = - ] || k="shard $k"
    printf '%-18s\t%-10s\t%-7s\t%s\t%s\n' "$n" "$c" "$k" "$(supports_live "$n" && echo live || echo -)" "$(slurm_reason "$n")"
  done
  [ "$bad" = 0 ] || echo "e2e.sh: run every test in .github/workflows/ci.yml or list it in tests/browser/slurm-only.txt with a reason (not both)" >&2
  exit "$bad"
fi

# ---- selection
settings_of() {   # KEY=value per line: what the step of ci.yml sets for test $1 (COVER, PS, ...), without the paths of its runner
  awk -v t="tests/browser/$1_test.mjs" '
    /^ *- name:/ { e = "" }
    /^ *env: *\{/ { e = $0 }
    /^ *run:/ && index($0, t) {
      while (match(e, /[A-Z_0-9]+: "[^"]*"/)) { s = substr(e, RSTART, RLENGTH); e = substr(e, RSTART + RLENGTH); if (index(s, "${{")) continue
        k = index(s, ":"); print substr(s, 1, k - 1) "=" substr(s, k + 3, length(s) - k - 3) } }
  ' "$CI_YML"
}
SEL=() SKIPPED=()
if [ -n "$ONLY" ]; then
  declare -A WANT=()
  IFS=',' read -ra req <<<"$ONLY"
  for w in "${req[@]}"; do
    w="${w##*/}"; w="${w%.mjs}"; w="${w%_test}"
    [ -n "$w" ] || continue
    [ -f "$TESTS_DIR/${w}_test.mjs" ] || die "no test named '$w' (scripts/e2e.sh --list shows them)"
    WANT[$w]=1
  done
  for n in "${ALL[@]}"; do [ -n "${WANT[$n]:-}" ] && SEL+=("$n"); done
else
  for n in "${ALL[@]}"; do if [ "$ALLT" = 1 ] || ! is_manual "$n"; then SEL+=("$n"); else SKIPPED+=("$n"); fi; done
fi
if [ -n "$LIVE_URL" ]; then
  case "$LIVE_URL" in local | http://* | https://*) ;; *) die "--live needs an http(s) URL or 'local'" ;; esac
  LSEL=()
  for n in "${SEL[@]}"; do
    if supports_live "$n"; then LSEL+=("$n"); elif [ -n "$ONLY" ]; then die "$n does not support --live (it never reads LIVE)"; fi
  done
  SEL=("${LSEL[@]}") SKIPPED=()
  [ ${#SEL[@]} -gt 0 ] || die "no selected test supports --live"
fi
[ "$SERVE" = 1 ] || [ ${#SEL[@]} -gt 0 ] || die "nothing to run"

# ---- prerequisites
command -v node >/dev/null || die "node is not on PATH (Node 22 needed)"
(cd "$TESTS_DIR" && node --input-type=module -e "await import('playwright')" 2>/dev/null) ||
  die "Playwright is not installed for this checkout: run 'npm ci --ignore-scripts && npx playwright install chromium' in $ROOT"
# the tests load some modules of the page that packages/ is built into, also when the site itself is given or deployed
node "$ROOT/scripts/build.mjs" >/dev/null || die "the page's modules could not be built"
[ -n "$OUT" ] || OUT="${TMPDIR:-/tmp}/allineate-e2e-$(date +%Y%m%d-%H%M%S)-$$"
mkdir -p "$OUT" || die "cannot create $OUT"
OUT="$(cd "$OUT" && pwd)"

SITE="" SERVER_PID="" ASSEMBLED=0
cleanup() {
  [ -z "$SERVER_PID" ] || kill "$SERVER_PID" 2>/dev/null
  [ "$ASSEMBLED" = 0 ] || [ "$KEEP" = 1 ] || rm -rf "$OUT/site"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

assemble() {
  if [ -n "$SITE_ARG" ]; then
    [ -f "$SITE_ARG/index.html" ] || die "--site $SITE_ARG holds no assembled site (index.html missing)"
    SITE="$(cd "$SITE_ARG" && pwd)"; echo "site: $SITE (given)"; return
  fi
  local ng="${NGD:-$ROOT/build/ng-dist}"
  if [ ! -f "$ng/index.html" ]; then
    [ -z "$NGD" ] || die "--ng-dist $NGD holds no Neuroglancer build (index.html missing)"
    echo "no Neuroglancer build at $ng: building the pinned commit with scripts/build_neuroglancer.sh"
    bash "$ROOT/scripts/build_neuroglancer.sh" || die "the Neuroglancer build failed"
  fi
  SITE="$OUT/site"; rm -rf "$SITE"; ASSEMBLED=1
  NG_DIST="$ng" bash "$ROOT/scripts/assemble_pages.sh" "$SITE" || die "site assembly failed"
  [ -f "$SITE/ng/index.html" ] || die "the assembled site has no Neuroglancer under ng/"
  echo "site: $SITE (Neuroglancer from $ng)"
}
serve() {   # serve $SITE on a free port; sets URL
  local log="$OUT/serve.log" i
  node "$ROOT/scripts/serve_site.mjs" "$SITE" 0 >"$log" 2>&1 &
  SERVER_PID=$!
  for i in $(seq 1 100); do
    URL="$(grep -o 'http://127\.0\.0\.1:[0-9]*/' "$log" | head -1)"
    [ -z "$URL" ] || return 0
    kill -0 "$SERVER_PID" 2>/dev/null || break
    sleep 0.1
  done
  die "the local server did not start (see $log)"
}

echo "e2e: $(git -C "$ROOT" log -1 --format='%h %s' 2>/dev/null | cut -c1-100) | node $(node --version) | out: $OUT"
[ ${#SKIPPED[@]} -eq 0 ] || echo "skipped, manual diagnostics (run them with --all or --only): ${SKIPPED[*]}"
LIVE=""
case "$LIVE_URL" in
  "") assemble ;;
  local) assemble; serve; LIVE="$URL"; echo "live mode against the local tree at $LIVE" ;;
  *) LIVE="$LIVE_URL"; echo "live mode against $LIVE (read-only: the tests only load pages and run models in the browser)" ;;
esac
if [ "$SERVE" = 1 ]; then
  [ -n "$SERVER_PID" ] || serve
  echo "serving $SITE at $URL (Ctrl-C to stop)"
  wait "$SERVER_PID"; exit 0
fi

# ---- run
PORT_BASE="${E2E_PORT_BASE:-$((20000 + (${SLURM_JOB_ID:-$$} % 800) * 50))}"   # distinct per job; each test gets its own PORT
TO=(); command -v timeout >/dev/null && TO=(timeout --kill-after=30 "$TMO")
: >"$OUT/summary.tsv"
declare -A STATUS=() SECS=()
i=0 t_all=$(date +%s)
# A test that fails only because a Playwright call hung (tests/browser/guard.mjs, "E2E-TIMEOUT" in its log) is run once more, and the
# retry is reported (RETRIED line, summary.tsv, the final count, $GITHUB_STEP_SUMMARY). Never retried: an assertion failure (a FAIL
# line that is not a timeout), exit 124 / 137 (the time limit of the whole test), a log with a STOPPED line (the watchdog), a
# timeout that was swallowed and then followed by another error, and a log where no FAIL line and not the final error is a
# timeout. E2E_RETRY=0 turns it off (live-check.yml sets it: a failure there must be seen, not retried).
timed_out_only() {   # $1 log, $2 exit status; one pass over the log (no pipeline: grep -q in a pipe can end it early under pipefail)
  case "$2" in 124 | 137) return 1 ;; esac
  awk '
    /^STOPPED:/ { stopped = 1 }
    /^FAIL / { if ($0 ~ /E2E-TIMEOUT/) tfail++; else bad++ }
    /^[A-Za-z]*Error[: ]/ { lasterr = $0 }
    END { exit !(!stopped && !bad && (tfail > 0 || lasterr ~ /E2E-TIMEOUT/) && (lasterr == "" || lasterr ~ /E2E-TIMEOUT/)) }
  ' "$1"
}
run_test() {   # $1 name, $2 log: sets rc
  (cd "$ROOT" && env "${vars[@]}" "${TO[@]}" node "tests/browser/${1}_test.mjs") 2>&1 | tee "$2"
  rc=${PIPESTATUS[0]}
}
declare -A RETRIED=()
for n in "${SEL[@]}"; do
  i=$((i + 1)); mkdir -p "$OUT/$n"; rm -f "$OUT/$n.json"
  set_here=(); [ -z "$SHARD" ] || mapfile -t set_here < <(settings_of "$n" | if [ -n "${E2E_TEST_MINUTES:-}" ]; then grep -v '^E2E_TEST_MINUTES='; else cat; fi)   # the one set by hand wins
  echo; echo "=== [$i/${#SEL[@]}] $n${set_here[*]:+ (${set_here[*]})}"
  vars=(DEMO_ROOT="$ROOT/packages/app/site" SHOT_DIR="$OUT/$n" PORT=$((PORT_BASE + i)) RESULT_JSON="$OUT/$n.json")
  [ -z "$SITE" ] || vars+=(SITE="$SITE")
  [ -z "$LIVE" ] || vars+=(LIVE="$LIVE")
  # the watchdog module puts a time limit on every Playwright call and reports where a hung test was (as in CI); the per-test
  # limit stays with `timeout` above unless E2E_TEST_MINUTES is set, by hand or by the step of ci.yml
  case "${NODE_OPTIONS:-}" in *watchdog.mjs*) ;; *) [ -f "$ROOT/tests/browser/watchdog.mjs" ] && vars+=(NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--import=$ROOT/tests/browser/watchdog.mjs") ;; esac
  [ -n "${E2E_TEST_MINUTES:-}" ] || vars+=(E2E_TEST_MINUTES=0)
  vars+=("${set_here[@]}")
  t0=$(date +%s)
  run_test "$n" "$OUT/$n.log"
  if [ "$rc" != 0 ] && [ "${E2E_RETRY:-1}" != 0 ] && timed_out_only "$OUT/$n.log" "$rc"; then
    RETRIED[$n]=1; mv "$OUT/$n.log" "$OUT/$n.try1.log"; rm -f "$OUT/$n.json"
    line="RETRIED  $n: attempt 1 failed only because a Playwright call hung (exit $rc, log $OUT/$n.try1.log); running it once more"
    echo "$line"; [ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "- $line" >>"$GITHUB_STEP_SUMMARY"
    run_test "$n" "$OUT/$n.log"
  fi
  case "$rc" in 0) s=PASS ;; 124 | 137) s=TIMEOUT ;; *) s=FAIL ;; esac
  STATUS[$n]=$s SECS[$n]=$(($(date +%s) - t0))
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$n" "$s" "$rc" "${SECS[$n]}" "$(classify "$n")" "${RETRIED[$n]:+retried}" >>"$OUT/summary.tsv"
  echo "=== $n: $s (exit $rc, ${SECS[$n]} s)${RETRIED[$n]:+, retried once}"
done

echo; echo "==== e2e summary${LIVE:+ (live: $LIVE)}"
pass=0
for n in "${SEL[@]}"; do
  printf '%-8s %-18s %-11s %6s s   %s\n' "${STATUS[$n]}" "$n" "$(classify "$n")" "${SECS[$n]}" "$([ "${STATUS[$n]}" = PASS ] || echo "$OUT/$n.log")${RETRIED[$n]:+ RETRIED once (a Playwright call hung)}"
  [ "${STATUS[$n]}" != PASS ] || pass=$((pass + 1))
done
for n in "${SKIPPED[@]}"; do printf '%-8s %-18s %-11s %6s     %s\n' SKIP "$n" manual - "$(slurm_reason "$n" | cut -c1-100)"; done
echo "==== $pass of ${#SEL[@]} passed, $((${#SEL[@]} - pass)) failed${SKIPPED[0]:+, ${#SKIPPED[@]} manual skipped}${RETRIED[*]:+, ${#RETRIED[@]} retried once after a hung Playwright call} ($(($(date +%s) - t_all)) s); out: $OUT"
[ "$pass" = "${#SEL[@]}" ]
exit $?
}
