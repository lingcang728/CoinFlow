// CoinFlow 账单编辑弹窗（类别滚轮 + 日期滚轮）与全局导入导出控制器
(function() {
  const btnImport = document.getElementById('btn-import-excel');
  const inputFile = document.getElementById('input-file-excel');
  const btnExport = document.getElementById('btn-export-excel');

  let editModalEl = null;
  let editDatePicker = null;
  let editCategoryWheelCleanup = null;
  let closeEditTimer = 0;
  let hasBoundEvents = false;
  let isImporting = false;
  let isExporting = false;
  let isSavingEdit = false;

  async function refreshExportMenuMeta() {
    const metaEl = document.getElementById('export-menu-meta');
    if (!metaEl) return;
    const year = window.CoinFlowState.currentYear;
    const month = window.CoinFlowState.currentMonth;
    const label = `${year}年${String(month).padStart(2, '0')}月`;
    try {
      const monthTxs = await window.CoinFlowDB.getTransactionsByMonth(year, month);
      metaEl.textContent = `${label} · ${monthTxs.length} 笔`;
    } catch {
      metaEl.textContent = label;
    }
  }

  function init() {
    if (hasBoundEvents) return;
    hasBoundEvents = true;

    if (btnImport && inputFile) {
      btnImport.addEventListener('click', () => {
        if (isImporting) return;
        inputFile.value = '';
        inputFile.click();
      });
      inputFile.addEventListener('change', handleImport);
    }

    const dropdown = document.getElementById('export-dropdown');
    const exportWrap = dropdown ? dropdown.closest('.export-wrap') : null;
    const setExportDropdownOpen = (open) => {
      if (!dropdown || !btnExport) return;
      dropdown.classList.toggle('active', open);
      btnExport.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (exportWrap) exportWrap.classList.toggle('open', open);
      if (open) {
        refreshExportMenuMeta();
      }
    };

    if (btnExport && dropdown) {
      btnExport.setAttribute('aria-haspopup', 'menu');
      btnExport.setAttribute('aria-expanded', 'false');
      btnExport.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isExporting) return;
        setExportDropdownOpen(!dropdown.classList.contains('active'));
      });
      btnExport.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        setExportDropdownOpen(true);
        const firstItem = dropdown.querySelector('.dropdown-item');
        if (firstItem) firstItem.focus();
      });
      dropdown.addEventListener('click', (event) => event.stopPropagation());
      dropdown.addEventListener('keydown', (event) => {
        const items = Array.from(dropdown.querySelectorAll('.dropdown-item'));
        const index = items.indexOf(document.activeElement);
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setExportDropdownOpen(false);
          btnExport.focus();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const step = event.key === 'ArrowDown' ? 1 : -1;
          const next = items[(index + step + items.length) % items.length];
          if (next) next.focus();
        }
      });
    }

    document.addEventListener('click', () => setExportDropdownOpen(false));

    const bindExport = (id, format) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('click', () => {
          setExportDropdownOpen(false);
          handleExport(format);
        });
      }
    };
    bindExport('export-excel-item', 'excel');
    bindExport('export-csv-item', 'csv');
    bindExport('export-html-item', 'html');
    bindExport('export-json-item', 'json');
  }

  async function handleImport(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (isImporting) {
      inputFile.value = '';
      return;
    }

    isImporting = true;
    const importLabel = btnImport ? btnImport.querySelector('span') : null;
    if (btnImport) btnImport.disabled = true;
    if (importLabel) importLabel.textContent = '导入中…';

    const isCSV = file.name.toLowerCase().endsWith('.csv');
    window.CoinFlowUtils.showToast('正在解析并导入账单...', 'info');

    try {
      const result = isCSV
        ? await window.CoinFlowExcel.importFromCSV(file)
        : await window.CoinFlowExcel.importFromExcel(file);

      const createdCount = result.createdCategoryCount || 0;
      const restoredCount = result.restoredCategoryCount || 0;
      const categoryParts = [];
      if (createdCount > 0) categoryParts.push(`新增 ${createdCount} 个分类`);
      if (restoredCount > 0) categoryParts.push(`恢复 ${restoredCount} 个分类`);
      const categoryText = categoryParts.length > 0 ? `，${categoryParts.join('，')}` : '';
      const skippedCount = result.skippedCount || 0;
      const skippedText = skippedCount > 0 ? `，跳过 ${skippedCount} 条重复或无效` : '';

      let autoSwitchText = '';
      if (result.successCount > 0 && Array.isArray(result.savedTransactions) && window.CoinFlowLedgerCore) {
        const currentYm = `${window.CoinFlowState.currentYear}-${String(window.CoinFlowState.currentMonth).padStart(2, '0')}`;
        const hasCurrentMonth = result.savedTransactions.some(tx => tx.date && tx.date.startsWith(currentYm));
        if (!hasCurrentMonth) {
          const target = window.CoinFlowLedgerCore.pickLatestImportedMonth(result.savedTransactions);
          if (target && typeof window.setCoinFlowMonth === 'function') {
            window.setCoinFlowMonth(target.year, target.month);
            autoSwitchText = `，已切换至 ${target.year}年${String(target.month).padStart(2, '0')}月`;
          }
        }
      }

      if (result.successCount === 0) {
        window.CoinFlowUtils.showToast(
          skippedCount > 0
            ? `没有新记录入库，${skippedCount} 条与已有账单重复或无效`
            : '未能从文件中识别到有效账单记录，请检查表头与格式',
          'warning'
        );
      } else if (isCSV) {
        const label = result.importType === 'generic' ? '账单' : '支付宝/微信账单';
        window.CoinFlowUtils.showToast(`成功导入 ${result.successCount} 条${label}${categoryText}${skippedText}${autoSwitchText}`, 'success');
      } else {
        window.CoinFlowUtils.showToast(`成功导入 ${result.successCount} 条账单 (${result.sheetsCount} 个表)${categoryText}${skippedText}${autoSwitchText}`, 'success');
      }

      inputFile.value = '';
      if (createdCount > 0 || restoredCount > 0) {
        window.CoinFlowUtils.events.emit('categoriesChanged');
      }
      window.CoinFlowUtils.events.emit('dataChanged');
    } catch (err) {
      console.error('导入失败:', err);
      window.CoinFlowUtils.showToast(err && err.message ? err.message : '解析导入失败，请检查文件格式', 'error');
      inputFile.value = '';
    } finally {
      isImporting = false;
      if (btnImport) btnImport.disabled = false;
      if (importLabel) importLabel.textContent = '导入';
    }
  }

  async function handleExport(format) {
    if (isExporting) return;
    const year = window.CoinFlowState.currentYear;
    const month = window.CoinFlowState.currentMonth;

    isExporting = true;
    const exportLabel = btnExport ? btnExport.querySelector('span') : null;
    if (btnExport) btnExport.disabled = true;
    if (exportLabel) exportLabel.textContent = '导出中…';

    try {
      if (format === 'json') {
        const snapshot = await window.CoinFlowDB.exportLedgerSnapshot();
        const today = window.CoinFlowUtils.getTodayDateString();
        const payload = JSON.stringify(snapshot, null, 2);
        const saved = await window.CoinFlowRuntime.saveFile({
          defaultPath: `CoinFlow_完整备份_${today}.json`,
          content: payload,
          mimeType: 'application/json;charset=utf-8',
          filters: [{ name: 'JSON 账本备份', extensions: ['json'] }]
        });
        if (saved) {
          const totalCount = Array.isArray(snapshot.transactions) ? snapshot.transactions.length : 0;
          window.CoinFlowUtils.showToast(`已导出完整账本备份（共 ${totalCount} 笔记录）`, 'success');
        }
        return;
      }

      const monthTxs = await window.CoinFlowDB.getTransactionsByMonth(year, month);
      if (monthTxs.length === 0) {
        window.CoinFlowUtils.showToast(`${year}年${String(month).padStart(2, '0')}月暂无账单记录，无需导出`, 'warning');
        return;
      }

      let exported = false;
      if (format === 'excel') {
        exported = await window.CoinFlowExcel.exportToExcel(year, month);
      } else if (format === 'csv') {
        exported = await window.CoinFlowExcel.exportToCSV(year, month);
      } else if (format === 'html') {
        exported = await window.CoinFlowExportHTML.exportToHTML(year, month);
      }

      if (exported) {
        window.CoinFlowUtils.showToast(`已导出 ${year}年${String(month).padStart(2, '0')}月账单（${monthTxs.length} 笔）`, 'success');
      }
    } catch (err) {
      console.error('导出失败:', err);
      window.CoinFlowUtils.showToast('导出失败，请重试', 'error');
    } finally {
      isExporting = false;
      if (btnExport) btnExport.disabled = false;
      if (exportLabel) exportLabel.textContent = '导出';
    }
  }

  function attachCategoryWheel(hiddenInput, triggerBtn, categoryEntries, onCategoryChanged) {
    const Wheel = window.CoinFlowWheelPicker;
    if (!Wheel || !hiddenInput || !triggerBtn) return () => {};

    const popover = document.createElement('div');
    popover.className = 'wheel-popover category-wheel-popover glass-surface';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', '滚轮选择消费类别');
    popover.hidden = true;

    const header = document.createElement('div');
    header.className = 'wheel-popover-header';
    const title = document.createElement('span');
    title.className = 'wheel-popover-title';
    title.textContent = '选择消费类别';
    const preview = document.createElement('span');
    preview.className = 'wheel-popover-preview';
    header.appendChild(title);
    header.appendChild(preview);

    const items = categoryEntries.map(([key, cat]) => ({
      value: key,
      emoji: cat.emoji || '🏷️',
      label: cat.deleted ? `${cat.name}（已删除）` : cat.name
    }));

    function syncTriggerDisplay(val) {
      const matched = items.find((item) => item.value === val) || items[0];
      if (!matched) return;
      const emojiEl = triggerBtn.querySelector('[data-cat-emoji]');
      const labelEl = triggerBtn.querySelector('[data-cat-label]');
      if (emojiEl) emojiEl.textContent = matched.emoji;
      if (labelEl) labelEl.textContent = matched.label;
      preview.textContent = `${matched.emoji} ${matched.label}`;
    }

    const col = Wheel.createColumn({
      items,
      value: hiddenInput.value,
      ariaLabel: '消费类别列表',
      className: 'wheel-col-category',
      onChange(val) {
        if (hiddenInput.value !== val) {
          hiddenInput.value = val;
          hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
        }
        syncTriggerDisplay(val);
        if (typeof onCategoryChanged === 'function') onCategoryChanged(val);
      },
      onCommit() {
        close();
      }
    });

    const wheelGroup = Wheel.createWheelGroup([col]);

    const footer = document.createElement('div');
    footer.className = 'wheel-popover-footer wheel-popover-footer-end';
    const doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'wheel-footer-btn primary';
    doneBtn.textContent = '完成';
    doneBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      close();
    });
    footer.appendChild(doneBtn);

    popover.appendChild(header);
    popover.appendChild(wheelGroup);
    popover.appendChild(footer);
    popover.addEventListener('click', (e) => e.stopPropagation());
    document.body.appendChild(popover);

    function reposition() {
      if (popover.hidden) return;
      Wheel.positionPopover(popover, triggerBtn, { align: 'left', margin: 12, gap: 8 });
    }

    function open() {
      col.setValue(hiddenInput.value, { silent: true, smooth: false });
      syncTriggerDisplay(hiddenInput.value);
      popover.hidden = false;
      popover.classList.add('is-open');
      triggerBtn.setAttribute('aria-expanded', 'true');
      reposition();
      col.syncPosition();
      requestAnimationFrame(() => {
        reposition();
        col.syncPosition();
      });
    }

    function close() {
      if (popover.hidden) return;
      popover.hidden = true;
      popover.classList.remove('is-open');
      triggerBtn.setAttribute('aria-expanded', 'false');
    }

    const onTriggerClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (popover.hidden) open();
      else close();
    };
    const onDocClick = (e) => {
      if (popover.hidden) return;
      if (popover.contains(e.target) || triggerBtn.contains(e.target)) return;
      close();
    };
    const onDocKeydown = (e) => {
      if (e.key === 'Escape' && !popover.hidden) {
        e.stopPropagation();
        close();
      }
    };
    const onResize = () => reposition();

    triggerBtn.setAttribute('aria-haspopup', 'dialog');
    triggerBtn.setAttribute('aria-expanded', 'false');
    triggerBtn.addEventListener('click', onTriggerClick);
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onDocKeydown);
    window.addEventListener('resize', onResize);

    syncTriggerDisplay(hiddenInput.value);

    return () => {
      close();
      triggerBtn.removeEventListener('click', onTriggerClick);
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKeydown);
      window.removeEventListener('resize', onResize);
      col.destroy();
      popover.remove();
    };
  }

  function cleanupEditPickers() {
    if (editDatePicker && typeof editDatePicker.destroy === 'function') {
      editDatePicker.destroy();
      editDatePicker = null;
    }
    if (typeof editCategoryWheelCleanup === 'function') {
      editCategoryWheelCleanup();
      editCategoryWheelCleanup = null;
    }
  }

  async function openEditModal(txId) {
    try {
      const tx = await window.CoinFlowDB.getTransactionById(txId);
      if (!tx) return;
      const safeNote = window.CoinFlowUtils.escapeHtml(tx.note || '');

      if (closeEditTimer) {
        clearTimeout(closeEditTimer);
        closeEditTimer = 0;
      }
      cleanupEditPickers();
      if (editModalEl) {
        window.CoinFlowUtils.closeModal(editModalEl);
        editModalEl.remove();
      }
      const staleModal = document.getElementById('modal-edit-transaction');
      if (staleModal) {
        window.CoinFlowUtils.closeModal(staleModal);
        staleModal.remove();
      }

      editModalEl = document.createElement('div');
      editModalEl.className = 'modal-overlay';
      editModalEl.id = 'modal-edit-transaction';

      const categoryEntries = window.CoinFlowCategories.getCategoryEntries();
      if (!categoryEntries.some(([key]) => key === tx.category)) {
        categoryEntries.push([tx.category, window.CoinFlowCategories.getCategory(tx.category)]);
      }
      const currentCat = window.CoinFlowCategories.getCategory(tx.category);
      const currentCatLabel = currentCat.deleted ? `${currentCat.name}（已删除）` : currentCat.name;

      editModalEl.innerHTML = `
        <div class="bottom-sheet desktop-modal edit-tx-modal glass-modal" role="dialog" aria-modal="true" aria-labelledby="modal-edit-title">
          <div class="modal-header">
            <h2 id="modal-edit-title">修改记账</h2>
            <button id="btn-close-edit-modal" class="icon-button" type="button" aria-label="关闭">×</button>
          </div>

          <form id="form-edit-transaction">
            <div class="form-group">
              <label for="edit-amount">消费金额 (元)</label>
              <input type="text" inputmode="decimal" id="edit-amount" class="form-input" value="${Number(tx.amount).toFixed(2)}" required>
            </div>

            <div class="modal-grid">
              <div class="form-group">
                <label id="edit-category-label">消费类别</label>
                <input type="hidden" id="edit-category" value="${window.CoinFlowUtils.escapeHtml(tx.category)}">
                <button type="button" id="edit-category-trigger" class="date-field date-field-full category-wheel-trigger" aria-labelledby="edit-category-label">
                  <span class="category-wheel-value">
                    <span class="category-wheel-emoji" data-cat-emoji>${window.CoinFlowUtils.escapeHtml(currentCat.emoji || '🏷️')}</span>
                    <span data-cat-label>${window.CoinFlowUtils.escapeHtml(currentCatLabel)}</span>
                  </span>
                  <span class="date-field-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24">
                      <path d="m7 10 5 5 5-5"></path>
                    </svg>
                  </span>
                </button>
              </div>
              <div class="form-group">
                <label id="edit-date-label">日期</label>
                <div class="date-picker-anchor">
                  <input type="hidden" id="edit-date" value="${tx.date}" required>
                  <button type="button" id="edit-date-trigger" class="date-field date-field-full" aria-labelledby="edit-date-label">
                    <span data-date-label>${tx.date}</span>
                    <span class="date-field-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24">
                        <path d="M7 3v4M17 3v4M4.5 9.5h15M6 5h12a1.5 1.5 0 0 1 1.5 1.5v12A1.5 1.5 0 0 1 18 20H6a1.5 1.5 0 0 1-1.5-1.5v-12A1.5 1.5 0 0 1 6 5Z"></path>
                      </svg>
                    </span>
                  </button>
                </div>
              </div>
            </div>

            <div class="form-group">
              <label for="edit-note">备注</label>
              <div class="note-autocomplete-anchor">
                <input type="text" id="edit-note" class="form-input" value="${safeNote}" placeholder="添加备注..." maxlength="40" autocomplete="off">
                <div id="edit-note-suggestions" class="note-suggestions-popover glass-surface" role="listbox" aria-label="智能备注联想" hidden></div>
              </div>
            </div>

            <div class="modal-action-row">
              <button id="btn-delete-tx" type="button" class="btn-secondary danger-outline-btn">删除</button>
              <button id="btn-update-tx" type="button" class="btn-primary">保存修改</button>
            </div>
          </form>
        </div>
      `;

      document.body.appendChild(editModalEl);
      window.CoinFlowUtils.openModal(editModalEl, { initialFocus: '#edit-amount' });

      document.getElementById('btn-close-edit-modal').onclick = closeEditModal;
      document.getElementById('btn-delete-tx').onclick = () => handleDelete(txId);
      document.getElementById('btn-update-tx').onclick = () => handleUpdate(txId);

      const amountInput = document.getElementById('edit-amount');
      const categoryInput = document.getElementById('edit-category');
      const categoryTrigger = document.getElementById('edit-category-trigger');
      const editNoteInput = document.getElementById('edit-note');
      const editSuggestBox = document.getElementById('edit-note-suggestions');

      window.CoinFlowUtils.bindAmountInput(amountInput);
      amountInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          handleUpdate(txId);
        }
      });

      async function refreshEditSuggestions() {
        if (!window.CoinFlowNoteMemory || !editSuggestBox) return;
        const query = editNoteInput.value.trim();
        const [allTxs, notePrefs] = await Promise.all([
          window.CoinFlowDB.getAllTransactions(),
          window.CoinFlowDB.getNotePrefs ? window.CoinFlowDB.getNotePrefs() : Promise.resolve({})
        ]);
        const list = window.CoinFlowNoteMemory.getCategorySuggestions(allTxs, categoryInput.value, {
          query,
          limit: 5,
          notePrefs
        }).filter(item => item.text.toLowerCase() !== query.toLowerCase());
        if (list.length === 0 || (!query && !list.some(i => i.source === 'custom' || i.source === 'memory'))) {
          editSuggestBox.hidden = true;
          return;
        }
        editSuggestBox.innerHTML = '';
        list.forEach((item) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'note-suggestion-item';
          const meta = item.source === 'custom'
            ? '自定义置顶'
            : (item.source === 'memory' ? `历史 ${item.count} 次` : '推荐');
          btn.innerHTML = `
            <span class="suggestion-text">${window.CoinFlowUtils.escapeHtml(item.text)}</span>
            <span class="suggestion-meta">${meta}</span>
          `;
          btn.addEventListener('mousedown', (event) => {
            event.preventDefault();
            editNoteInput.value = item.text;
            editSuggestBox.hidden = true;
          });
          editSuggestBox.appendChild(btn);
        });
        editSuggestBox.hidden = false;
      }

      editCategoryWheelCleanup = attachCategoryWheel(
        categoryInput,
        categoryTrigger,
        categoryEntries,
        () => {
          if (editSuggestBox && !editSuggestBox.hidden) refreshEditSuggestions();
        }
      );

      editNoteInput.addEventListener('input', refreshEditSuggestions);
      editNoteInput.addEventListener('blur', () => {
        window.setTimeout(() => {
          if (editSuggestBox) editSuggestBox.hidden = true;
        }, 160);
      });
      editNoteInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          handleUpdate(txId);
        }
      });

      if (window.CoinFlowDatePicker) {
        editDatePicker = window.CoinFlowDatePicker.attach(document.getElementById('edit-date'), {
          trigger: document.getElementById('edit-date-trigger')
        });
      }
    } catch (e) {
      console.error(e);
    }
  }

  function closeEditModal() {
    cleanupEditPickers();
    if (!editModalEl) return;
    if (closeEditTimer) clearTimeout(closeEditTimer);
    const modalToRemove = editModalEl;
    editModalEl = null;
    window.CoinFlowUtils.closeModal(modalToRemove);
    closeEditTimer = window.setTimeout(() => {
      modalToRemove.remove();
      closeEditTimer = 0;
    }, 260);
  }

  async function handleUpdate(txId) {
    if (isSavingEdit) return;
    const amountInput = document.getElementById('edit-amount');
    const normalizedAmount = window.CoinFlowUtils.normalizeAmountForStorage(amountInput.value);
    const category = document.getElementById('edit-category').value;
    const date = window.CoinFlowUtils.normalizeDateString(document.getElementById('edit-date').value);
    const note = document.getElementById('edit-note').value.trim();

    if (!normalizedAmount) {
      window.CoinFlowUtils.showToast('请输入有效金额', 'warning');
      return;
    }
    amountInput.value = normalizedAmount;
    if (!date) {
      window.CoinFlowUtils.showToast('请选择有效日期', 'warning');
      return;
    }

    try {
      isSavingEdit = true;
      const updated = await window.CoinFlowDB.updateTransaction(txId, {
        amount: Number(normalizedAmount),
        category,
        date,
        note
      });
      closeEditModal();
      const targetDate = updated && updated.date ? updated.date : date;
      const [targetYear, targetMonth] = targetDate.split('-').map(Number);
      const crossedMonth = targetYear !== window.CoinFlowState.currentYear || targetMonth !== window.CoinFlowState.currentMonth;
      if (crossedMonth && typeof window.setCoinFlowMonth === 'function') {
        window.setCoinFlowMonth(targetYear, targetMonth);
        window.CoinFlowUtils.showToast(`账单已移至 ${targetYear}年${String(targetMonth).padStart(2, '0')}月`, 'success');
      } else {
        window.CoinFlowUtils.showToast('账单修改成功', 'success');
      }
      window.CoinFlowUtils.events.emit('dataChanged');
    } catch (e) {
      const message = e && e.message ? `修改失败：${e.message}` : '修改失败';
      window.CoinFlowUtils.showToast(message, 'error');
    } finally {
      isSavingEdit = false;
    }
  }

  async function handleDelete(txId) {
    const confirmed = await window.CoinFlowUtils.showConfirm('确认删除这笔账单记录吗？', {
      okText: '删除',
      danger: true
    });
    if (!confirmed) return;

    try {
      await window.CoinFlowDB.deleteTransaction(txId);
      window.CoinFlowUtils.showToast('账单已删除', 'success');
      closeEditModal();
      window.CoinFlowUtils.events.emit('dataChanged');
    } catch {
      window.CoinFlowUtils.showToast('删除失败', 'error');
    }
  }

  window.CoinFlowTransactions = {
    init,
    openEditModal
  };
})();
