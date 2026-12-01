#!/usr/bin/env python3
"""Also: python3 tools/merge_traces.py --file payloads.txt  (one JSON payload per line, from the upload form emails).
Merge user-uploaded traces (GitHub issues titled "مسار: ...") into data/community.json.
Usage: python3 tools/merge_traces.py [--close]   (needs no token for reading public issues)
Review each trace printed before committing. Skips duplicates and anything malformed."""
import json, re, sys, urllib.request
REPO = 'Ibrahim-elrashidy/tareek'
def get(url):
    r = urllib.request.Request(url, headers={'User-Agent': 'tareek-merge'})
    return json.load(urllib.request.urlopen(r, timeout=30))
db = json.load(open('data/community.json', encoding='utf-8'))
have = {t['id'] for t in db['traces']}
added = 0
import hashlib
items = []
if '--file' in sys.argv:
    for line in open(sys.argv[sys.argv.index('--file') + 1], encoding='utf-8'):
        line = line.strip()
        if line: items.append({'title': 'مسار', 'number': 'f' + hashlib.sha1(line.encode()).hexdigest()[:10], 'body': '```json\n' + line + '\n```'})
else:
    items = get(f'https://api.github.com/repos/{REPO}/issues?state=open&per_page=100')
for it in items:
    if 'pull_request' in it or not it['title'].startswith('مسار'): continue
    m = re.search(r'```json\s*(\{.*?\})\s*```', it.get('body') or '', re.S)
    if not m: continue
    try:
        d = json.loads(m.group(1)); c = d['c']
        assert d.get('v') == 1 and 2 <= len(c) <= 3000
        assert all(len(p) == 2 and 24 < p[0] < 37 and 21 < p[1] < 32 for p in c)
    except Exception as e:
        print('skip', it['number'], e); continue
    tid = 'gh%s' % it['number']
    if tid in have: continue
    db['traces'].append({'id': tid, 'vehicle': str(d.get('vehicle', ''))[:30], 'line': str(d.get('line', ''))[:60],
                         'from': str(d.get('from', ''))[:60], 'to': str(d.get('to', ''))[:60], 'c': c})
    added += 1; print('added', tid, d.get('vehicle'), d.get('line'), d.get('from'), '->', d.get('to'), len(c), 'pts')
json.dump(db, open('data/community.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('total', len(db['traces']), 'new', added)
