import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
const [dbPath,stagePath,summaryPath,secondaryPath,companionPath,outPath]=process.argv.slice(2);
const digest=x=>createHash('sha256').update(x).digest('hex');
const read=(p,sha)=>{const b=fs.readFileSync(p);assert.equal(digest(b),sha,'evidence hash mismatch '+p);return b;};
const oldSha='8a08a5ebae28e0890a0586d6d0217b6cd5e7aab88624f9e8c6c1941dc1ea33bb';
assert.equal(digest(fs.readFileSync(dbPath)),oldSha,'canonical changed: stop rather than overwrite newer data');
const official=JSON.parse(read(stagePath,'998397c2c9294c02de8688cb1aacfc8859c714ee0b563076933323a7ed9b8fe3'));
const summary=JSON.parse(read(summaryPath,'0df14e665a97352403927e117cfa86912262bcb168e4386a450e2906cd8e5607'));
const secondary=JSON.parse(read(secondaryPath,'222a62c765fcc1baa8c71bec600d2f65f9f2c361cc222547734fc55585d11cd3'));
read(companionPath,'4912237e688804cdbaed6a4d0b9a2019fd126b309c938fb21d8c1a637397959b');
const db=new DatabaseSync(dbPath);
const companion=new DatabaseSync(companionPath,{readOnly:true});
const scalar=s=>Object.values(db.prepare(s).get())[0];
assert.equal(scalar('PRAGMA quick_check'),'ok');
assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
const oldCounts=[scalar('SELECT count(*) FROM archive_races'),scalar('SELECT count(*) FROM archive_runners'),scalar('SELECT count(*) FROM v_archive_observed_starts')];
assert.deepEqual(oldCounts.slice(0,2),[13095,180418]);
assert.equal(summary.parsed_races,336);assert.equal(summary.parsed_runners,4617);
assert.equal(summary.expected_scheduled_races,360);assert.equal(summary.missing_result_ids.length,24);
assert.equal(official.length,336);assert.equal(secondary.length,40);
const oIds=new Set(official.map(x=>x.race.race_id)),sIds=new Set(secondary.map(x=>x.race_id));
assert.equal(oIds.size,336);assert.equal(sIds.size,40);assert.equal(new Set([...oIds,...sIds]).size,360);
assert.equal(secondary.filter(x=>x.race_date==='2026-11-28').length,24);
db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;');
try {
 db.exec(`
 CREATE TABLE archive_pending_result_sources(
  race_id TEXT NOT NULL,source_kind TEXT NOT NULL,race_date TEXT NOT NULL,venue_code TEXT NOT NULL,
  race_number INTEGER NOT NULL, surface TEXT,going TEXT,distance_m INTEGER,
  expected_runners INTEGER,observed_rows INTEGER NOT NULL,source_url TEXT NOT NULL,
  original_sha256 TEXT,derived_fact_sha256 TEXT NOT NULL,observed_at TEXT NOT NULL,
  fact_status TEXT NOT NULL,official_identity_status TEXT NOT NULL CHECK(official_identity_status='PENDING'),
  issues_json TEXT NOT NULL,PRIMARY KEY(race_id,source_kind));
 CREATE TABLE archive_pending_result_rows(
  race_id TEXT NOT NULL,source_kind TEXT NOT NULL,horse_number INTEGER NOT NULL,
  horse_name TEXT NOT NULL,jockey_name TEXT,finish_position INTEGER,result_status TEXT,started INTEGER CHECK(started IN (0,1)),
  horse_id TEXT CHECK(horse_id IS NULL),jockey_id TEXT CHECK(jockey_id IS NULL),payload_json TEXT NOT NULL,
  PRIMARY KEY(race_id,source_kind,horse_number),
  FOREIGN KEY(race_id,source_kind) REFERENCES archive_pending_result_sources(race_id,source_kind));
 CREATE TABLE archive_pending_source_documents(
  source_url TEXT PRIMARY KEY,original_sha256 TEXT NOT NULL,bytes INTEGER NOT NULL,observed_at TEXT NOT NULL,payload_json TEXT NOT NULL);
 CREATE TABLE archive_pending_prior_id_evidence(
  race_id TEXT NOT NULL,horse_number INTEGER NOT NULL,horse_name TEXT NOT NULL,candidate_horse_id TEXT NOT NULL,
  source_url TEXT NOT NULL,source_sha256 TEXT NOT NULL,observed_at TEXT NOT NULL,
  evidence_status TEXT NOT NULL CHECK(evidence_status='PREVIOUS_ATTESTED_ID_ORIGINAL_RECHECK_REQUIRED'),
  PRIMARY KEY(race_id,horse_number));
 CREATE TABLE archive_catchup_audit(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 `);
 const raceIns=db.prepare('INSERT INTO archive_pending_result_sources VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
 const rowIns=db.prepare('INSERT INTO archive_pending_result_rows VALUES(?,?,?,?,?,?,?,?,?,?,?)');
 const docIns=db.prepare('INSERT INTO archive_pending_source_documents VALUES(?,?,?,?,?)');
 const docMap=new Map(summary.documents.map(d=>[d.url,d]));
 for(const d of summary.documents){
  assert.match(d.sha256,/^[0-9a-f]{64}$/);assert(d.byte_count>0);
  docIns.run(d.url,d.sha256,d.byte_count,d.fetched_at,JSON.stringify(d));
 }
 const isNew=id=>{assert.match(id,/^2026[0-9]{8}$/);assert.equal(db.prepare('SELECT count(*) n FROM archive_races WHERE race_id=?').get(id).n,0);};
 const surface=s=>({turf:'芝',dirt:'ダート',jump:'障害'})[s]??s??null;
 for(const p of official){
  const r=p.race,id=r.race_id;isNew(id);
  const d=docMap.get(p.source.url);assert(d);assert.equal(d.sha256,p.source.sha256);assert.equal(r.race_date,d.date);
  assert.equal(new Set(p.runners.map(x=>x.horse_number)).size,p.runners.length);
  const verified=p.fact_status==='PDF_FIELD_AND_PLACINGS_VERIFIED_ID_PENDING';
  if(verified)assert.equal(p.runners.filter(x=>x.runner_status!=='nonstarter').length,r.expected_runners);
  raceIns.run(id,'JRA_ANNUAL_PDF',r.race_date,id.slice(4,6),r.race_number,surface(r.surface),r.going||null,r.distance_m,r.expected_runners,p.runners.length,p.source.url,p.source.sha256,digest(JSON.stringify(p)),p.source.observed_at,p.fact_status,'PENDING',JSON.stringify(p.issues));
  for(const h of p.runners){
   assert(h.horse_id===null&&h.jockey_id===null);
   const started=verified?(h.runner_status==='nonstarter'?0:1):null;
   rowIns.run(id,'JRA_ANNUAL_PDF',h.horse_number,h.horse_name,h.jockey_name??null,verified?h.finish_position:null,verified?h.runner_status:'REVIEW',started,null,null,JSON.stringify(h));
  }
 }
 for(const p of secondary){
  const id=p.race_id;isNew(id);assert.equal(p.runners.length,p.expected_horses);
  assert.equal(new Set(p.runners.map(h=>h.horse_number)).size,p.runners.length);
  if(p.race_date==='2026-11-28')assert.equal(p.runners.filter(h=>h.started).length,p.source_reported_starters);
  const kind=p.race_date==='2026-11-28'?'SECONDARY_TODAY':'SECONDARY_REVIEW';
  if(kind==='SECONDARY_REVIEW'){
   assert(oIds.has(id));const orig=official.find(o=>o.race.race_id===id);
   assert.equal(orig.fact_status,'PDF_PARSE_REVIEW');
   for(const h of p.runners)assert.equal(h.horse_name,orig.runners.find(x=>x.horse_number===h.horse_number)?.horse_name);
  }
  raceIns.run(id,kind,p.race_date,id.slice(4,6),p.race_number,surface(p.surface),p.going??null,p.distance_m??null,p.expected_horses,p.runners.length,p.source_url,null,digest(JSON.stringify(p)),p.observed_at,p.source_scope,'PENDING',JSON.stringify(['No JRA original bytes or official IDs in secondary evidence; not training eligible']));
  for(const h of p.runners){
   assert(h.horse_id===null&&h.jockey_id===null);
   rowIns.run(id,kind,h.horse_number,h.horse_name,h.jockey_name??null,h.finish_position,h.result_status,h.started?1:0,null,null,JSON.stringify(h));
  }
 }
 const normalize=s=>String(s??'').normalize('NFKC').replace(/\s+/g,'');
 const identityIns=db.prepare('INSERT INTO archive_pending_prior_id_evidence VALUES(?,?,?,?,?,?,?,?)');
 const idMap={'東京':'05','京都':'08','福島':'03'};
 let idMismatch=0;
 for(const e of companion.prepare('SELECT a.track,a.race_no,b.* FROM source_race a JOIN runner_postrace b USING(race) WHERE a.verified_checkpoint=1').all()){
  const id='2026'+idMap[e.track]+(e.track==='福島'?'03':'05')+'02'+String(e.race_no).padStart(2,'0');
  const row=db.prepare("SELECT horse_name FROM archive_pending_result_rows WHERE race_id=? AND source_kind='JRA_ANNUAL_PDF' AND horse_number=?").get(id,e.horse_number);
  if(!row||normalize(row.horse_name)!==normalize(e.horse_name)||!/^jra:20\d{8}$/.test(e.horse_id)){idMismatch++;continue;}
  identityIns.run(id,e.horse_number,e.horse_name,e.horse_id,e.source_url,e.source_sha256,e.observed_at,'PREVIOUS_ATTESTED_ID_ORIGINAL_RECHECK_REQUIRED');
 }
 const cancelIns=db.prepare('INSERT INTO archive_cancelled_scheduled_races VALUES(?,?,?,?,?,?,?,?,?,?)');
 const cancellations=[];
 for(let i=8;i<=12;i++)cancellations.push(['2026050103'+String(i).padStart(2,'0'),2026,'2026-02-07','05',i,'CANCELLED_NO_OFFICIAL_RESULT','雪・積雪により第8レース以降取りやめ','https://www.jra.go.jp/news/202602/020708.html','JRA_OFFICIAL_URL_VERIFIED_NOT_ORIGINAL_BYTE_SHA']);
 cancellations.push(['202610010604',2026,'2026-02-08','10',4,'CANCELLED_NO_OFFICIAL_RESULT','降雪の影響で第4レース取りやめ','https://www.jra.go.jp/news/202602/020809.html','JRA_OFFICIAL_URL_VERIFIED_NOT_ORIGINAL_BYTE_SHA']);
 for(const c of cancellations){assert.equal(db.prepare('SELECT count(*) n FROM archive_races WHERE race_id=?').get(c[0]).n,0);cancelIns.run(...c,0);}
 db.exec(`
 CREATE VIEW v_archive_pending_latest_result_facts AS
 SELECT s.race_id,s.race_date,s.venue_code,s.race_number,s.surface,s.going,s.distance_m,
 r.horse_number,r.horse_name,r.jockey_name,r.finish_position,r.result_status,r.started,
 s.source_kind,s.source_url,s.fact_status,s.official_identity_status
 FROM archive_pending_result_sources s JOIN archive_pending_result_rows r USING(race_id,source_kind)
 WHERE (s.source_kind='JRA_ANNUAL_PDF' AND s.fact_status='PDF_FIELD_AND_PLACINGS_VERIFIED_ID_PENDING')
 OR s.source_kind='SECONDARY_REVIEW' OR s.source_kind='SECONDARY_TODAY';
 `);
 const audit={
  baseline_sha256:oldSha,cutoff:'2026-11-28',official_pdf_capture_run:46134428961,official_pdf_artifact_id:15259331457,
  certified_races_before:oldCounts[0],certified_rows_before:oldCounts[1],certified_flat_starts_before:oldCounts[2],
  official_pdf_documents:summary.retrieved_pdf_documents,official_pdf_races:summary.parsed_races,official_pdf_rows:summary.parsed_runners,
  official_pdf_rank_verified_races:summary.verified_field_and_rank_races,official_pdf_rank_verified_rows:summary.verified_field_and_rank_rows,
  secondary_review_races:16,secondary_today_races:24,secondary_today_rows:338,
  pending_distinct_races:scalar('SELECT count(DISTINCT race_id) FROM archive_pending_result_sources'),
  pending_selected_fact_rows:scalar('SELECT count(*) FROM v_archive_pending_latest_result_facts'),
  previously_attested_nov8_id_links_pending_original_recheck:scalar('SELECT count(*) FROM archive_pending_prior_id_evidence'),
  prior_id_mismatch:idMismatch,cancellation_records_added:6,certified_new_races:0,
  remaining_official_id_or_original_reverification_races:360,
  certified_latest_race_date:scalar('SELECT max(race_date) FROM archive_races'),
  status:'PENDING_RESULT_FACTS_STORED;NOT_STRICT_OFFICIAL_ID_CERTIFIED;MODEL_UNCHANGED'
 };
 assert.equal(audit.pending_distinct_races,360);
 assert.equal(audit.pending_selected_fact_rows,4955);
 assert.equal(scalar('SELECT count(DISTINCT race_id) FROM v_archive_pending_latest_result_facts'),360);
 assert.equal(scalar('SELECT count(*) FROM archive_cancelled_scheduled_races WHERE year=2026'),6);
 assert.equal(scalar('SELECT count(*) FROM archive_races'),oldCounts[0]);
 assert.equal(scalar('SELECT count(*) FROM archive_runners'),oldCounts[1]);
 assert.equal(scalar('SELECT count(*) FROM v_archive_observed_starts'),oldCounts[2]);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
 const insertAudit=db.prepare('INSERT INTO archive_catchup_audit VALUES(?,?)');
 for(const [k,v] of Object.entries(audit))insertAudit.run(k,String(v));
 db.exec('COMMIT;');
 assert.equal(scalar('PRAGMA quick_check'),'ok');
 db.close();companion.close();
 audit.updated_db_sha256=digest(fs.readFileSync(dbPath));
 fs.writeFileSync(outPath,JSON.stringify(audit,null,2)+'\n');
 console.log(JSON.stringify(audit,null,2));
} catch(e) {try{db.exec('ROLLBACK;')}catch{};throw e;}

