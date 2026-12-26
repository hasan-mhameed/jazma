// 📄 ui/guideUI.js
// دليل اللعبة — نافذة بتبويبين: القواعد، والأدوات (كل العناصر والقدرات ووظائفها)

import { GUIDE_ITEMS, GUIDE_RULES } from "./guideData.js?v=1798320575";
import { getPowerIcon } from "./powerIcons.js?v=1798320575";
import { esc } from "./safeText.js?v=1798320575";

let _built = false;

export function initGuide() {
  const btn = document.getElementById('guide-btn');
  if (btn) btn.addEventListener('click', () => openGuide());
}

// tab: 'tools' (زر ؟ جنب المخزون) | 'rules' (من نافذة الخبرة)
export function openGuide(tab = 'tools') {
  buildOverlay();
  const overlay = document.getElementById('guide-overlay');
  if (!overlay) return;
  showTab(tab === 'rules' ? 'rules' : 'tools');
  overlay.classList.remove('hidden');
  requestAnimationFrame(() => overlay.classList.add('show'));
}

function showTab(tab) {
  for (const t of ['rules', 'tools']) {
    document.getElementById('guide-' + t)?.classList.toggle('hidden', t !== tab);
    const b = document.getElementById('guide-tab-' + t);
    b?.classList.toggle('active', t === tab);
    b?.setAttribute('aria-selected', String(t === tab));
  }
  const panel = document.querySelector('#guide-overlay .guide-panel');
  if (panel) panel.scrollTop = 0;
}

function closeGuide() {
  const overlay = document.getElementById('guide-overlay');
  if (!overlay) return;
  overlay.classList.remove('show');
  setTimeout(() => overlay.classList.add('hidden'), 280);
}

function buildOverlay() {
  if (_built) return;
  _built = true;

  const overlay = document.createElement('div');
  overlay.id = 'guide-overlay';
  overlay.className = 'guide-overlay hidden';

  const panel = document.createElement('div');
  panel.className = 'guide-panel';

  // رأس
  const head = document.createElement('div');
  head.className = 'guide-head';
  head.innerHTML = `
    <div class="guide-tabs" role="tablist" aria-label="دليل اللعبة">
      <button id="guide-tab-rules" class="guide-tab" role="tab" aria-controls="guide-rules">📜 القواعد</button>
      <button id="guide-tab-tools" class="guide-tab" role="tab" aria-controls="guide-tools">🧰 الأدوات</button>
    </div>
    <button class="guide-close" aria-label="إغلاق">✕</button>
  `;
  panel.appendChild(head);

  // القواعد
  const rules = document.createElement('div');
  rules.className = 'guide-body';
  rules.id = 'guide-rules';
  GUIDE_RULES.forEach(rule => {
    const card = document.createElement('div');
    card.className = 'guide-card guide-rule';
    card.innerHTML = `
      <div class="gr-icon">${esc(rule.icon)}</div>
      <div class="gc-info">
        <div class="gc-top"><span class="gc-name">${esc(rule.name)}</span></div>
        <div class="gc-desc">${esc(rule.desc)}</div>
      </div>
    `;
    rules.appendChild(card);
  });
  panel.appendChild(rules);

  // الأدوات — بطاقات
  const body = document.createElement('div');
  body.className = 'guide-body';
  body.id = 'guide-tools';

  GUIDE_ITEMS.forEach(item => {
    const card = document.createElement('div');
    card.className = 'guide-card';
    // v36.0 (1.10): الأيقونة من getPowerIcon (نفس SVG الجدول) وكل نص يمرّ بـ esc — لا HTML بلا تهريب إلا أيقوناتنا
    card.innerHTML = `
      <div class="gc-icon">${getPowerIcon(item.key)}</div>
      <div class="gc-info">
        <div class="gc-top">
          <span class="gc-name">${esc(item.name)}</span>
          <span class="gc-kind">${esc(item.kind)}</span>
        </div>
        <div class="gc-desc">${esc(item.desc)}</div>
        <div class="gc-how">🎯 ${esc(item.how)}</div>
      </div>
    `;
    // 3.3د: ألوان النوع من JS لا من style="…" (تمنعه CSP)
    const kind = card.querySelector('.gc-kind');
    kind.style.background = item.kindColor + '22';
    kind.style.color = item.kindColor;
    kind.style.border = '1px solid ' + item.kindColor + '55';
    body.appendChild(card);
  });

  panel.appendChild(body);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  head.querySelector('.guide-close').addEventListener('click', closeGuide);
  head.querySelector('#guide-tab-rules').addEventListener('click', () => showTab('rules'));
  head.querySelector('#guide-tab-tools').addEventListener('click', () => showTab('tools'));
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeGuide(); });
}
