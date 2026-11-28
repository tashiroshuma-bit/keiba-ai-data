#!/usr/bin/env bash
set -euo pipefail
repo_branch='data/friday-three-year-history'
baseline='8a08a5ebae28e0890a0586d6d0217b6cd5e7aab88624f9e8c6c1941dc1ea33bb'
candidate="$(realpath "$1")"
audit="$(realpath "$2")"
manifest="$(realpath "$3")"
code_sha="$(git rev-parse HEAD)"
candidate_sha="$(sha256sum "$candidate" | cut -d ' ' -f 1)"
[[ "$candidate_sha" == "$(jq -r .updated_db_sha256 "$audit")" ]] || exit 2
check() {
 local db="$1"
 [[ "$(sqlite3 -readonly "$db" 'PRAGMA quick_check;')" == ok ]]
 [[ -z "$(sqlite3 -readonly "$db" 'PRAGMA foreign_key_check;')" ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM archive_races;')" == 13095 ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM archive_runners;')" == 180418 ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM v_archive_observed_starts;')" == 174411 ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM archive_cancelled_scheduled_races WHERE year=2026;')" == 6 ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM archive_cancelled_scheduled_races WHERE year BETWEEN 2023 AND 2025;')" == 3 ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(DISTINCT race_id) FROM v_archive_pending_latest_result_facts;')" == 360 ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM v_archive_pending_latest_result_facts;')" == 4955 ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM archive_pending_prior_id_evidence;')" == 497 ]]
}
check "$candidate"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
sqlite3 -readonly "$candidate" .dump | gzip -9 -n > "$tmp/history.dump.sql.gz"
dump_sha="$(sha256sum "$tmp/history.dump.sql.gz" | cut -d ' ' -f 1)"
gzip -dc "$tmp/history.dump.sql.gz" | sqlite3 -bail "$tmp/rebuilt.sqlite"
check "$tmp/rebuilt.sqlite"
git fetch --no-tags origin "refs/heads/$repo_branch"
git show FETCH_HEAD:snapshots/archived_official_history.sqlite.sha256 > "$tmp/current.sha256"
[[ "$(cut -d ' ' -f 1 "$tmp/current.sha256")" == "$baseline" ]] || { echo "STOP: canonical already changed; do not overwrite"; exit 2; }
git checkout -B "$repo_branch" FETCH_HEAD
cp "$candidate" snapshots/archived_official_history.sqlite
cp "$tmp/history.dump.sql.gz" snapshots/archived_official_history.dump.sql.gz
cp "$audit" snapshots/catchup_20261128_audit.json
cp "$manifest" snapshots/catchup_20261128_pdf_manifest.json
sha256sum snapshots/archived_official_history.sqlite > snapshots/archived_official_history.sqlite.sha256
sha256sum snapshots/archived_official_history.dump.sql.gz > snapshots/archived_official_history.dump.sql.gz.sha256
printf 'scope=2023_2025_CERTIFIED_AND_2026_PARTIAL_CERTIFIED;2026_10_24_TO_11_28_PENDING_RESULT_FACTS;NO_UNVERIFIED_ID_PROMOTION\ncode_sha=%s\nsource_archive_workflow_run=43776666478\npending_catchup_workflow_run=46134428961\nraces=13095\nhorse_results=180418\n2026_cancelled=6\ncertified_latest_race_date=2026-10-18\npending_through_date=2026-11-28\npending_distinct_races=360\npending_selected_fact_rows=4955\nsha256=%s\nsql_dump_gzip_sha256=%s\nsaved_utc=%s\n' "$code_sha" "$candidate_sha" "$dump_sha" "$(date -u +%FT%TZ)" > snapshots/archived_official_history.status
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git add snapshots/archived_official_history.sqlite snapshots/archived_official_history.dump.sql.gz snapshots/archived_official_history.sqlite.sha256 snapshots/archived_official_history.dump.sql.gz.sha256 snapshots/archived_official_history.status snapshots/catchup_20261128_audit.json snapshots/catchup_20261128_pdf_manifest.json
git commit -m 'Append 2026 JRA pending result facts through Nov 28 and six documented cancellations'
git push origin "HEAD:refs/heads/$repo_branch"
git fetch --no-tags origin "refs/heads/$repo_branch"
git show FETCH_HEAD:snapshots/archived_official_history.sqlite > "$tmp/readback.sqlite"
git show FETCH_HEAD:snapshots/archived_official_history.dump.sql.gz > "$tmp/readback.dump.sql.gz"
[[ "$(sha256sum "$tmp/readback.sqlite" | cut -d ' ' -f 1)" == "$candidate_sha" ]]
[[ "$(sha256sum "$tmp/readback.dump.sql.gz" | cut -d ' ' -f 1)" == "$dump_sha" ]]
check "$tmp/readback.sqlite"
gzip -dc "$tmp/readback.dump.sql.gz" | sqlite3 -bail "$tmp/readback.rebuilt.sqlite"
check "$tmp/readback.rebuilt.sqlite"
echo "PERSISTED_REMOTE_READBACK_AND_SQL_REPLAY_VERIFIED db_sha=$candidate_sha pending_races=360 pending_selected_rows=4955 cancelled_2026=6"
