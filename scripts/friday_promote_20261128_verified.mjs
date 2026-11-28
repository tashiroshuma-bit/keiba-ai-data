import fs from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
const [dbPath,freshDir,aliasPath,auditPath]=process.argv.slice(2);
const sha=b=>createHash("sha256").update(b).digest("hex");
const norm=s=>String(s??"").normalize("NFKC").replace(/\s+/gu,"");
const jockey=s=>norm(s).replace(/^[▲△☆★◇]/u,"");
const canon=x=>Array.isArray(x)?x.map(canon):x&&typeof x==="object"?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canon(x[k])])):x;
const same=(a,b)=>JSON.stringify(canon(a))===JSON.stringify(canon(b));
const baseline="809ee661ac96c23a97dfe9eec0c937a25c61588ce5e6f5f400c2decf9f4ccb53";
assert.equal(sha(fs.readFileSync(dbPath)),baseline,"superseded DB; stop");
assert.equal(sha(fs.readFileSync(aliasPath)),"e0200ea65aaca9a478b4c8e7973e7d5c2e62755f8f4bb608ab593f52f20263a2");
for(const [name,digest] of Object.entries({
 "staging.json":"34dcb9ddb89a3db28ade1740b20e431cc0b0e68e9e6ae9d6437c686b20fade34",
 "summary.json":"410635b19dbbbd65e4fbb100b8bc2a4c164af9a6e3a5e2fb1769c23d903dcb62",
 "registry_rows.json":"41ab60b220a97c503843361df70740b219800692aa5514d46b6f69bd5b2da718",
 "registry_manifest.json":"5773e9f2b0b5032ce4632d91b7f4722eef4421916837f32b980a205f2fe10d9a"
}))assert.equal(sha(fs.readFileSync(freshDir+"/"+name)),digest,name+" source artifact hash mismatch");
const fresh=JSON.parse(fs.readFileSync(freshDir+"/staging.json"));
const summary=JSON.parse(fs.readFileSync(freshDir+"/summary.json"));
const registry=JSON.parse(fs.readFileSync(freshDir+"/registry_rows.json"));
const registryDocs=JSON.parse(fs.readFileSync(freshDir+"/registry_manifest.json"));
const aliases=JSON.parse(fs.readFileSync(aliasPath));
const d=new DatabaseSync(dbPath);
const scalar=s=>Object.values(d.prepare(s).get())[0];
assert.equal(scalar("PRAGMA quick_check"),"ok");
assert.equal(d.prepare("PRAGMA foreign_key_check").all().length,0);
const before={races:scalar("SELECT count(*) FROM archive_races"),runners:scalar("SELECT count(*) FROM archive_runners"),flat_starts:scalar("SELECT count(*) FROM v_archive_observed_starts"),jockey_starts:scalar("SELECT count(*) FROM v_archive_observed_starts WHERE jockey_id LIKE 'jra-jockey:pw04kmk%'")};
assert.deepEqual(before,{races:13095,runners:180418,flat_starts:174411,jockey_starts:169592});
const hmap=new Map(),jmap=new Map();
function add(map,key,id,record){let ids=map.get(key);if(!ids)map.set(key,ids=new Map());let arr=ids.get(id);if(!arr)ids.set(id,arr=[]);arr.push(record);}
const archived=d.prepare("SELECT a.*,b.race_date,b.source_scope,b.source_url,b.observed_at,b.source_sha256 AS race_sha FROM archive_runners a JOIN archive_races b USING(race_id) WHERE b.source_scope='JRA_OFFICIAL_ORIGINAL_SHA_VERIFIED' ORDER BY b.race_date,a.race_id,a.horse_number");
for(const r of archived.iterate()){
 assert.equal(r.race_sha,r.source_sha256);
 if(/^jra:20\d{8}$/.test(r.horse_id))add(hmap,norm(r.horse_name)+"|"+r.horse_id.slice(4,8),r.horse_id,r);
 if(/^jra-jockey:pw04kmk\d{6}$/.test(r.jockey_id)&&r.jockey_link?.includes(r.jockey_id.slice(11)))add(jmap,jockey(r.jockey_name),r.jockey_id,r);
}
const unique=map=>map?.size===1?[...map.entries()][0]:null;
const aliasBy=new Map();
for(const a of aliases.aliases){
 assert(a.prior_v12_supporting_races>=3);
 assert.equal(new Set(a.proofs.map(x=>x.race_id)).size,3);
 for(const p of a.proofs){
  const r=d.prepare("SELECT a.*,b.source_scope,b.source_url,b.race_date FROM archive_runners a JOIN archive_races b USING(race_id) WHERE a.race_id=? AND a.horse_number=?").get(p.race_id,p.horse_number);
  assert(r&&r.source_scope==="JRA_OFFICIAL_ORIGINAL_SHA_VERIFIED");
  assert.equal(r.source_sha256,p.archive_source_sha256);
  assert.equal(r.source_url,p.archive_source_url);
  assert.equal(r.horse_id,p.horse_id);
  assert.equal(r.jockey_id,a.official_jockey_id);
  assert.equal(r.jockey_id,p.official_jockey_id);
  assert.equal(jockey(r.jockey_name),a.canonical_name);
  assert.equal(jockey(p.raw_pdf_alias),a.alias);
 }
 const z=unique(jmap.get(a.canonical_name));assert(z&&z[0]===a.official_jockey_id);
 assert(!jmap.has(a.alias)||unique(jmap.get(a.alias))?.[0]===a.official_jockey_id);
 aliasBy.set(a.alias,a);
}
// Verify the registry ID namespace on overlapping previously certified horses.
// Never use a document with insufficient positive cross-checks or conflicting keys.
const validRegistry=new Map(),registryAudit=[];
for(const doc of registryDocs){
 if(doc.error){registryAudit.push(doc);continue;}
 const rows=registry.filter(r=>r.source_url===doc.url);
 assert.equal(rows.length,doc.parsed_rows);
 let agree=0,conflict=0;const knownKeys=new Set(),badKeys=new Set();
 for(const r of rows){
  assert.equal(r.source_sha256,doc.sha256);assert.equal(r.observed_at,doc.observed_at);
  assert.match(r.horse_id,/^jra:20\d{8}$/);
  assert.equal(Number(r.horse_id.slice(4,8)),r.birth_year);
  const k=norm(r.horse_name)+"|"+r.birth_year;
  const ref=hmap.get(k);
  if(ref&&!knownKeys.has(k)){knownKeys.add(k);if(ref.size===1&&ref.has(r.horse_id))agree++;else{conflict++;badKeys.add(k);}}
 }
 const accepted=agree>=50&&conflict===0;
 registryAudit.push({url:doc.url,sha256:doc.sha256,parsed_rows:rows.length,known_identity_agreements:agree,known_identity_conflicts:conflict,accepted});
 if(!accepted)continue;
 for(const r of rows){const k=norm(r.horse_name)+"|"+r.birth_year;if(!badKeys.has(k))add(validRegistry,k,r.horse_id,r);}
}
const freshBy=new Map(fresh.map(x=>[x.race.race_id,x]));
assert.equal(freshBy.size,fresh.length);
const recheckedDocs=new Map(summary.documents.map(x=>[x.url,x]));
const oldDocs=d.prepare("SELECT * FROM archive_pending_source_documents").all();
let docMatches=0;
for(const old of oldDocs){const now=recheckedDocs.get(old.source_url);if(now?.sha256===old.original_sha256)docMatches++;}
const all=d.prepare("SELECT * FROM archive_pending_result_sources WHERE source_kind='JRA_ANNUAL_PDF' ORDER BY race_date,race_id").all();
const loadRows=d.prepare("SELECT * FROM archive_pending_result_rows WHERE race_id=? AND source_kind='JRA_ANNUAL_PDF' ORDER BY horse_number");
const priorId=d.prepare("SELECT candidate_horse_id FROM archive_pending_prior_id_evidence WHERE race_id=? AND horse_number=?");
const decisions=[],promotions=[];
const age=p=>{const n=Number(norm(p.sex_age).replace(/\(cid:\d+\)/gu,"").match(/\d+/u)?.[0]);return Number.isInteger(n)&&n>=1&&n<=30?n:null;};
const sex=p=>norm(p.sex_age).match(/^[牡牝セ騸]/u)?.[0]??null;
for(const s of all){
 const reasons=[],p=freshBy.get(s.race_id),rr=loadRows.all(s.race_id);
 if(!["芝","ダート"].includes(s.surface))reasons.push("OBSTACLE_OR_UNVERIFIED_SURFACE");
 if(s.fact_status!=="PDF_FIELD_AND_PLACINGS_VERIFIED_ID_PENDING")reasons.push("PDF_FIELD_OR_RESULT_REVIEW");
 if(!p||p.source.sha256!==s.original_sha256||recheckedDocs.get(s.source_url)?.sha256!==s.original_sha256)reasons.push("ORIGINAL_PDF_SHA_NOT_REVERIFIED");
 if(p){
  if(p.fact_status!==s.fact_status||p.race.race_date!==s.race_date||p.race.race_number!==s.race_number||p.race.going!==s.going||p.race.distance_m!==s.distance_m||p.race.expected_runners!==s.expected_runners||p.runners.length!==rr.length)reasons.push("REPARSE_RACE_MISMATCH");
  const actual=new Map(p.runners.map(x=>[x.horse_number,x]));
  if(actual.size!==p.runners.length||rr.some(r=>!same(JSON.parse(r.payload_json),actual.get(r.horse_number))))reasons.push("REPARSE_RUNNER_MISMATCH");
 }
 if(!["良","稍重","重","不良"].includes(s.going)||!Number.isInteger(s.distance_m)||s.distance_m<800||s.distance_m>4200)reasons.push("RACE_METADATA_UNVERIFIED");
 if(rr.length!==s.observed_rows||rr.filter(r=>r.started===1).length!==s.expected_runners||rr.some(r=>r.started===null))reasons.push("ROSTER_OR_START_STATUS_UNVERIFIED");
 const ranks=rr.filter(r=>r.finish_position!==null).map(r=>r.finish_position).sort((a,b)=>a-b);
 if(ranks.length<3||ranks.some((x,i)=>x!==i+1)||rr.some(r=>r.started===0&&r.finish_position!==null))reasons.push("FINISH_ORDER_UNVERIFIED");
 const ids=[],missing=[],ridersMissing=[];
 if(!reasons.length){
  for(const r of rr){
   const p=JSON.parse(r.payload_json),a=age(p),birth=a?2026-a:null,k=norm(r.horse_name)+"|"+birth;
   const historical=hmap.get(k),registered=validRegistry.get(k);
   const possible=new Set([...(historical?.keys()??[]),...(registered?.keys()??[])]);
   let horseId=null,horseProof=null;
   if(birth&&possible.size===1){
    horseId=[...possible][0];
    const hist=historical?.get(horseId)?.[0],reg=registered?.get(horseId)?.[0];
    // Sex is checked if the PDF actually prints it; male-to-gelding is allowed.
    const knownSex=sex(p);
    const sexOK=!reg||!knownSex||reg.sex===knownSex||(["セ","騸"].includes(knownSex)&&reg.sex==="牡");
    if(!sexOK){horseId=null;}else if(hist){horseProof={kind:"PRIOR_OFFICIAL_ORIGINAL_EXACT_NAME_BIRTH",proof_race_id:hist.race_id,proof_horse_number:hist.horse_number,source_url:hist.source_url,sha256:hist.source_sha256,observed_at:hist.observed_at};}
    else if(reg){horseProof={kind:"JRA_EXPLICIT_REGISTRATION_NUMBER_NAME_BIRTH",source_url:reg.source_url,sha256:reg.source_sha256,observed_at:reg.observed_at,page:reg.page,line:reg.line,sex:reg.sex};}
   }
   const pId=priorId.get(s.race_id,r.horse_number);
   if(pId&&horseId&&pId.candidate_horse_id!==horseId){horseId=null;horseProof=null;reasons.push("EXISTING_SAME_RACE_ID_CONFLICT");}
   if(!horseId||!horseProof)missing.push({horse_number:r.horse_number,horse_name:r.horse_name,birth_year:birth,reason:possible.size>1?"AMBIGUOUS_ID":"NO_ATTESTED_ID"});
   const rawName=jockey(r.jockey_name),alias=aliasBy.get(rawName);
   const j=unique(jmap.get(alias?.canonical_name??rawName));
   const jproof=j?.[1]?.[0];
   const jId=j?.[0]??"";
   if(!jId&&r.started===1)ridersMissing.push({horse_number:r.horse_number,jockey_name:r.jockey_name});
   ids.push({r,horseId,horseProof,jId,jproof,alias,jockeyName:jproof?jproof.jockey_name:r.jockey_name??""});
  }
  if(missing.length)reasons.push("INCOMPLETE_OFFICIAL_HORSE_ID_COVERAGE");
  if(new Set(ids.filter(x=>x.horseId).map(x=>x.horseId)).size!==ids.filter(x=>x.horseId).length)reasons.push("DUPLICATE_HORSE_ID");
 }
 const decision={race_id:s.race_id,date:s.race_date,runners:rr.length,reasons,missing_horses:missing,missing_started_jockeys:ridersMissing,
  official_result_sha256:s.original_sha256,eligible:reasons.length===0};
 decisions.push(decision);
 if(decision.eligible)promotions.push({s,ids,decision,freshObservedAt:p.source.observed_at});
}
for(const s of d.prepare("SELECT * FROM archive_pending_result_sources WHERE source_kind='SECONDARY_TODAY' ORDER BY race_id").all()){
 decisions.push({race_id:s.race_id,date:s.race_date,runners:s.observed_rows,reasons:["NO_ORIGINAL_OFFICIAL_ANNUAL_RESULT_PDF_YET"],missing_horses:[],missing_started_jockeys:[],official_result_sha256:null,eligible:false});
}
assert.equal(decisions.length,360);
assert(promotions.length>0,"no certified races");
// Existing policy permits official horse results with unverified rider IDs
// clearly left blank; no rider or pair statistic uses blank IDs.
d.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;");
try{
 d.exec(`
 CREATE TABLE archive_final_certification(
  race_id TEXT PRIMARY KEY REFERENCES archive_races(race_id),
  certification_method TEXT NOT NULL,official_pdf_sha256 TEXT NOT NULL,
  pdf_reobserved_at TEXT NOT NULL,observed_rows INTEGER NOT NULL,
  officially_linked_horses INTEGER NOT NULL,unverified_started_jockey_rows INTEGER NOT NULL);
 CREATE TABLE archive_final_identity_lineage(
  race_id TEXT NOT NULL,horse_number INTEGER NOT NULL,birth_year INTEGER NOT NULL,
  horse_id TEXT NOT NULL,horse_method TEXT NOT NULL,horse_proof_json TEXT NOT NULL,
  jockey_id TEXT NOT NULL,jockey_method TEXT NOT NULL,jockey_proof_json TEXT,
  PRIMARY KEY(race_id,horse_number),
  FOREIGN KEY(race_id,horse_number) REFERENCES archive_runners(race_id,horse_number));
 CREATE TABLE archive_final_reconciliation_audit(race_id TEXT PRIMARY KEY,decision_json TEXT NOT NULL);
 CREATE TABLE archive_final_registry_documents(source_url TEXT PRIMARY KEY,manifest_json TEXT NOT NULL);
 `);
 const insRace=d.prepare("INSERT INTO archive_races VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
 const insRunner=d.prepare("INSERT INTO archive_runners VALUES(?,?,?,?,?,?,?,?,?,?,?)");
 const insProof=d.prepare("INSERT INTO archive_final_identity_lineage VALUES(?,?,?,?,?,?,?,?,?)");
 const insCert=d.prepare("INSERT INTO archive_final_certification VALUES(?,?,?,?,?,?,?)");
 const insAudit=d.prepare("INSERT INTO archive_final_reconciliation_audit VALUES(?,?)");
 const insDoc=d.prepare("INSERT INTO archive_final_registry_documents VALUES(?,?)");
 for(const a of registryAudit)insDoc.run(a.url,JSON.stringify(a));
 for(const q of decisions)insAudit.run(q.race_id,JSON.stringify(q));
 let addedRows=0,addedStarts=0,addedJockey=0,fullJockeyRaces=0,registryRows=0,aliasRows=0;
 for(const {s,ids,decision,freshObservedAt} of promotions){
  assert.equal(d.prepare("SELECT count(*) n FROM archive_races WHERE race_id=?").get(s.race_id).n,0);
  insRace.run(s.race_id,s.race_date,2026,s.venue_code,+s.race_id.slice(6,8),+s.race_id.slice(8,10),s.race_number,s.source_url,s.original_sha256,s.observed_at,s.observed_rows,"JRA_OFFICIAL_PDF_ORIGINAL_SHA_REVERIFIED_ATTESTED_ID_LINEAGE",s.surface,s.going,s.distance_m,1);
  let unknown=0;
  for(const x of ids){
   assert(x.horseId&&x.horseProof);
   const r=x.r;
   const status=r.started===0?"取消・除外":r.finish_position!==null?String(r.finish_position):"中止";
   insRunner.run(s.race_id,r.horse_number,norm(r.horse_name),x.horseId,r.finish_position===null?null:String(r.finish_position),status,x.jockeyName,x.jproof?.jockey_link??null,s.original_sha256,x.jId,r.started);
   const jp=x.jproof?{proof_race_id:x.jproof.race_id,proof_horse_number:x.jproof.horse_number,source_url:x.jproof.source_url,sha256:x.jproof.source_sha256,observed_at:x.jproof.observed_at,raw_pdf_jockey_name:r.jockey_name,alias_proofs:x.alias?.proofs??null}:null;
   insProof.run(s.race_id,r.horse_number,2026-age(JSON.parse(r.payload_json)),x.horseId,x.horseProof.kind,JSON.stringify(x.horseProof),x.jId,x.jId?(x.alias?"THREE_RACE_ATTESTED_PDF_ALIAS":"UNIQUE_PREVIOUS_OFFICIAL_NAME"):"UNVERIFIED",jp?JSON.stringify(jp):null);
   addedRows++;
   if(x.horseProof.kind.startsWith("JRA_EXPLICIT"))registryRows++;
   if(x.alias)aliasRows++;
   if(r.started===1){addedStarts++;if(x.jId)addedJockey++;else unknown++;}
  }
  if(unknown===0)fullJockeyRaces++;
  insCert.run(s.race_id,"ORIGINAL_OFFICIAL_PDF_AND_COMPLETE_ATTESTED_HORSE_IDS",s.original_sha256,freshObservedAt,ids.length,ids.length,unknown);
 }
 d.exec(`
 DROP VIEW v_archive_pending_latest_result_facts;
 CREATE VIEW v_archive_pending_latest_result_facts AS
 SELECT s.race_id,s.race_date,s.venue_code,s.race_number,s.surface,s.going,s.distance_m,
 r.horse_number,r.horse_name,r.jockey_name,r.finish_position,r.result_status,r.started,
 s.source_kind,s.source_url,s.fact_status,s.official_identity_status
 FROM archive_pending_result_sources s JOIN archive_pending_result_rows r USING(race_id,source_kind)
 WHERE ((s.source_kind='JRA_ANNUAL_PDF' AND s.fact_status='PDF_FIELD_AND_PLACINGS_VERIFIED_ID_PENDING')
 OR s.source_kind='SECONDARY_REVIEW' OR s.source_kind='SECONDARY_TODAY')
 AND NOT EXISTS (SELECT 1 FROM archive_races a WHERE a.race_id=s.race_id);
 `);
 const after={races:scalar("SELECT count(*) FROM archive_races"),runners:scalar("SELECT count(*) FROM archive_runners"),flat_starts:scalar("SELECT count(*) FROM v_archive_observed_starts"),jockey_starts:scalar("SELECT count(*) FROM v_archive_observed_starts WHERE jockey_id LIKE 'jra-jockey:pw04kmk%'")};
 assert.equal(after.races,before.races+promotions.length);
 assert.equal(after.runners,before.runners+addedRows);
 assert.equal(after.flat_starts,before.flat_starts+addedStarts);
 assert.equal(after.jockey_starts,before.jockey_starts+addedJockey);
 assert.equal(scalar("SELECT count(*) FROM archive_final_identity_lineage"),addedRows);
 assert.equal(scalar("SELECT count(*) FROM archive_final_certification"),promotions.length);
 assert.equal(scalar("SELECT count(DISTINCT race_id) FROM v_archive_pending_latest_result_facts"),360-promotions.length);
 assert.equal(scalar("SELECT count(*) FROM archive_runners s JOIN archive_races r USING(race_id) WHERE s.source_sha256<>r.source_sha256"),0);
 assert.equal(d.prepare("PRAGMA foreign_key_check").all().length,0);
 assert.equal(scalar("SELECT count(*) FROM archive_runners s JOIN archive_races r USING(race_id) WHERE r.year BETWEEN 2023 AND 2025"),142737);
 d.exec("COMMIT;");
 assert.equal(scalar("PRAGMA quick_check"),"ok");
 const audit={baseline_sha256:baseline,cutoff:"2026-11-28",before,after,independent_annual_pdf_capture_run:46140476989,registry_original_capture_run:46140691740,original_pdf_documents_reverified:docMatches,registry_audit:registryAudit,
  promoted_races:promotions.length,promoted_runner_records:addedRows,promoted_actual_flat_starts:addedStarts,promoted_verified_jockey_starts:addedJockey,
  promoted_missing_jockey_starts:addedStarts-addedJockey,fully_verified_jockey_races:fullJockeyRaces,official_registration_id_rows:registryRows,attested_alias_rows:aliasRows,
  pending_races:360-promotions.length,pending_records:scalar("SELECT count(*) FROM v_archive_pending_latest_result_facts"),
  certified_latest_race_date:scalar("SELECT max(race_date) FROM archive_races"),status:"PARTIAL_FINAL_CERTIFICATION_COMPLETED_NO_UNPROVEN_IDS_MODEL_UNCHANGED",
  accepted_race_ids:promotions.map(x=>x.s.race_id),decisions};
 d.close();audit.updated_db_sha256=sha(fs.readFileSync(dbPath));
 fs.writeFileSync(auditPath,JSON.stringify(audit,null,2)+"\n");
 console.log(JSON.stringify(Object.fromEntries(Object.entries(audit).filter(([k])=>!["decisions","accepted_race_ids"].includes(k))),null,2));
}catch(e){try{d.exec("ROLLBACK;");}catch{}throw e;}
