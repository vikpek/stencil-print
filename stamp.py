"""Stamp a fresh version into the app so browsers (Bluefy on the iPad) cannot run a stale cached copy.
Run before every commit that changes the app:  python stamp.py"""
import re, time, pathlib

version = time.strftime('%y%m%d-%H%M')
root = pathlib.Path(__file__).parent
for name in ('index.html', 'app.js'):
    f = root / name
    s = f.read_text(encoding='utf-8')
    s = re.sub(r'\?v=[\w-]+', f'?v={version}', s)
    s = re.sub(r"const VERSION = '[\w-]*';", f"const VERSION = '{version}';", s)
    f.write_text(s, encoding='utf-8', newline='\n')
print(version)
