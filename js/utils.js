// CoinFlow 常用工具函数与全局配置

// 格式化金额：如 1234.5 -> ¥1,234.50；负数显示为 -¥1,234.50（负号在 ¥ 前）
function formatAmount(amount) {
  const value = parseFloat(amount);
  const formatted = Math.abs(value).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return (value < 0 ? '-¥' : '¥') + formatted;
}

// 格式化日期：
// 如果是今天，返回 "今天"
// 如果是昨天，返回 "昨天"
// 其他返回 "M月D日" 或 "YYYY-MM-DD"
function formatFriendlyDate(dateStr) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const dateObj = new Date(dateStr + 'T00:00:00');
  if (Number.isNaN(dateObj.getTime())) return '';
  const compareDate = new Date(dateObj);
  compareDate.setHours(0, 0, 0, 0);
  
  const diffTime = today.getTime() - compareDate.getTime();
  const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return '今天';
  if (diffDays === 1) return '昨天';
  if (diffDays === 2) return '前天';

  // 跨年时带上年份，避免「3月5日」看不出是哪一年。
  if (dateObj.getFullYear() !== today.getFullYear()) {
    return `${dateObj.getFullYear()}年${dateObj.getMonth() + 1}月${dateObj.getDate()}日`;
  }
  return `${dateObj.getMonth() + 1}月${dateObj.getDate()}日`;
}

// 获取当前的 YYYY-MM-DD
function getTodayDateString() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function escapeHtml(value) {
  const escapeMap = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  };

  return String(value ?? '').replace(/[&<>"']/g, char => escapeMap[char]);
}

function normalizeAmountText(rawValue, cursorIndex = String(rawValue ?? '').length) {
  const source = String(rawValue ?? '').replace(/[，。]/g, '.');
  const safeCursor = Number.isFinite(cursorIndex) ? Math.max(0, cursorIndex) : source.length;
  let value = '';
  let nextCursor = 0;
  let hasDot = false;
  let integerDigits = 0;
  let decimalDigits = 0;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const beforeCursor = index < safeCursor;
    let accepted = false;

    if (/\d/.test(char)) {
      if (hasDot) {
        if (decimalDigits < 2) {
          decimalDigits += 1;
          accepted = true;
        }
      } else if (integerDigits < 8) {
        integerDigits += 1;
        accepted = true;
      }
    } else if (char === '.' && !hasDot) {
      hasDot = true;
      accepted = true;
    }

    if (accepted) {
      value += char;
      if (beforeCursor) {
        nextCursor += 1;
      }
    }
  }

  return { value, cursor: nextCursor };
}

function normalizeAmountForStorage(rawValue) {
  const normalized = normalizeAmountText(rawValue).value;
  const amount = parseFloat(normalized);
  if (!Number.isFinite(amount) || amount <= 0) return '';
  return amount.toFixed(2);
}

function normalizeDateString(rawValue) {
  const match = String(rawValue || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() + 1 !== month || date.getDate() !== day) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// 统一的金额输入绑定：保留光标位置、限制两位小数与最大位数
function bindAmountInput(input) {
  if (!input) return;
  input.addEventListener('input', () => {
    const cursorIndex = input.selectionStart === null ? input.value.length : input.selectionStart;
    const normalized = normalizeAmountText(input.value, cursorIndex);
    if (input.value === normalized.value) return;
    input.value = normalized.value;
    if (typeof input.setSelectionRange === 'function') {
      input.setSelectionRange(normalized.cursor, normalized.cursor);
    }
  });
  input.addEventListener('blur', () => {
    const normalized = normalizeAmountForStorage(input.value);
    if (!normalized) return;
    input.value = normalized;
  });
}

// 静默开发态卡顿与异常上报（仅本地 HTTP 开发服务器激活，Electron 打包版零开销）
function reportDevDebug(type, message, extra = {}) {
  if (window.coinflowLedger) return;
  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;
  try {
    const payload = JSON.stringify({ type, message, ...extra });
    if (navigator.sendBeacon) {
      navigator.sendBeacon('/api/debug/client-event', new Blob([payload], { type: 'application/json' }));
    } else {
      fetch('/api/debug/client-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true
      }).catch(() => {});
    }
  } catch {}
}

if (!window.coinflowLedger && (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {
  window.addEventListener('error', (event) => {
    reportDevDebug('error', event.message || 'Uncaught error', {
      meta: { filename: event.filename, lineno: event.lineno, colno: event.colno }
    });
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    reportDevDebug('unhandledrejection', reason && reason.message ? reason.message : String(reason || 'Rejected'));
  });
  if (typeof PerformanceObserver === 'function') {
    try {
      const observer = new PerformanceObserver((list) => {
        list.getEntries().forEach((entry) => {
          if (entry.duration >= 80) {
            reportDevDebug('longtask', `主线程阻塞 ${Math.round(entry.duration)}ms`, {
              durationMs: Math.round(entry.duration),
              meta: { name: entry.name }
            });
          }
        });
      });
      observer.observe({ entryTypes: ['longtask'] });
    } catch {}
  }
}

// 全局简易事件总线
class EventBus {
  constructor() {
    this.events = {};
  }
  on(event, callback) {
    if (!this.events[event]) this.events[event] = [];
    this.events[event].push(callback);
  }
  emit(event, data) {
    if (!this.events[event]) return;
    // 单个监听器抛错不能中断其余监听器：否则保存已落库但后续
    // emit('dataChanged') 被跳过，页面不刷新，用户看到"保存失败"的伪失败。
    this.events[event].slice().forEach(cb => {
      try {
        cb(data);
      } catch (error) {
        console.error(`CoinFlow event listener failed: ${event}`, error);
      }
    });
  }
}

const coinFlowEvents = new EventBus();

// 自定义轻量 Toast 提示
let toastHideTimer = null;
function showToast(message, type = 'info') {
  let toast = document.getElementById('coinflow-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'coinflow-toast';
    // live region：读屏才能感知操作反馈；error 用 alert 打断式播报。
    // 创建时就带上 role/aria-live 再入 DOM，读屏在插入时点即登记为播报区。
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.setAttribute('aria-atomic', 'true');
    toast.style.cssText = `
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%) translateY(20px);
      background: rgba(20, 20, 30, 0.9);
      border: 1px solid rgba(255, 255, 255, 0.15);
      color: #fff;
      padding: 10px 20px;
      border-radius: 20px;
      font-size: 13px;
      font-weight: 500;
      z-index: 10001;
      opacity: 0;
      pointer-events: none;
      box-shadow: 0 5px 20px rgba(0,0,0,0.5);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      transition: opacity 0.3s ease, transform 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
    `;
    document.body.appendChild(toast);
  }
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  toast.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');

  // 根据类型显示颜色
  if (type === 'success') {
    toast.style.borderColor = 'rgba(76, 175, 80, 0.4)';
    toast.style.color = '#81C784';
  } else if (type === 'warning') {
    toast.style.borderColor = 'rgba(255, 183, 77, 0.4)';
    toast.style.color = '#FFB74D';
  } else if (type === 'error') {
    toast.style.borderColor = 'rgba(244, 67, 54, 0.4)';
    toast.style.color = '#E57373';
  } else {
    toast.style.borderColor = 'rgba(255, 255, 255, 0.15)';
    toast.style.color = '#fff';
  }

  // 先清空再赋值，保证相同文案连续弹出时读屏也会重复播报
  toast.textContent = '';
  toast.textContent = message;
  toast.style.opacity = '1';
  toast.style.transform = 'translateX(-50%) translateY(0)';

  // 连续弹出时取消上一条的隐藏定时器，避免新提示被提前藏掉
  if (toastHideTimer) {
    clearTimeout(toastHideTimer);
  }
  toastHideTimer = setTimeout(() => {
    toastHideTimer = null;
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(-50%) translateY(20px)';
  }, 2500);
}

// ===== 模态框通用无障碍管理 =====
// 与下方 showConfirm（alertdialog）配套的普通弹窗管理：role=dialog + aria-modal +
// aria-labelledby、打开时焦点移入弹窗、Tab 焦点圈在弹窗内、Escape 与遮罩点击关闭、
// 关闭后焦点还原到触发元素。静态弹窗（预算/分类/关于）与动态编辑弹窗统一走这里。
const modalStack = [];
const modalFocusMap = new WeakMap();

function modalDialogEl(overlay) {
  return overlay.querySelector('.bottom-sheet, .desktop-modal') || overlay;
}

function isFocusableElement(el) {
  if (el.disabled) return false;
  if (el.closest('[hidden]')) return false;
  return el.getClientRects().length > 0;
}

function modalFocusableList(overlay) {
  const dialog = modalDialogEl(overlay);
  return Array.from(dialog.querySelectorAll(
    'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]'
  )).filter(el => el.getAttribute('tabindex') !== '-1' && isFocusableElement(el));
}

function ensureModalSemantics(overlay) {
  if (overlay.dataset.modalBound === '1') return;
  overlay.dataset.modalBound = '1';
  const dialog = modalDialogEl(overlay);
  if (!dialog.hasAttribute('role')) {
    dialog.setAttribute('role', 'dialog');
  }
  dialog.setAttribute('aria-modal', 'true');
  if (!dialog.hasAttribute('aria-label') && !dialog.hasAttribute('aria-labelledby')) {
    const heading = dialog.querySelector('h1, h2, h3');
    if (heading) {
      if (!heading.id) {
        heading.id = `${overlay.id || 'coinflow-modal'}-title`;
      }
      dialog.setAttribute('aria-labelledby', heading.id);
    } else {
      dialog.setAttribute('aria-label', '弹窗');
    }
  }
  // 统一支持点遮罩空白处关闭
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) {
      closeModal(overlay);
    }
  });
}

function openModal(overlay, options = {}) {
  if (!overlay) return;
  ensureModalSemantics(overlay);
  if (!modalStack.includes(overlay)) {
    modalFocusMap.set(overlay, document.activeElement);
    modalStack.push(overlay);
  }
  overlay.classList.add('active');
  const dialog = modalDialogEl(overlay);
  if (!dialog.hasAttribute('tabindex')) {
    dialog.setAttribute('tabindex', '-1');
  }
  const preferred = options.initialFocus ? overlay.querySelector(options.initialFocus) : null;
  const target = preferred || modalFocusableList(overlay)[0] || dialog;
  requestAnimationFrame(() => {
    if (modalStack.includes(overlay) && typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
    }
  });
}

function closeModal(overlay) {
  if (!overlay) return;
  overlay.classList.remove('active');
  const index = modalStack.indexOf(overlay);
  if (index !== -1) modalStack.splice(index, 1);
  const previous = modalFocusMap.get(overlay);
  modalFocusMap.delete(overlay);
  const active = document.activeElement;
  // 仅当焦点还留在弹窗里或已丢到 body 时才还原，避免抢走用户已点到别处的焦点
  if (previous && previous.isConnected && typeof previous.focus === 'function' &&
      (active === document.body || active === document.documentElement || overlay.contains(active))) {
    previous.focus({ preventScroll: true });
  }
}

document.addEventListener('keydown', (event) => {
  const top = modalStack[modalStack.length - 1];
  if (!top || !top.classList.contains('active')) return;
  if (event.key === 'Escape') {
    // 弹窗内的日期/类别滚轮弹层还开着时，先交给滚轮弹层自己的 Esc 处理
    if (document.querySelector('.wheel-popover:not([hidden]), .date-picker-popover:not([hidden])')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    closeModal(top);
    return;
  }
  if (event.key === 'Tab') {
    const focusables = modalFocusableList(top);
    const dialog = modalDialogEl(top);
    if (focusables.length === 0) {
      event.preventDefault();
      dialog.focus({ preventScroll: true });
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !top.contains(active)) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      }
    } else if (active === last || !top.contains(active)) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  }
});

// 应用内确认弹窗，替代原生 confirm()。
// Electron/Windows 下原生 confirm/alert 会阻塞渲染进程且关闭后窗口键盘焦点丢失
// （输入框无法再输入，表现为「卡死」），因此一律使用应用内弹窗。
function showConfirm(message, options = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay active';
    overlay.style.zIndex = '10000';
    overlay.innerHTML = `
      <div class="bottom-sheet desktop-modal" style="max-width: 360px; text-align: center;" role="alertdialog" aria-modal="true" aria-label="确认操作" aria-describedby="confirm-dialog-message">
        <p id="confirm-dialog-message" style="margin: 6px 0 18px; font-size: 14px; color: #fff; line-height: 1.6;"></p>
        <div style="display: flex; gap: 10px;">
          <button type="button" class="btn-secondary" data-confirm-cancel style="flex: 1; padding: 10px;"></button>
          <button type="button" class="btn-primary" data-confirm-ok style="flex: 1; padding: 10px;"></button>
        </div>
      </div>
    `;
    overlay.querySelector('p').textContent = String(message || '确认执行该操作吗？');
    const cancelBtn = overlay.querySelector('[data-confirm-cancel]');
    const okBtn = overlay.querySelector('[data-confirm-ok]');
    cancelBtn.textContent = options.cancelText || '取消';
    okBtn.textContent = options.okText || '确认';
    if (options.danger) {
      // btn-primary 的渐变背景带 !important，内联覆盖必须同样声明 important 才生效。
      okBtn.style.setProperty('background', 'linear-gradient(135deg, #EF5350, #D32F2F)', 'important');
      okBtn.style.setProperty('box-shadow', '0 6px 18px rgba(244, 67, 54, 0.3)', 'important');
    }

    const previousFocus = document.activeElement;
    function finish(result) {
      document.removeEventListener('keydown', onKeydown, true);
      overlay.remove();
      if (previousFocus && typeof previousFocus.focus === 'function' && previousFocus.isConnected) {
        previousFocus.focus();
      }
      resolve(result);
    }
    function onKeydown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      } else if (event.key === 'Enter' && !options.danger) {
        // 危险操作（删除等）不允许回车直接确认，避免误删；
        // 此时焦点在取消按钮上，回车等价于取消。
        event.preventDefault();
        event.stopPropagation();
        finish(true);
      } else if (event.key === 'Tab') {
        // 焦点圈在确认/取消两个按钮内，避免 Tab 逃逸到背景页面
        event.preventDefault();
        event.stopPropagation();
        const focusables = [cancelBtn, okBtn];
        const idx = focusables.indexOf(document.activeElement);
        const step = event.shiftKey ? -1 : 1;
        focusables[(idx + step + focusables.length) % focusables.length].focus();
      }
    }

    cancelBtn.addEventListener('click', () => finish(false));
    okBtn.addEventListener('click', () => finish(true));
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) finish(false);
    });
    document.addEventListener('keydown', onKeydown, true);

    document.body.appendChild(overlay);
    (options.danger ? cancelBtn : okBtn).focus();
  });
}

// 暴露为全局对象
window.CoinFlowUtils = {
  formatAmount,
  formatFriendlyDate,
  getTodayDateString,
  escapeHtml,
  normalizeAmountText,
  normalizeAmountForStorage,
  normalizeDateString,
  bindAmountInput,
  reportDevDebug,
  events: coinFlowEvents,
  showToast,
  showConfirm,
  openModal,
  closeModal
};
