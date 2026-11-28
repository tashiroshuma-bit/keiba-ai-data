#!/usr/bin/env bash
set -euo pipefail
branch='data/friday-three-year-history'
baseline='809ee661ac96c23a97dfe9eec0c937a25c61588ce5e6f5f400c2decf9f4ccb53'
candidate="$(realpath "$1")"
audit="$(realpath "$2")"
registry="$(realpath "$3")"
code_sha="$(git rev-parse HEAD)"
sha="$(sha256sum "$candidate" | cut -d ' ' -f 1)"
[[ "$sha" == "$(jq -r .updated_db_sha256 "$audit")" ]] || exit 2
[[ "$(jq -r .baseline_sha256 "$audit")" == "$baseline" ]] || exit 2
promoted="$(jq -r .promoted_races "$audit")"; added="$(jq -r .promoted_runner_records "$audit")"
pending="$(jq -r .pending_races "$audit")"; pending_rows="$(jq -r .pending_records "$audit")"
races="$(jq -r .after.races "$audit")"; runners="$(jq -r .after.runners "$audit")"
flat="$(jq -r .after.flat_starts "$audit")"; jockey="$(jq -r .after.jockey_starts "$audit")"
latest="$(jq -r .certified_latest_race_date "$audit")"
[[ "$promoted" -gt 0 && "$((promoted + pending))" == 360 ]] || exit 2
check() {
 local db="$1"
 [[ "$(sqlite3 -readonly "$db" 'PRAGMA quick_check;')" == ok ]]
 [[ -z "$(sqlite3 -readonly "$db" 'PRAGMA foreign_key_check;')" ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM archive_races;')" == "$races" ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM archive_runners;')" == "$runners" ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM v_archive_observed_starts;')" == "$flat" ]]
 [[ "$(sqlite3 -readonly "$db" "SELECT count(*) FROM v_archive_observed_starts WHERE jockey_id LIKE 'jra-jockey:pw04kmk%';")" == "$jockey" ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM archive_final_certification;')" == "$promoted" ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM archive_final_identity_lineage;')" == "$added" ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM archive_final_reconciliation_audit;')" == 360 ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(DISTINCT race_id) FROM v_archive_pending_latest_result_facts;')" == "$pending" ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM v_archive_pending_latest_result_facts;')" == "$pending_rows" ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM archive_cancelled_scheduled_races WHERE year=2026;')" == 6 ]]
 [[ "$(sqlite3 -readonly "$db" "SELECT count(*) FROM archive_runners a JOIN archive_races r USING(race_id) WHERE r.year BETWEEN 2023 AND 2025;")" == 142737 ]]
 [[ "$(sqlite3 -readonly "$db" 'SELECT count(*) FROM archive_runners a JOIN archive_races r USING(race_id) WHERE a.source_sha256<>r.source_sha256;')" == 0 ]]
 for year in 2023 2024 2025; do
  [[ "$(sqlite3 -readonly "$db" "SELECT (SELECT count(*) FROM archive_races WHERE year=$year)+(SELECT count(*) FROM archive_cancelled_scheduled_races WHERE year=$year);")" == 3456 ]]
 done
}
check "$candidate"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
sqlite3 -readonly "$candidate" .dump | gzip -9 -n > "$tmp/history.dump.sql.gz"
dump_sha="$(sha256sum "$tmp/history.dump.sql.gz" | cut -d ' ' -f 1)"
gzip -dc "$tmp/history.dump.sql.gz" | sqlite3 -bail "$tmp/local-rebuilt.sqlite"
check "$tmp/local-rebuilt.sqlite"
git fetch --no-tags origin "refs/heads/$branch"
git show FETCH_HEAD:snapshots/archived_official_history.sqlite.sha256 > "$tmp/current.sha256"
[[ "$(cut -d ' ' -f 1 "$tmp/current.sha256")" == "$baseline" ]] || { echo "STOP: canonical changed"; exit 2; }
git checkout -B "$branch" FETCH_HEAD
cp "$candidate" snapshots/archived_official_history.sqlite
cp "$tmp/history.dump.sql.gz" snapshots/archived_official_history.dump.sql.gz
cp "$audit" snapshots/final_reconciliation_20261128_audit.json
cp "$registry" snapshots/final_reconciliation_20261128_registry_manifest.json
sha256sum snapshots/archived_official_history.sqlite > snapshots/archived_official_history.sqlite.sha256
sha256sum snapshots/archived_official_history.dump.sql.gz > snapshots/archived_official_history.dump.sql.gz.sha256
printf 'scope=2023_2025_CERTIFIED;2026_PARTIAL_CERTIFIED_PLUS_UNVERIFIED_PENDING\ncode_sha=%s\nraces=%s\nhorse_results=%s\ncertified_flat_starts=%s\ncertified_jockey_id_starts=%s\n2026_cancelled=6\ncertified_latest_race_date=%s\ncertified_added_races_20261128=%s\ncertified_added_rows_20261128=%s\npending_through_date=2026-11-28\npending_distinct_races=%s\npending_selected_fact_rows=%s\nsha256=%s\nsql_dump_gzip_sha256=%s\nsaved_utc=%s\n' "$code_sha" "$races" "$runners" "$flat" "$jockey" "$latest" "$promoted" "$added" "$pending" "$pending_rows" "$sha" "$dump_sha" "$(date -u +%FT%TZ)" > snapshots/archived_official_history.status
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git add snapshots/archived_official_history.sqlite snapshots/archived_official_history.dump.sql.gz snapshots/archived_official_history.sqlite.sha256 snapshots/archived_official_history.dump.sql.gz.sha256 snapshots/archived_official_history.status snapshots/final_reconciliation_20261128_audit.json snapshots/final_reconciliation_20261128_registry_manifest.json
git commit -m "Certify $promoted JRA races using reverified official PDFs and attested identity lineage"
git push origin "HEAD:refs/heads/$branch"
git fetch --no-tags origin "refs/heads/$branch"
git show FETCH_HEAD:snapshots/archived_official_history.sqlite > "$tmp/readback.sqlite"
git show FETCH_HEAD:snapshots/archived_official_history.dump.sql.gz > "$tmp/readback.dump.sql.gz"
[[ "$(sha256sum "$tmp/readback.sqlite" | cut -d ' ' -f 1)" == "$sha" ]]
[[ "$(sha256sum "$tmp/readback.dump.sql.gz" | cut -d ' ' -f 1)" == "$dump_sha" ]]
check "$tmp/readback.sqlite"
gzip -dc "$tmp/readback.dump.sql.gz" | sqlite3 -bail "$tmp/remote-rebuilt.sqlite"
check "$tmp/remote-rebuilt.sqlite"
echo "FINAL_CERTIFIED_REMOTE_READBACK_SQL_REPLAY_OK races_added=$promoted rows_added=$added remaining_pending=$pending SHA256=$sha"
