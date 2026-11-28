"""One-time, bounded annual-PDF catch-up. No result HTML access; unresolved official IDs stay outside the certified archive."""
from pathlib import Path
import sys, json, hashlib, datetime, sqlite3
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "keiba_v48"))
from annual_reports import BASE, discover, fetch, download, VENUES
from annual_parser import parse_document
from pdf_performance import parse_times

# Verified from the JRA 2026 annual index as of 2026-11-28 JST.
sessions = {
 "2026-10-24": [("tokyo",4,8),("kyoto",4,8),("niigata",4,3)],
 "2026-10-25": [("tokyo",4,9),("kyoto",4,9),("niigata",4,4)],
 "2026-10-31": [("tokyo",4,10),("kyoto",4,10)],
 "2026-11-01": [("tokyo",4,11),("kyoto",4,11)],
 "2026-11-07": [("tokyo",5,1),("kyoto",5,1),("fukushima",3,1)],
 "2026-11-08": [("tokyo",5,2),("kyoto",5,2),("fukushima",3,2)],
 "2026-11-14": [("tokyo",5,3),("kyoto",5,3),("fukushima",3,3)],
 "2026-11-15": [("tokyo",5,4),("kyoto",5,4),("fukushima",3,4)],
 "2026-11-21": [("kyoto",5,5),("fukushima",3,5)],
 "2026-11-22": [("tokyo",5,5),("kyoto",5,6)],
 "2026-11-23": [("tokyo",5,6),("fukushima",3,6)],
 "2026-11-28": [("tokyo",5,7),("kyoto",5,7)],
}
expected = { (v,m,d): date for date, items in sessions.items() for v,m,d in items }
out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
rawdir = Path(sys.argv[2]); rawdir.mkdir(parents=True, exist_ok=True)
index_url = BASE + "2026.html"
index = fetch(index_url)
jobs = { (j["venue"],j["meeting"],j["day"]):j for j in discover(index, 2026) }
records=[]; errors=[]; docs=[]; expected_ids=[]
for key,date in expected.items():
    v,m,d=key
    prefix=f"2026{VENUES[v][0]}{m:02}{d:02}"
    expected_ids.extend([{"race_id":prefix+f"{n:02}","race_date":date,"venue":v} for n in range(1,13)])
    job=jobs.get(key)
    if not job:
        errors.append({"session":key,"date":date,"reason":"NOT_IN_CURRENT_OFFICIAL_PDF_INDEX"})
        continue
    item=download(job, rawdir)
    if item["status"]!="downloaded":
        errors.append({"session":key,"date":date,"reason":item.get("error")})
        continue
    b=Path(item["local_path"]).read_bytes()
    if not b.startswith(b"%PDF-") or hashlib.sha256(b).hexdigest()!=item["sha256"]:
        raise AssertionError("Original digest mismatch")
    result=parse_document(item)
    doc={k:item[k] for k in ("url","sha256","byte_count","fetched_at","venue","meeting","day")}
    doc.update(date=date,parsed_races=len(result["races"]),parser_error=result["error"])
    docs.append(doc)
    for race in result["races"]:
        if race["race_id"] not in {prefix+f"{n:02}" for n in range(1,13)} or race["race_date"]!=date:
            errors.append({"race_id":race["race_id"],"reason":"RACE_ID_OR_DATE_MISMATCH"})
            continue
        issues=json.loads(race["issues_json"])
        rows=race.pop("runners")
        metadata=json.loads(race.pop("metadata_json"))
        if result["error"]: issues.append(result["error"])
        try:
            if result["error"]: raise ValueError(result["error"])
            checked=parse_times(rows,race["expected_runners"],issues,metadata["raw_text"],True)
            for c in checked:
                assert c["horse_id"] is None and c["jockey_id"] is None
            rows=checked
            fact_status="PDF_FIELD_AND_PLACINGS_VERIFIED_ID_PENDING"
        except (ValueError,TypeError,AssertionError) as e:
            for row in rows: row["finish_position"]=None
            fact_status="PDF_PARSE_REVIEW"
            issues.append(str(e))
        records.append({"race":race,"source":{"url":doc["url"],"sha256":doc["sha256"],"observed_at":doc["fetched_at"]},"fact_status":fact_status,"issues":issues,"runners":rows})
    print(json.dumps({"session":key,"date":date,"parsed":len(result["races"]),"error":result["error"]},ensure_ascii=False),flush=True)
ids=[r["race"]["race_id"] for r in records]
assert len(ids)==len(set(ids))
for rec in records:
    nums=[x["horse_number"] for x in rec["runners"]]
    if len(nums)!=len(set(nums)):
        rec["fact_status"]="PDF_PARSE_REVIEW"
        rec["issues"].append("DUPLICATE_HORSE_NUMBER")
        rec["runners"]=[]
summary={"cutoff":"2026-11-28","official_index_url":index_url,"official_index_sha256":hashlib.sha256(index).hexdigest(),"observed_at":datetime.datetime.now(datetime.timezone.utc).isoformat(),"expected_scheduled_races":len(expected_ids),"retrieved_pdf_documents":len(docs),"parsed_races":len(records),"parsed_runners":sum(len(x["runners"]) for x in records),"verified_field_and_rank_races":sum(x["fact_status"]=="PDF_FIELD_AND_PLACINGS_VERIFIED_ID_PENDING" for x in records),"verified_field_and_rank_rows":sum(len(x["runners"]) for x in records if x["fact_status"]=="PDF_FIELD_AND_PLACINGS_VERIFIED_ID_PENDING"),"strict_identity_promoted_races":0,"missing_result_ids":[x for x in expected_ids if x["race_id"] not in ids],"errors":errors,"documents":docs}
(out/"staging.json").write_text(json.dumps(records,ensure_ascii=False,separators=(",",":")),encoding="utf8")
(out/"summary.json").write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding="utf8")
print(json.dumps({k:v for k,v in summary.items() if k not in ("documents","missing_result_ids","errors")},ensure_ascii=False),flush=True)
if not records: sys.exit(2)
