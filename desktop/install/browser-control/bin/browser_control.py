#!/usr/bin/env python3
"""Browser control via collab relay. Pairing: --pair CODE --relay URL redeems
one-time code, stores long-term credential in credential.json (0600) next to
this helper. Commands read it and send x-relay-token header. No member."""
import argparse,json,os,sys,urllib.error,urllib.request
from pathlib import Path
HERE=Path(__file__).resolve().parent
CRED=HERE/"credential.json"
def post(url,body,headers=None,timeout=65):
    req=urllib.request.Request(url,data=json.dumps(body).encode(),method="POST",
        headers={"content-type":"application/json",**(headers or {})})
    try:
        with urllib.request.urlopen(req,timeout=timeout) as r:return r.status,json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:return e.code,json.loads(e.read() or b"{}")
        except Exception:return e.code,{"ok":False,"error":"non-JSON response"}
def main_pair(relay,code):
    relay=relay.rstrip("/")
    st,d=post(relay+"/pairing/redeem",{"code":code},timeout=15)
    if st!=200 or not d.get("credential"):
        print(json.dumps(d,ensure_ascii=False));return 1
    tmp=CRED.with_suffix(".tmp")
    tmp.write_text(json.dumps({"relay_url":relay,"credential":d["credential"]}))
    os.chmod(tmp,0o600);tmp.replace(CRED);os.chmod(CRED,0o600)
    print(json.dumps({"ok":True,"paired":True,"relay":relay}));return 0
def main():
    ap=argparse.ArgumentParser();ap.add_argument("command",nargs="?",default='{"action":"help"}')
    ap.add_argument("--relay");ap.add_argument("--pair")
    a=ap.parse_args()
    if a.pair:
        if not a.relay:print(json.dumps({"ok":False,"error":"--relay required with --pair"}));return 2
        return main_pair(a.relay,a.pair)
    if not CRED.is_file():
        pj=HERE/"pairing.json"
        if pj.is_file():
            cfg=json.loads(pj.read_text())
            return main_pair(cfg["relay_url"],cfg["pairing_code"]) or main()
        print(json.dumps({"ok":False,"error":"not paired: run with --pair <code> --relay <url>"}));return 2
    cfg=json.loads(CRED.read_text());relay=(a.relay or cfg["relay_url"]).rstrip("/")
    cmd=json.loads(a.command)
    sec=min(120.,max(5.,float(cmd.get("timeoutSec") or 60)))
    st,d=post(relay+"/command",cmd,{"x-relay-token":cfg["credential"]},timeout=sec+5)
    print(json.dumps(d,ensure_ascii=False))
    return 0 if st==200 and d.get("ok") is not False else 1
if __name__=="__main__":raise SystemExit(main())
