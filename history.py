#!/usr/bin/env python3
"""history.json(뷰어·앱 업데이트 기록)에 지금 파일의 새 버전을 덧붙입니다.
버전을 올린 뒤, commit 하기 전에 실행합니다: python3 -I history.py"""
import datetime, json, os, re

ROOT = os.path.dirname(os.path.abspath(__file__))
KST = datetime.timezone(datetime.timedelta(hours=9))
APPS = {'index.html': 'Viewer', 'Terminal.html': 'Terminal', 'file_box.html': '파일함',
        'moon_dash.html': 'Moon Dash', 'line_drop.html': 'Line_Drop', 'mathemia.html': 'MATHEMIA',
        'music-player.html': '음악 플레이어', 'photo_box.html': '사진 보관함', 'starlight_beat.html': 'Starlight Beat',
        'space_shooting.html': 'space_shooting', 'terminal_dojo.html': '터미널 훈련소', 'tongtong_run.html': 'tongtong_run', 'remote.html': 'Remote'}
VIEWER = [r'id=["\']viewerVer["\'][^>]*>\s*v([\d.]+)', r"html-viewer-v([\d.]+)"]
APP = [r'<meta\s+name=["\'](?:app-)?version["\']\s+content=["\']v?([\d.]+)',
       r'\b(?:APP_)?VERSION\s*=\s*["\']v?([\d.]+)["\']', r'\bid=["\']ver["\'][^>]*>\s*v([\d.]+)\s*<',
       r'>\s*v(\d+(?:\.\d+)*)\s*</']

def norm(v):  # v1.9 = v1.09, v6 = v6.00
    a = v.strip('.').split('.')
    return 'v' + a[0] + '.' + (a[1] if len(a) > 1 else '00').zfill(2)

def find(patterns, text):
    for p in patterns:
        m = re.search(p, text, 0 if 'VERSION' in p else re.I)
        if m:
            return norm(m.group(1))

def version(path, read):
    if path == 'index.html':
        return find(VIEWER[:1], read('index.html')) or find(VIEWER[1:], read('sw.js'))
    return find(APP, read(path))

def stamp(t):
    return t.astimezone(KST).strftime('%Y-%m-%d %H:%M')

# 번호를 다시 매기기 전 표기가 남은 파일
OLD = {}
SAME = {'tongtong_run': 'Moon Dash', '터미널 훈련소': 'Terminal'}

def build():
    # 적혀 있는 줄은 그대로 두고, 지금 파일에 있는 새 버전만 더함
    try:
        with open(os.path.join(ROOT, 'history.json'), encoding='utf-8') as f:
            rows = json.load(f)
    except OSError:
        rows = []
    seen = {(SAME.get(n, n), v) for _, n, v in rows}
    now = datetime.datetime.now(KST).strftime('%Y-%m-%d %H:%M')

    def read(p):
        try:
            with open(os.path.join(ROOT, p), encoding='utf-8', errors='replace') as f:
                return f.read()
        except OSError:
            return ''
    new = []
    for path, name in APPS.items():
        v = version(path, read)
        v = OLD.get(name, {}).get(v, v)
        if v and (name, v) not in seen:
            seen.add((name, v))
            new.append([now, name, v])
    return new + rows

if __name__ == '__main__':
    rows = build()
    with open(os.path.join(ROOT, 'history.json'), 'w', encoding='utf-8') as f:
        f.write('[\n' + ',\n'.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) for r in rows) + '\n]\n')
    print(len(rows))
