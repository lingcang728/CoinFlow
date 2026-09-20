// CoinFlow dark themed date picker. Stores values as YYYY-MM-DD.
(function() {
  const instances = new WeakMap();
  let openInstance = null;

  function pad(value) {
    return String(value).padStart(2, '0');
  }

  function toDateString(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function parseDate(value) {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return new Date();
    }
    const parsed = new Date(`${value}T00:00:00`);
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  }

  function monthLabel(date) {
    return `${date.getFullYear()}年${pad(date.getMonth() + 1)}月`;
  }

  function displayLabel(value) {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return '选择日期';
    }
    const date = parseDate(value);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function sameDay(a, b) {
    return a && b &&
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate();
  }

  function getButtonFromEvent(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const pathButton = path.find(node => node instanceof HTMLElement && node.tagName === 'BUTTON');
    if (pathButton) return pathButton;

    const target = event.target;
    return target instanceof HTMLElement ? target.closest('button') : null;
  }

  function eventCameFromElement(event, element) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (path.includes(element)) return true;

    const target = event.target;
    return target instanceof Node && element.contains(target);
  }

  function buildInstance(input, options = {}) {
    const trigger = options.trigger || input.nextElementSibling;
    if (!trigger) {
      throw new Error('Date picker trigger is missing');
    }

    const labelEl = trigger.querySelector('[data-date-label]') || trigger;
    const popover = document.createElement('div');
    popover.className = 'date-picker-popover';
    popover.hidden = true;
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', '选择日期');

    let selectedDate = parseDate(input.value || window.CoinFlowUtils.getTodayDateString());
    let viewDate = new Date(selectedDate);

    if (!input.value) {
      input.value = toDateString(selectedDate);
    }

    function updateLabel() {
      labelEl.textContent = displayLabel(input.value);
    }

    function close() {
      const focusInside = popover.contains(document.activeElement);
      popover.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      if (openInstance === instance) {
        openInstance = null;
      }
      // 焦点不能随弹层 hidden 丢到 body：还原到触发按钮
      if (focusInside) {
        trigger.focus({ preventScroll: true });
      }
    }

    function open() {
      if (openInstance && openInstance !== instance) {
        openInstance.close();
      }
      openInstance = instance;
      selectedDate = parseDate(input.value);
      viewDate = new Date(selectedDate);
      render();
      popover.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
    }

    function toggle() {
      if (popover.hidden) open();
      else close();
    }

    function selectDate(date) {
      selectedDate = date;
      input.value = toDateString(date);
      input.dispatchEvent(new Event('change', { bubbles: true }));
      updateLabel();
      close();
    }

    function changeMonth(delta) {
      viewDate = new Date(viewDate.getFullYear(), viewDate.getMonth() + delta, 1);
      render();
    }

    function render() {
      const year = viewDate.getFullYear();
      const month = viewDate.getMonth();
      const firstDay = new Date(year, month, 1);
      const daysInMonth = new Date(year, month + 1, 0).getDate();
      const previousMonthDays = new Date(year, month, 0).getDate();
      const startOffset = firstDay.getDay() === 0 ? 6 : firstDay.getDay() - 1;
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      let cells = '';
      for (let i = 0; i < 42; i++) {
        const dayNumber = i - startOffset + 1;
        let cellDate;
        let muted = false;

        if (dayNumber < 1) {
          cellDate = new Date(year, month - 1, previousMonthDays + dayNumber);
          muted = true;
        } else if (dayNumber > daysInMonth) {
          cellDate = new Date(year, month + 1, dayNumber - daysInMonth);
          muted = true;
        } else {
          cellDate = new Date(year, month, dayNumber);
        }

        const classes = [
          'date-picker-day',
          muted ? 'is-muted' : '',
          sameDay(cellDate, selectedDate) ? 'is-selected' : '',
          sameDay(cellDate, today) ? 'is-today' : ''
        ].filter(Boolean).join(' ');

        const dateStr = toDateString(cellDate);
        const ariaLabel = `${cellDate.getFullYear()}年${cellDate.getMonth() + 1}月${cellDate.getDate()}日`;
        const isRovingStop = !muted && cellDate.getDate() === viewDate.getDate();
        const selectedAttr = sameDay(cellDate, selectedDate) ? 'true' : 'false';
        const todayAttr = sameDay(cellDate, today) ? ' aria-current="date"' : '';
        cells += `<button type="button" role="option" class="${classes}" data-date="${dateStr}" aria-selected="${selectedAttr}"${todayAttr} aria-label="${ariaLabel}" tabindex="${isRovingStop ? '0' : '-1'}">${cellDate.getDate()}</button>`;
      }

      popover.innerHTML = `
        <div class="date-picker-header">
          <button type="button" class="icon-button date-picker-prev" aria-label="上个月">‹</button>
          <span class="date-picker-month">${monthLabel(viewDate)}</span>
          <button type="button" class="icon-button date-picker-next" aria-label="下个月">›</button>
        </div>
        <div class="date-picker-weekdays" aria-hidden="true">
          <span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span>
        </div>
        <div class="date-picker-grid" role="listbox" aria-label="日期">${cells}</div>
        <div class="date-picker-footer">
          <button type="button" class="text-button date-picker-clear">清除</button>
          <button type="button" class="text-button date-picker-today">今天</button>
        </div>
      `;
    }

    // 方向键在日历格间移动（roving tabindex），跨越当前视图月份时自动翻页
    popover.addEventListener('keydown', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.classList.contains('date-picker-day')) return;
      const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
      if (!(event.key in moves)) return;
      event.preventDefault();
      const base = parseDate(target.dataset.date);
      const next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + moves[event.key]);
      const nextStr = toDateString(next);
      let nextBtn = popover.querySelector(`.date-picker-day[data-date="${nextStr}"]`);
      if (!nextBtn) {
        viewDate = new Date(next.getFullYear(), next.getMonth(), 1);
        render();
        nextBtn = popover.querySelector(`.date-picker-day[data-date="${nextStr}"]`);
      }
      if (nextBtn) {
        popover.querySelectorAll('.date-picker-day[tabindex="0"]').forEach(btn => {
          btn.setAttribute('tabindex', '-1');
        });
        nextBtn.setAttribute('tabindex', '0');
        nextBtn.focus();
      }
    });

    popover.addEventListener('click', (event) => {
      const target = getButtonFromEvent(event);
      if (!target || !popover.contains(target)) return;
      event.stopPropagation();

      if (target.classList.contains('date-picker-prev')) {
        changeMonth(-1);
      } else if (target.classList.contains('date-picker-next')) {
        changeMonth(1);
      } else if (target.classList.contains('date-picker-day')) {
        selectDate(parseDate(target.dataset.date));
      } else if (target.classList.contains('date-picker-today')) {
        selectDate(new Date());
      } else if (target.classList.contains('date-picker-clear')) {
        input.value = '';
        input.dispatchEvent(new Event('change', { bubbles: true }));
        updateLabel();
        close();
      }
    });

    trigger.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggle();
    });

    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.parentElement.appendChild(popover);
    updateLabel();

    const instance = { input, trigger, popover, open, close, render, updateLabel };
    return instance;
  }

  document.addEventListener('click', (event) => {
    if (!openInstance) return;
    if (eventCameFromElement(event, openInstance.popover) || eventCameFromElement(event, openInstance.trigger)) return;
    openInstance.close();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && openInstance) {
      // 阻止穿透：弹层开着时 Esc 只关弹层，不能顺带关掉 quick-add 面板/月份选择器
      event.stopImmediatePropagation();
      openInstance.close();
    }
  });

  function attach(inputOrSelector, options = {}) {
    const input = typeof inputOrSelector === 'string'
      ? document.querySelector(inputOrSelector)
      : inputOrSelector;

    if (!input) return null;
    if (instances.has(input)) {
      const existing = instances.get(input);
      existing.updateLabel();
      return existing;
    }

    const instance = buildInstance(input, options);
    instances.set(input, instance);
    return instance;
  }

  window.CoinFlowDatePicker = {
    attach,
    toDateString,
    parseDate
  };
})();
