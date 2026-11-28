"""Verified original PDF registration IDs, with established JRA Adobe-Japan1 digit glyph mapping."""
from pathlib import Path
import hashlib,datetime,json,re,sys,unicodedata
import pdfplumber
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"keiba_v48"))
from annual_reports import fetch
out=Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
tmp=Path(sys.argv[2]);tmp.mkdir(parents=True,exist_ok=True)
expected={2027:"ca7bc1ae03f5d1d993bee27eae7c097b0491f67e7200d5cc0484c7de62443f4b",2026:"acede813ab4e980e27fe2d51099ecc0cb54e1bc198295f32f8599211b4a841ef",2025:"64a90547d4689abd4bf750b695e8fc088cba723be30d79dce5189af9fffac780"}
docs=[];rows=[]
def decode(s):
    # Same confirmed numeric CIDs as annual_parser.normalize. Only decode 9872..9881.
    return unicodedata.normalize("NFKC",re.sub(r"\(cid:(\d+)\)",lambda m:str(int(m[1])-9872) if 9872<=int(m[1])<=9881 else m[0],s))
for edition,expected_sha in expected.items():
    url=f"https://www.jra.go.jp/keiba/5dai/pdf/{edition}-01.pdf"
    try: b=fetch(url)
    except Exception as exc:
        docs.append({"url":url,"error":str(exc)})
        continue
    if not b.startswith(b"%PDF-"): raise ValueError("not PDF")
    sha=hashlib.sha256(b).hexdigest()
    if sha!=expected_sha:
        docs.append({"url":url,"error":"ORIGINAL_BYTES_CHANGED","sha256":sha,"expected_sha256":expected_sha})
        continue
    obs=datetime.datetime.now(datetime.timezone.utc).isoformat()
    pdf=tmp/f"{edition}.pdf";pdf.write_bytes(b)
    assert hashlib.sha256(pdf.read_bytes()).hexdigest()==sha
    parsed=[];text_digest=hashlib.sha256()
    with pdfplumber.open(pdf) as f:
        for page_no,page in enumerate(f.pages,1):
            raw=page.extract_text() or ""
            text_digest.update(raw.encode())
            for lineno,raw_line in enumerate(raw.splitlines(),1):
                line=decode(raw_line)
                for m in re.finditer(r"(?<!\d)(20\d{8})(?!\d)\s*([ァ-ヿー・ヽヾ \t]+?)\s*(牡|牝|セ|騸|せん)(?=\s|鹿|栗|青|黒|芦|白)",line):
                    ident,name,sex=m.groups()
                    name=re.sub(r"\s+","",name)
                    if int(ident[:4])!=edition-3 or not (1<=len(name)<=20):continue
                    parsed.append({"horse_id":"jra:"+ident,"horse_name":name,"sex":sex,"birth_year":int(ident[:4]),"source_url":url,"source_sha256":sha,"observed_at":obs,"page":page_no,"line":lineno})
            page.close()
    docs.append({"url":url,"sha256":sha,"byte_count":len(b),"observed_at":obs,"parsed_rows":len(parsed),"text_sha256":text_digest.hexdigest(),"method":"PDFPLUMBER_EXACT_REGISTRATION_NUMBER_NAME_SEX; ADOBE_JAPAN1_CID9872_9881_DIGITS"})
    rows.extend(parsed)
    print(json.dumps({"edition":edition,"sha256":sha,"parsed_rows":len(parsed),"sample":parsed[:2]},ensure_ascii=False),flush=True)
(out/"registry_rows.json").write_text(json.dumps(rows,ensure_ascii=False,separators=(",",":")),encoding="utf8")
(out/"registry_manifest.json").write_text(json.dumps(docs,ensure_ascii=False,indent=2),encoding="utf8")
if not rows:sys.exit(2)
