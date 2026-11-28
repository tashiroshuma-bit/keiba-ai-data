"""Bounded capture of three independently published JRA classic registration PDFs."""
from pathlib import Path
import hashlib,datetime,json,re,subprocess,sys,unicodedata
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"keiba_v48"))
from annual_reports import fetch
out=Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
tmp=Path(sys.argv[2]);tmp.mkdir(parents=True,exist_ok=True)
docs=[]
rows=[]
for edition in (2027,2026,2025):
    url=f"https://www.jra.go.jp/keiba/5dai/pdf/{edition}-01.pdf"
    try:
        b=fetch(url)
    except Exception as exc:
        docs.append({"url":url,"error":str(exc)})
        continue
    if not b.startswith(b"%PDF-"):
        raise ValueError("not a PDF: "+url)
    sha=hashlib.sha256(b).hexdigest()
    observed=datetime.datetime.now(datetime.timezone.utc).isoformat()
    pdf=tmp/f"{edition}.pdf";pdf.write_bytes(b)
    assert hashlib.sha256(pdf.read_bytes()).hexdigest()==sha
    text=subprocess.check_output(["pdftotext","-layout",str(pdf),"-"],stderr=subprocess.DEVNULL).decode("utf-8")
    if edition==2027:
        sample=[x[:110] for x in text.splitlines() if re.search(r"20\d{5,}",unicodedata.normalize("NFKC",x))]
        print("REGISTRY_LAYOUT_SAMPLE="+json.dumps(sample[:12],ensure_ascii=False),flush=True)
        import pdfplumber
        with pdfplumber.open(pdf) as doc:
            for n in (0,1,2):
                if n<len(doc.pages):
                    sample=doc.pages[n].extract_text() or ""
                    print("REGISTRY_PDFPLUMBER_SAMPLE="+json.dumps(sample.splitlines()[:10],ensure_ascii=False),flush=True)
    parsed=[]
    # The registration number, Japanese horse name and sex occupy adjacent
    # printed columns. Accept only a literal 10-digit number with the birth
    # year appropriate to the edition, and a literal Japanese horse name.
    # Row fragments and unrecognized glyphs remain unlinked.
    for page_no,page in enumerate(text.split("\f"),1):
        for lineno,raw in enumerate(page.splitlines(),1):
            line=unicodedata.normalize("NFKC",raw)
            for m in re.finditer(r"(?<!\d)(20\d{8})(?!\d)\s*([ァ-ヿー・ヽヾ\s]+?)\s*(牡|牝|セ|騸|せん)(?=\s|鹿|栗|青|黒|芦|白)",line):
                ident,name,sex=m.groups()
                name=re.sub(r"\s+","",name)
                if int(ident[:4])!=edition-3 or not (1<=len(name)<=20): continue
                parsed.append({"horse_id":"jra:"+ident,"horse_name":name,"sex":sex,"birth_year":int(ident[:4]),
                    "source_url":url,"source_sha256":sha,"observed_at":observed,"page":page_no,"line":lineno})
    # Preserve all duplicate/conflicting observations for fail-closed matching.
    docs.append({"url":url,"sha256":sha,"byte_count":len(b),"observed_at":observed,"parsed_rows":len(parsed),
        "text_sha256":hashlib.sha256(text.encode()).hexdigest()})
    rows.extend(parsed)
    print(json.dumps({"edition":edition,"sha256":sha,"rows":len(parsed)},ensure_ascii=False),flush=True)
(out/"registry_rows.json").write_text(json.dumps(rows,ensure_ascii=False,separators=(",",":")),encoding="utf8")
(out/"registry_manifest.json").write_text(json.dumps(docs,ensure_ascii=False,indent=2),encoding="utf8")
if not rows:print('No parsed registration rows; keep original PDF hash evidence and review',flush=True)
