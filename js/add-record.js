// CoinFlow 桌面端快速记账表单（记住上次消费日期 + 智能备注记忆与自定义增删）
(function() {
  const LAST_DATE_STORAGE_KEY = 'coinflow:last-record-date';

  let root = null;
  let amountInput = null;
  let clearAmountBtn = null;
  let catGrid = null;
  let noteInput = null;
  let suggestionBox = null;
  let dateInput = null;
  let dateTrigger = null;
  let btnDateToday = null;
  let dateMemoryHint = null;
  let shortcutContainer = null;
  let customNoteBar = null;
  let customNoteInput = null;
  let btnCustomNoteConfirm = null;
  let btnCustomNoteCancel = null;
  let btnSave = null;
  let successToast = null;
  let budgetStatusText = null;
  let selectedCategory = 'food';
  let isSaving = false;
  let mounted = false;
  let optionsRef = {};
  let activeSuggestionIdx = -1;
  let currentPopoverItems = [];
  let datePickerInstance = null;

  function readRememberedDate() {
    try {
      const saved = window.localStorage.getItem(LAST_DATE_STORAGE_KEY);
      const valid = window.CoinFlowUtils.normalizeDateString(saved);
      if (valid) return valid;
    } catch {}
    return window.CoinFlowUtils.getTodayDateString();
  }

  function persistRememberedDate(dateStr) {
    const valid = window.CoinFlowUtils.normalizeDateString(dateStr);
    if (!valid) return;
    try {
      window.localStorage.setItem(LAST_DATE_STORAGE_KEY, valid);
    } catch {}
  }

  function queryParts(container) {
    root = container || document.getElementById('desktop-record-form');
    if (!root) return false;

    amountInput = root.querySelector('#add-amount-input');
    clearAmountBtn = root.querySelector('#btn-clear-amount');
    catGrid = root.querySelector('.add-category-grid');
    noteInput = root.querySelector('#add-note-input');
    suggestionBox = root.querySelector('#add-note-suggestions');
    dateInput = root.querySelector('#add-date-input');
    dateTrigger = root.querySelector('#add-date-trigger');
    btnDateToday = root.querySelector('#btn-date-today');
    dateMemoryHint = root.querySelector('#add-date-memory-hint');
    shortcutContainer = root.querySelector('#shortcut-notes-container');
    customNoteBar = root.querySelector('#custom-note-inline-bar');
    customNoteInput = root.querySelector('#custom-note-inline-input');
    btnCustomNoteConfirm = root.querySelector('#btn-custom-note-confirm');
    btnCustomNoteCancel = root.querySelector('#btn-custom-note-cancel');
    btnSave = root.querySelector('#btn-save-record');
    budgetStatusText = root.querySelector('#selected-category-budget-status');
    successToast = document.getElementById('save-success-toast');

    return Boolean(amountInput && catGrid && noteInput && dateInput && dateTrigger && shortcutContainer && btnSave);
  }

  function syncDateControls() {
    const today = window.CoinFlowUtils.getTodayDateString();
    const current = dateInput ? dateInput.value : '';
    const isPastOrOther = Boolean(current && current !== today);

    if (btnDateToday) {
      btnDateToday.hidden = !isPastOrOther;
    }
    if (dateMemoryHint) {
      dateMemoryHint.hidden = isPastOrOther;
      dateMemoryHint.textContent = '自动记住日期';
    }
    if (datePickerInstance && typeof datePickerInstance.updateLabel === 'function') {
      datePickerInstance.updateLabel();
    }
  }

  function closeInlineCustomNote() {
    if (!customNoteBar) return;
    customNoteBar.hidden = true;
    if (customNoteInput) customNoteInput.value = '';
  }

  function openInlineCustomNote() {
    if (!customNoteBar) return;
    customNoteBar.hidden = false;
    if (customNoteInput) {
      customNoteInput.value = noteInput && noteInput.value.trim() ? noteInput.value.trim() : '';
      window.requestAnimationFrame(() => {
        customNoteInput.focus();
        customNoteInput.select();
      });
    }
  }

  async function submitInlineCustomNote() {
    if (!customNoteInput) return;
    const raw = customNoteInput.value.trim();
    if (!raw) {
      window.CoinFlowUtils.showToast('请输入要添加的常用备注词', 'warning');
      customNoteInput.focus();
      return;
    }
    try {
      await window.CoinFlowDB.addCustomNote(selectedCategory, raw);
      closeInlineCustomNote();
      window.CoinFlowUtils.showToast(`已添加到常用备注：「${raw}」`, 'success');
      window.CoinFlowUtils.events.emit('notePrefsChanged', { category: selectedCategory });
      await loadShortcutNotes(selectedCategory);
    } catch (error) {
      console.error('添加常用备注失败:', error);
      window.CoinFlowUtils.showToast(error && error.message ? error.message : '添加常用备注失败', 'error');
    }
  }

  function mount(container, options = {}) {
    optionsRef = options;
    if (!queryParts(container)) return;

    renderCategoryGrid();

    if (!dateInput.value) {
      dateInput.value = readRememberedDate();
    }

    if (window.CoinFlowDatePicker) {
      datePickerInstance = window.CoinFlowDatePicker.attach(dateInput, { trigger: dateTrigger });
    }
    syncDateControls();

    if (!mounted) {
      root.addEventListener('submit', (event) => {
        event.preventDefault();
        saveRecord();
      });

      window.CoinFlowUtils.bindAmountInput(amountInput);
      amountInput.addEventListener('keydown', handleAmountKeydown);
      noteInput.addEventListener('keydown', handleNoteKeydown);
      noteInput.addEventListener('input', () => updateAutocompletePopover(true));
      noteInput.addEventListener('focus', () => updateAutocompletePopover(false));
      noteInput.addEventListener('blur', () => {
        window.setTimeout(closeAutocompletePopover, 160);
      });

      dateInput.addEventListener('change', () => {
        persistRememberedDate(dateInput.value);
        syncDateControls();
        updateCategoryBudgetStatus(selectedCategory);
      });

      if (btnDateToday) {
        btnDateToday.addEventListener('click', () => {
          const today = window.CoinFlowUtils.getTodayDateString();
          dateInput.value = today;
          persistRememberedDate(today);
          syncDateControls();
          updateCategoryBudgetStatus(selectedCategory);
          window.CoinFlowUtils.showToast('已切换回今天', 'info');
        });
      }

      if (btnCustomNoteConfirm) {
        btnCustomNoteConfirm.addEventListener('click', submitInlineCustomNote);
      }
      if (btnCustomNoteCancel) {
        btnCustomNoteCancel.addEventListener('click', closeInlineCustomNote);
      }
      if (customNoteInput) {
        customNoteInput.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            submitInlineCustomNote();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeInlineCustomNote();
          }
        });
      }

      window.CoinFlowUtils.events.on('categoriesChanged', () => {
        renderCategoryGrid();
        selectCategory(selectedCategory);
      });
      window.CoinFlowUtils.events.on('dataChanged', () => {
        loadShortcutNotes(selectedCategory);
      });
      window.CoinFlowUtils.events.on('notePrefsChanged', () => {
        loadShortcutNotes(selectedCategory);
      });

      if (clearAmountBtn) {
        clearAmountBtn.addEventListener('click', () => {
          amountInput.value = '';
          focusAmount();
        });
      }

      mounted = true;
    }

    selectCategory(selectedCategory);
    focusAmount();
  }

  function renderCategoryGrid() {
    catGrid.innerHTML = '';
    const entries = window.CoinFlowCategories.getCategoryEntries();
    if (!entries.some(([key]) => key === selectedCategory)) {
      selectedCategory = entries[0] ? entries[0][0] : 'food';
    }

    const fragment = document.createDocumentFragment();
    entries.forEach(([key, cat]) => {
      const btn = document.createElement('button');
      btn.className = 'cat-select-btn';
      btn.type = 'button';
      btn.dataset.category = key;
      btn.setAttribute('aria-pressed', key === selectedCategory ? 'true' : 'false');
      btn.innerHTML = `
        ${window.CoinFlowCategories.iconHtml(cat)}
        <span>${window.CoinFlowUtils.escapeHtml(cat.name)}</span>
      `;
      btn.addEventListener('click', () => selectCategory(key));
      fragment.appendChild(btn);
    });
    catGrid.appendChild(fragment);
  }

  async function selectCategory(key) {
    selectedCategory = key;
    catGrid.querySelectorAll('.cat-select-btn').forEach((btn) => {
      const isActive = btn.dataset.category === key;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
    closeAutocompletePopover();
    closeInlineCustomNote();
    await Promise.all([
      updateCategoryBudgetStatus(key),
      loadShortcutNotes(key)
    ]);
  }

  async function updateCategoryBudgetStatus(key) {
    if (!budgetStatusText) return;

    const dateValue = dateInput.value || window.CoinFlowUtils.getTodayDateString();
    const d = new Date(`${dateValue}T00:00:00`);
    const year = Number.isNaN(d.getTime()) ? window.CoinFlowState.currentYear : d.getFullYear();
    const month = Number.isNaN(d.getTime()) ? window.CoinFlowState.currentMonth : d.getMonth() + 1;

    try {
      const stats = await window.CoinFlowDB.getMonthlyStats(year, month);
      const budget = stats.categoryBudgets[key] || 0;
      const spent = stats.categorySpent[key] || 0;
      const remain = budget - spent;

      if (budget === 0) {
        budgetStatusText.textContent = '未设预算';
        budgetStatusText.style.color = 'var(--text-muted)';
      } else if (remain <= 0) {
        budgetStatusText.textContent = `超支 ¥${Math.abs(remain).toFixed(0)}`;
        budgetStatusText.style.color = 'var(--color-danger)';
      } else {
        budgetStatusText.textContent = `剩余 ¥${remain.toFixed(0)}`;
        budgetStatusText.style.color = 'var(--color-success)';
      }
    } catch {
      budgetStatusText.textContent = '';
    }
  }

  async function getSuggestionsForCategory(categoryKey, query = '', limit = 10) {
    if (!window.CoinFlowNoteMemory) return [];
    let allTxs = [];
    let notePrefs = {};
    try {
      [allTxs, notePrefs] = await Promise.all([
        window.CoinFlowDB.getAllTransactions(),
        window.CoinFlowDB.getNotePrefs ? window.CoinFlowDB.getNotePrefs() : Promise.resolve({})
      ]);
    } catch {}
    const cat = window.CoinFlowCategories.getCategory(categoryKey);
    return window.CoinFlowNoteMemory.getCategorySuggestions(allTxs, categoryKey, {
      query,
      limit,
      excludeNames: cat && cat.name ? [cat.name] : [],
      notePrefs
    });
  }

  async function loadShortcutNotes(categoryKey = selectedCategory) {
    if (!shortcutContainer) return;
    const suggestions = await getSuggestionsForCategory(categoryKey, '', 9);
    if (categoryKey !== selectedCategory) return;

    shortcutContainer.innerHTML = '';
    const fragment = document.createDocumentFragment();

    suggestions.forEach((item) => {
      const chip = document.createElement('div');
      chip.className = `shortcut-chip is-${item.source}`;
      chip.dataset.source = item.source;
      chip.dataset.note = item.text;

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'shortcut-chip-btn';
      const badge = item.source === 'custom'
        ? '<span class="shortcut-badge-pin" title="自定义常用">★</span>'
        : (item.source === 'memory' && item.count >= 1
          ? `<span class="shortcut-count">${item.count}</span>`
          : '');
      selectBtn.innerHTML = `<span>${window.CoinFlowUtils.escapeHtml(item.text)}</span>${badge}`;
      selectBtn.addEventListener('click', () => {
        noteInput.value = item.text;
        closeAutocompletePopover();
        if (!amountInput.value.trim()) {
          focusAmount();
        }
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'shortcut-chip-remove';
      removeBtn.setAttribute('aria-label', `删除常用备注 ${item.text}`);
      removeBtn.title = '从常用备注移除';
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', async (event) => {
        event.stopPropagation();
        try {
          await window.CoinFlowDB.removeSuggestedNote(selectedCategory, item.text);
          window.CoinFlowUtils.showToast(`已移除常用备注「${item.text}」`, 'info');
          window.CoinFlowUtils.events.emit('notePrefsChanged', { category: selectedCategory });
          await loadShortcutNotes(selectedCategory);
        } catch (err) {
          console.error('移除常用备注失败:', err);
          window.CoinFlowUtils.showToast('移除失败，请重试', 'error');
        }
      });

      chip.appendChild(selectBtn);
      chip.appendChild(removeBtn);
      fragment.appendChild(chip);
    });

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.id = 'btn-inline-add-note';
    addBtn.className = 'shortcut-add-btn';
    addBtn.innerHTML = '<span>+ 自定义</span>';
    addBtn.addEventListener('click', () => {
      if (customNoteBar && !customNoteBar.hidden) {
        closeInlineCustomNote();
      } else {
        openInlineCustomNote();
      }
    });
    fragment.appendChild(addBtn);

    shortcutContainer.appendChild(fragment);
  }

  function closeAutocompletePopover() {
    if (!suggestionBox) return;
    suggestionBox.hidden = true;
    suggestionBox.innerHTML = '';
    currentPopoverItems = [];
    activeSuggestionIdx = -1;
    if (noteInput) {
      noteInput.setAttribute('aria-expanded', 'false');
    }
  }

  function highlightSuggestion(nextIndex) {
    if (!suggestionBox || currentPopoverItems.length === 0) return;
    activeSuggestionIdx = nextIndex;
    suggestionBox.querySelectorAll('.note-suggestion-item').forEach((el, idx) => {
      const isSelected = idx === activeSuggestionIdx;
      el.classList.toggle('is-active', isSelected);
      el.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    });
  }

  function applySuggestion(item) {
    if (!item || !noteInput) return;
    noteInput.value = item.text;
    closeAutocompletePopover();
    noteInput.focus();
  }

  async function updateAutocompletePopover(isTyping) {
    if (!suggestionBox || !noteInput) return;
    const query = noteInput.value.trim();
    const suggestions = await getSuggestionsForCategory(selectedCategory, query, 6);

    const visible = query
      ? suggestions.filter(item => item.text.toLowerCase() !== query.toLowerCase())
      : suggestions.filter(item => item.source === 'custom' || item.source === 'memory');

    if (visible.length === 0 || (!isTyping && visible.length === 0)) {
      closeAutocompletePopover();
      return;
    }

    currentPopoverItems = visible;
    activeSuggestionIdx = -1;
    suggestionBox.innerHTML = '';

    const fragment = document.createDocumentFragment();
    visible.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'note-suggestion-item';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', 'false');
      const meta = item.source === 'custom'
        ? '自定义置顶'
        : (item.source === 'memory'
          ? (item.recentCount > 0 ? `近期 ${item.count} 次` : `历史 ${item.count} 次`)
          : '推荐');
      btn.innerHTML = `
        <span class="suggestion-text">${window.CoinFlowUtils.escapeHtml(item.text)}</span>
        <span class="suggestion-meta">${meta}</span>
      `;
      btn.addEventListener('mousedown', (event) => {
        event.preventDefault();
        applySuggestion(item);
      });
      btn.addEventListener('mouseenter', () => highlightSuggestion(idx));
      fragment.appendChild(btn);
    });

    suggestionBox.appendChild(fragment);
    suggestionBox.hidden = false;
    noteInput.setAttribute('aria-expanded', 'true');
  }

  function handleAmountKeydown(event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveRecord();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      reset({ keepCategory: true, keepDate: true });
    }
  }

  function handleNoteKeydown(event) {
    const popoverOpen = Boolean(suggestionBox && !suggestionBox.hidden && currentPopoverItems.length > 0);
    if (popoverOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        highlightSuggestion((activeSuggestionIdx + 1) % currentPopoverItems.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        highlightSuggestion((activeSuggestionIdx - 1 + currentPopoverItems.length) % currentPopoverItems.length);
        return;
      }
      if (event.key === 'Enter' && activeSuggestionIdx >= 0) {
        event.preventDefault();
        applySuggestion(currentPopoverItems[activeSuggestionIdx]);
        return;
      }
      if (event.key === 'Tab' && currentPopoverItems.length > 0) {
        event.preventDefault();
        applySuggestion(currentPopoverItems[activeSuggestionIdx >= 0 ? activeSuggestionIdx : 0]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeAutocompletePopover();
        return;
      }
    }

    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      saveRecord();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      reset({ keepCategory: true, keepDate: true });
    }
  }

  function setSaving(nextSaving) {
    isSaving = nextSaving;
    btnSave.disabled = nextSaving;
    btnSave.toggleAttribute('aria-busy', nextSaving);
    btnSave.querySelector('span').textContent = nextSaving ? '保存中...' : '确认保存';
  }

  function showSuccess() {
    if (!successToast) return;
    successToast.classList.add('active');
    window.setTimeout(() => {
      successToast.classList.remove('active');
    }, 640);
  }

  async function saveRecord() {
    if (isSaving) return;

    const normalizedAmount = window.CoinFlowUtils.normalizeAmountForStorage(amountInput.value);
    if (!normalizedAmount) {
      window.CoinFlowUtils.showToast('请输入有效金额', 'warning');
      focusAmount();
      return;
    }
    amountInput.value = normalizedAmount;

    const note = noteInput.value.trim();
    const date = window.CoinFlowUtils.normalizeDateString(dateInput.value);
    if (!date) {
      window.CoinFlowUtils.showToast('请选择有效日期', 'warning');
      return;
    }

    try {
      setSaving(true);
      closeAutocompletePopover();
      closeInlineCustomNote();
      await window.CoinFlowDB.addTransaction({
        amount: Number(normalizedAmount),
        category: selectedCategory,
        note,
        date
      });

      // 自动记住本次消费日期，方便连续补记历史账单
      persistRememberedDate(date);

      const savedCat = window.CoinFlowCategories.getCategory(selectedCategory);
      window.CoinFlowUtils.showToast(`记账成功：${savedCat.name} ¥${normalizedAmount}`, 'success');
      showSuccess();
      reset({ keepCategory: true, keepDate: true });
      window.CoinFlowUtils.events.emit('dataChanged');

      if (typeof optionsRef.onSaved === 'function') {
        optionsRef.onSaved();
      }
    } catch (error) {
      console.error('记账保存失败:', error);
      const message = error && error.message ? `记账保存失败：${error.message}` : '记账保存失败，请重试';
      window.CoinFlowUtils.showToast(message, 'error');
    } finally {
      setSaving(false);
    }
  }

  function reset(options = {}) {
    amountInput.value = '';
    noteInput.value = '';
    closeAutocompletePopover();
    closeInlineCustomNote();

    // 默认延续上次消费日期，不再强制跳回今天
    const nextDate = options.resetDateToToday
      ? window.CoinFlowUtils.getTodayDateString()
      : readRememberedDate();
    dateInput.value = nextDate;
    syncDateControls();

    if (!options.keepCategory) {
      const firstVisible = window.CoinFlowCategories.getCategoryEntries()[0];
      selectedCategory = firstVisible ? firstVisible[0] : 'food';
      selectCategory(selectedCategory);
    } else {
      updateCategoryBudgetStatus(selectedCategory);
      loadShortcutNotes(selectedCategory);
    }
  }

  function focusAmount() {
    if (!amountInput) return;
    requestAnimationFrame(() => {
      amountInput.focus();
    });
  }

  window.CoinFlowRecordForm = {
    mount,
    reset,
    focusAmount,
    refreshSuggestions: () => loadShortcutNotes(selectedCategory),
    syncDateControls
  };
})();
