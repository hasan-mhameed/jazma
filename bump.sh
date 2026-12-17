#!/bin/bash
TS=$(date +%s)

# 1. version في index.html
sed -i "s/main\.js?v=[0-9]*/main.js?v=${TS}/" index.html
sed -i "s/bootHint\.js?v=[0-9]*/bootHint.js?v=${TS}/" index.html

# 1ب. ملفات التنسيق برقم الإصدار نفسه (3.6أ، فحص 2026-12-12: style.css برابط ثابت بقي قديماً من GitHub نحو 10 دقائق بعد
#     النشر — JS جديد وتنسيق قديم، فشريط "بانتظار عودته" انبنى بلا تنسيق في آخر الصفحة خارج الشاشة)
sed -i -E "s#(href=\"(\./)?css/[A-Za-z0-9_-]+\.css)(\?v=[0-9]+)?\"#\1?v=${TS}\"#g" index.html

# 2. service worker
sed -i "s/jazma-v[0-9]*/jazma-v${TS}/" service-worker.js

# 3. version في كل local imports داخل ملفات JS
find js -name "*.js" -print0 | xargs -0 perl -pi -e "
  s|from (\")(\.{1,2}/[^\"?]+)\.js(\?v=\d+)?(\")| 'from ' . \$1 . \$2 . '.js?v=${TS}' . \$4 |ge;
  s|from (\')(\.{1,2}/[^\'?]+)\.js(\?v=\d+)?(\')| 'from ' . \$1 . \$2 . '.js?v=${TS}' . \$4 |ge;
  s|import\((\"\|\')(\.{1,2}/[^\"\'?]+)\.js(\?v=\d+)?(\"\|\')\)| 'import(' . \$1 . \$2 . '.js?v=${TS}' . \$4 . ')' |ge;
"

echo "✅ Version bumped to: ${TS}"

# رفع على GitHub
git add .
git commit -m "v${TS}"
git push

echo "🚀 تم الرفع على GitHub!"
