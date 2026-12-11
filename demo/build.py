# Builds one self-contained demo page from the real app (public/app.js + style.css) and demo/shim.js.
import re, pathlib, base64
R = pathlib.Path(__file__).resolve().parent.parent
css = (R/'public/style.css').read_text()
js = (R/'public/app.js').read_text().replace('</script', '<\\/script')
js = re.sub(r'//# sourceMappingURL=.*', '', js)
shim = (R/'demo/shim.js').read_text()
icon = base64.b64encode((R/'public/icon-192.png').read_bytes()).decode()
html = f'''<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ACE Protocol — демо</title>
<meta name="claude:search" content="Interactive demo of ACE Protocol, a phone app for rental car handover and return protocols. Pick a branch, open saved cars, take 24 photos, sign and finish a return, with sample cars. Dark interface with lime buttons and pill switches.">
<link rel="icon" href="data:image/png;base64,{icon}">
<style>{css}
.demobar{{background:#d3ec6c;color:#11140a;font:700 13px/1.3 -apple-system,Segoe UI,sans-serif;text-align:center;padding:7px 12px}}
</style>
<script>try{{if(localStorage.getItem('cp_theme')!=='light')document.documentElement.classList.add('dark')}}catch(e){{document.documentElement.classList.add('dark')}}
try{{if(!localStorage.getItem('cp_lang'))localStorage.setItem('cp_lang','ru')}}catch(e){{}}</script>
</head>
<body>
<div class="demobar">Демо ACE Protocol: машины примерные, после перезагрузки всё начинается заново</div>
<div id="app"><div class="boot">ACE <b>Protocol</b></div></div>
<input type="file" id="cam" accept="image/*" capture="environment" hidden>
<div id="toast" role="status" aria-live="polite"></div>
<div id="big" hidden><img id="bigimg" alt=""></div>
<script>{shim}</script>
<script>{js}</script>
</body>
</html>'''
out = R/'demo/ace-protocol-demo.html'
out.write_text(html)
print(out, len(html))
