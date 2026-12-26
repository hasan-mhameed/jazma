// 📄 ui/xpUI.js
// شريط XP في user-bar + popup ترقية المستوى

import { getXP, getLevelFromXP, LEVELS, XP_RULES } from "../xp.js?v=1798320575";
import { getCurrentUser } from "../auth.js?v=1798320575";
import { esc } from "./safeText.js?v=1798320575";

// ── تحديث شريط XP ─────────────────────────────────────────────────
export async function refreshXPBar() {
  const uid = getCurrentUser()?.uid;
  if (!uid) return;

  const xp      = await getXP(uid);
  const { current, next, progress } = getLevelFromXP(xp);

  const bar     = document.getElementById('xp-bar-fill');
  const label   = document.getElementById('xp-level-label');
  const xpText  = document.getElementById('xp-text');

  if (label)  label.textContent  = `${current.icon} ${current.title}`;
  if (xpText) xpText.textContent = next
    ? `${xp - current.xp} / ${next.xp - current.xp} XP`
    : `${xp} XP ✓`;
  if (bar) {
    bar.style.width = `${progress}%`;
    bar.style.background = current.level >= 8
      ? 'linear-gradient(90deg, #fbbf24, #f59e0b)'
      : 'linear-gradient(90deg, #7c6af7, #a78bfa)';
  }
}

// ── popup اكتساب XP + ترقية ────────────────────────────────────────
export function showXPGain(result) {
  if (!result || result.gained <= 0) return;

  document.getElementById('xp-gain-popup')?.remove();

  const popup = document.createElement('div');
  popup.id    = 'xp-gain-popup';

  if (result.leveledUp) {
    popup.innerHTML = `
      <div class="xp-popup-inner xp-levelup">
        <div class="xp-popup-title">🎉 ترقية مستوى!</div>
        <div class="xp-popup-level">
          ${esc(result.before.current.icon)} ${esc(result.before.current.title)}
          <span class="xp-arrow">→</span>
          ${esc(result.newLevel.icon)} ${esc(result.newLevel.title)}
        </div>
        <div class="xp-popup-gained">+${esc(result.gained)} XP</div>
      </div>`;
  } else {
    popup.innerHTML = `
      <div class="xp-popup-inner">
        <div class="xp-popup-gained">+${esc(result.gained)} XP</div>
        <div class="xp-popup-level">${esc(result.after.current.icon)} ${esc(result.after.current.title)}</div>
      </div>`;
  }

  document.body.appendChild(popup);
  setTimeout(() => {
    popup.classList.add('xp-popup-hide');
    setTimeout(() => {
      popup.remove();
      refreshXPBar();
    }, 400);
  }, result.leveledUp ? 3500 : 2500);
}

// ── init ──────────────────────────────────────────────────────────
export function initXPUI() {
  refreshXPBar();

  const infoBtn  = document.getElementById('xp-info-btn');
  const modal    = document.getElementById('xp-guide-modal');
  const closeBtn = document.getElementById('close-xp-guide-btn');
  const content  = document.getElementById('xp-guide-content');

  infoBtn?.addEventListener('click', () => {
    modal.classList.remove('hidden');
    if (content) renderXPGuide(content);
  });
  closeBtn?.addEventListener('click', () => modal.classList.add('hidden'));
  modal?.addEventListener('click', e => { if (e.target === modal) modal.classList.add('hidden'); });
}

// ── جدول XP ──────────────────────────────────────────────────────
// الأرقام من XP_RULES (xp.js) — ما يعد به الجدول هو ما تعطيه اللعبة (كان يعد في الجماعي بما لا تعطيه — v41.0)
function renderXPGuide(container) {
  const W = XP_RULES.win, D = XP_RULES.draw, M = XP_RULES.multi;
  const row = (name, n) => `<div class="xpg-row"><span>${esc(name)}</span><span class="xpg-val${n > 0 ? '' : ' xpg-zero'}">${n > 0 ? '+' : ''}${esc(n)} XP</span></div>`;
  const section = (title, rows) => `
    <div class="xpg-section">
      <div class="xpg-title">${title}</div>
      <div class="xpg-grid">${rows}</div>
    </div>`;
  container.innerHTML = `
    ${section('🏆 فوز',
      row('🤖 AI سهل', W.easy) + row('🤖 AI متوسط', W.medium) + row('🤖 AI صعب', W.nightmare) + row('🌐 أونلاين (لاعبان)', W.online))}
    ${section('👥 جماعي أونلاين (3 فأكثر)',
      row('🥇 الأول', M[1]) + row('🥈 الثاني', M[2]) + row('🥉 الثالث', M[3]) + row('الأخير', 0)
      + row('🤝 تعادل على المركز الأول', XP_RULES.multiDraw))}
    ${section('🤝 تعادل',
      row('🤖 AI سهل', D.easy) + row('🤖 AI متوسط', D.medium) + row('🤖 AI صعب', D.nightmare) + row('🌐 أونلاين (لاعبان)', D.online))}
    ${section('🗺️ زيادة حجم اللوحة (للفائز، وللتعادل نصفها)',
      Object.entries(XP_RULES.grid).map(([n, x]) => row(`${n}×${n}`, x)).join(''))}
    ${section('📅 تحدي اليوم (زيادة على خبرة الكمبيوتر)',
      row('فوز التحدي', XP_RULES.daily.win) + row('تعادل التحدي', XP_RULES.daily.draw) + row('خسارة التحدي', XP_RULES.daily.loss) + row('خرجت منه', 0))}
    ${section('⏹️ انتهت قبل أن تكتمل اللوحة',
      '<div class="xpg-note">انسحب خصمك أو انقطع أو نفد وقته: تأخذ من الخبرة بقدر ما لُعب من اللوحة (رُسم 40% من الخطوط = 40% من الخبرة).</div>')}
    ${section('💔 بلا خبرة',
      row('خسارة', 0) + row('🏠 مباراة محلية على جهاز واحد', 0))}
    <button id="xpg-rules-btn" class="xpg-rules-btn">📜 كل قواعد المباراة</button>

    <div class="xpg-levels">
      <div class="xpg-title">🎖️ المستويات</div>
      ${LEVELS.map(l => `
        <div class="xpg-level-row">
          <span class="xpg-level-icon">${esc(l.icon)}</span>
          <span class="xpg-level-name">${esc(l.title)}</span>
          <span class="xpg-level-xp">${esc(l.xp.toLocaleString())} XP</span>
        </div>`).join('')}
    </div>`;
  container.querySelector('#xpg-rules-btn')?.addEventListener('click', () => {
    document.getElementById('xp-guide-modal')?.classList.add('hidden');
    import('./guideUI.js?v=1798320575').then(m => m.openGuide('rules')).catch(() => {});
  });
}
