// CoinFlow 账单明细页面逻辑
(function() {
  const listContainer = document.getElementById('transactions-list-container');
  const monthSpentText = document.getElementById('tx-month-spent');
  const monthCountText = document.getElementById('tx-month-count');
  const monthAvgText = document.getElementById('tx-month-avg');
  
  const categoriesScroll = document.getElementById('filter-categories-scroll');
  const btnToggleSort = document.getElementById('btn-toggle-sort');
  const sortTextDisplay = document.getElementById('sort-text-display');
  
  const btnImport = document.getElementById('btn-import-excel');
  const inputFile = document.getElementById('input-file-excel');
  const btnExport = document.getElementById('btn-export-excel');
  const searchInput = document.getElementById('tx-search-input');

  let currentCategoryFilter = 'all'; // 默认显示全部分类
  let currentSortType = 'time-desc'; // time-desc, time-asc, amount-desc, amount-asc
  let searchTerm = '';
  let editModalEl = null;
  let closeEditTimer = 0;
  let hasBoundEvents = false;
  let isImporting = false;

  /**
   * 初始化明细页
   */
  function init() {
    if (!hasBoundEvents) {
      // 1. 绑定排序切换
      btnToggleSort.onclick = toggleSort;
      if (searchInput) {
        // 每次按键直接 render 会每击键触发一次月度查询；轻微防抖即可。
        let searchRenderTimer = null;
        searchInput.addEventListener('input', () => {
          searchTerm = searchInput.value.trim().toLowerCase();
          if (searchRenderTimer) clearTimeout(searchRenderTimer);
          searchRenderTimer = setTimeout(render, 120);
        });
      }
      if (listContainer) {
        listContainer.addEventListener('click', handleListClick);
        // .tx-item-row 是 role=button 的键盘可达行，Enter/Space 打开编辑弹窗
        listContainer.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          const row = event.target.closest('.tx-item-row');
          if (!row || !listContainer.contains(row)) return;
          event.preventDefault();
          openEditModal(row.dataset.id);
        });
      }

      // 3. 绑定导入导出
      if (btnImport && inputFile) {
        btnImport.onclick = () => inputFile.click();
        inputFile.onchange = handleImport;
      }
      
      // 绑定导出下拉菜单
      const dropdown = document.getElementById('export-dropdown');
      const exportWrap = dropdown ? dropdown.closest('.export-wrap') : null;
      const setExportDropdownOpen = (open) => {
        if (!dropdown || !btnExport) return;
        dropdown.classList.toggle('active', open);
        btnExport.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (exportWrap) {
          exportWrap.classList.toggle('open', open);
        }
      };

      if (btnExport && dropdown) {
        btnExport.setAttribute('aria-haspopup', 'menu');
        btnExport.setAttribute('aria-expanded', 'false');
        btnExport.onclick = (e) => {
          e.stopPropagation();
          window.CoinFlowUtils.triggerHaptic('light');
          setExportDropdownOpen(!dropdown.classList.contains('active'));
        };
        btnExport.addEventListener('keydown', (event) => {
          if (event.key !== 'ArrowDown') return;
          event.preventDefault();
          setExportDropdownOpen(true);
          const firstItem = dropdown.querySelector('.dropdown-item');
          if (firstItem) firstItem.focus();
        });
        dropdown.addEventListener('click', (event) => {
          event.stopPropagation();
        });
        // 菜单键盘操作：Esc 关闭并回焦导出按钮，上下方向键在菜单项间移动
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

      document.addEventListener('click', () => {
        setExportDropdownOpen(false);
      });

      document.getElementById('export-excel-item').onclick = () => { setExportDropdownOpen(false); handleExport('excel'); };
      document.getElementById('export-csv-item').onclick = () => { setExportDropdownOpen(false); handleExport('csv'); };
      document.getElementById('export-html-item').onclick = () => { setExportDropdownOpen(false); handleExport('html'); };
      window.CoinFlowUtils.events.on('categoriesChanged', renderFilterCategories);
      hasBoundEvents = true;
    }

    renderFilterCategories();
    render();
  }

  /**
   * 动态生成分类筛选标签
   */
  function renderFilterCategories() {
    // 保留“全部”标签，其余清空重新生成
    const allTag = categoriesScroll.querySelector('[data-category="all"]');
    categoriesScroll.innerHTML = '';
    if (!allTag) return;
    categoriesScroll.appendChild(allTag);

    // 绑定全部标签点击
    allTag.onclick = () => selectCategoryFilter('all');

    const visibleKeys = new Set(['all']);
    window.CoinFlowCategories.getCategoryEntries().forEach(([key, cat]) => {
      visibleKeys.add(key);
      const btn = document.createElement('button');
      btn.className = 'shortcut-tag';
      btn.style.whiteSpace = 'nowrap';
      btn.dataset.category = key;
      btn.textContent = `${cat.emoji} ${cat.name}`;
      btn.onclick = () => selectCategoryFilter(key);
      categoriesScroll.appendChild(btn);
    });

    if (!visibleKeys.has(currentCategoryFilter)) {
      currentCategoryFilter = 'all';
    }
    categoriesScroll.querySelectorAll('.shortcut-tag').forEach(tag => {
      const isActive = tag.dataset.category === currentCategoryFilter;
      tag.classList.toggle('active', isActive);
      tag.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
  }

  /**
   * 切换筛选分类
   */
  function selectCategoryFilter(categoryKey) {
    window.CoinFlowUtils.triggerHaptic('light');
    currentCategoryFilter = categoryKey;

    categoriesScroll.querySelectorAll('.shortcut-tag').forEach(tag => {
      const isActive = tag.dataset.category === categoryKey;
      tag.classList.toggle('active', isActive);
      tag.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });

    render();
  }

  /**
   * 切换排序方式
   */
  function toggleSort() {
    window.CoinFlowUtils.triggerHaptic('light');
    if (currentSortType === 'time-desc') {
      currentSortType = 'amount-desc';
      sortTextDisplay.textContent = '金额降序';
    } else if (currentSortType === 'amount-desc') {
      currentSortType = 'time-desc';
      sortTextDisplay.textContent = '时间降序';
    }
    render();
  }

  /**
   * 处理账单导入 (自动检测 CSV 或 Excel)
   */
  async function handleImport(e) {
    const file = e.target.files[0];
    if (!file) return;
    // 大文件解析期间允许再次点导入会产生两批并发写入；整个导入期间锁住入口。
    if (isImporting) {
      inputFile.value = '';
      return;
    }
    isImporting = true;
    if (btnImport) btnImport.disabled = true;

    const isCSV = file.name.toLowerCase().endsWith('.csv');
    window.CoinFlowUtils.showToast('正在解析并导入账单...', 'info');

    try {
      let result;
      if (isCSV) {
        result = await window.CoinFlowExcel.importFromCSV(file);
      } else {
        result = await window.CoinFlowExcel.importFromExcel(file);
      }

      const createdCount = result.createdCategoryCount || 0;
      const restoredCount = result.restoredCategoryCount || 0;
      const categoryTextParts = [];
      if (createdCount > 0) categoryTextParts.push(`新增 ${createdCount} 个分类`);
      if (restoredCount > 0) categoryTextParts.push(`恢复 ${restoredCount} 个分类`);
      const categoryText = categoryTextParts.length > 0 ? `，${categoryTextParts.join('，')}` : '';
      const skippedCount = result.skippedCount || 0;
      const skippedText = skippedCount > 0 ? `，跳过 ${skippedCount} 条重复或无效记录` : '';

      if (result.successCount === 0) {
        // 一条都没入库不应弹「成功导入 0 条」：全部重复 vs 完全没识别出来是两回事
        window.CoinFlowUtils.triggerHaptic('warning');
        window.CoinFlowUtils.showToast(
          skippedCount > 0
            ? `没有新记录入库，${skippedCount} 条与已有账单重复或无效`
            : '未能从文件中识别到有效账单记录，请检查文件格式与表头',
          'warning'
        );
      } else {
        window.CoinFlowUtils.triggerHaptic('success');
        if (isCSV) {
          const label = result.importType === 'generic' ? '账单' : '支付宝/微信账单';
          window.CoinFlowUtils.showToast(`成功导入 ${result.successCount} 条${label}${categoryText}${skippedText}`, 'success');
        } else {
          window.CoinFlowUtils.showToast(`成功导入 ${result.successCount} 条账单 (${result.sheetsCount} 个表)${categoryText}${skippedText}`, 'success');
        }
      }

      inputFile.value = '';
      if (createdCount > 0 || restoredCount > 0) {
        window.CoinFlowUtils.events.emit('categoriesChanged');
      }
      window.CoinFlowUtils.events.emit('dataChanged');
    } catch (err) {
      console.error('导入失败:', err);
      window.CoinFlowUtils.showToast(err.message || '解析导入失败，请检查文件格式', 'error');
      inputFile.value = '';
    } finally {
      isImporting = false;
      if (btnImport) btnImport.disabled = false;
    }
  }

  /**
   * 处理账单导出 (支持多格式)
   */
  async function handleExport(format) {
    const year = window.CoinFlowState.currentYear;
    const month = window.CoinFlowState.currentMonth;

    try {
      let exported = false;
      if (format === 'excel') {
        window.CoinFlowUtils.showToast('正在生成 Excel 文件...', 'info');
        exported = await window.CoinFlowExcel.exportToExcel(year, month);
      } else if (format === 'csv') {
        window.CoinFlowUtils.showToast('正在生成 CSV 文件...', 'info');
        exported = await window.CoinFlowExcel.exportToCSV(year, month);
      } else if (format === 'html') {
        window.CoinFlowUtils.showToast('正在生成 HTML 报告...', 'info');
        exported = await window.CoinFlowExportHTML.exportToHTML(year, month);
      }
      if (exported) {
        window.CoinFlowUtils.triggerHaptic('success');
        window.CoinFlowUtils.showToast('账单导出成功', 'success');
      } else {
        window.CoinFlowUtils.showToast('已取消导出', 'info');
      }
    } catch (err) {
      console.error('导出失败:', err);
      window.CoinFlowUtils.showToast('导出失败，请重试', 'error');
    }
  }

  /**
   * 数据加载并渲染明细列表
   */
  async function render() {
    const year = window.CoinFlowState.currentYear;
    const month = window.CoinFlowState.currentMonth;

    try {
      const transactions = await window.CoinFlowDB.getTransactionsByMonth(year, month);
      
      // 1. 根据分类筛选
      let filteredTxs = transactions;
      if (currentCategoryFilter !== 'all') {
        filteredTxs = transactions.filter(tx => tx.category === currentCategoryFilter);
      }
      if (searchTerm) {
        filteredTxs = filteredTxs.filter(tx => {
          const cat = window.CoinFlowCategories.getCategory(tx.category);
          const searchable = `${tx.note || ''} ${cat.name || ''} ${tx.date || ''}`.toLowerCase();
          return searchable.includes(searchTerm);
        });
      }

      // 2. 根据排序类型排序
      if (currentSortType === 'amount-desc') {
        filteredTxs.sort((a, b) => b.amount - a.amount);
      } else {
        // 默认 time-desc，db.js 出来的已经是日期最新优先，若是相同日期，ID更大（即创建时间更晚）优先
        filteredTxs.sort((a, b) => {
          if (a.date !== b.date) {
            return b.date.localeCompare(a.date);
          }
          return (b.createdAt || 0) - (a.createdAt || 0);
        });
      }

      // 3. 计算月度汇总数据并渲染（收敛到分位，与顶栏/统计页的口径一致）
      let totalSpent = 0;
      filteredTxs.forEach(tx => totalSpent += tx.amount);
      totalSpent = parseFloat(totalSpent.toFixed(2));

      // 计算当前月份的天数
      const totalDays = new Date(year, month, 0).getDate();
      const avgSpent = totalSpent / totalDays;

      monthSpentText.textContent = window.CoinFlowUtils.formatAmount(totalSpent);
      monthCountText.textContent = filteredTxs.length;
      monthAvgText.textContent = window.CoinFlowUtils.formatAmount(avgSpent);

      // 4. 按日期分组渲染 (如果是“时间降序”就按天分组，如果是“金额降序”则直接平铺列表)
      listContainer.innerHTML = '';

      if (filteredTxs.length === 0) {
        listContainer.innerHTML = `
          <div class="glass-card" style="text-align:center; padding: 40px 20px; color:var(--text-secondary); font-size:13px;">
            当月尚无符合筛选条件的账单数据
          </div>
        `;
        return;
      }

      if (currentSortType === 'time-desc') {
        // 按日期分组
        const grouped = {};
        filteredTxs.forEach(tx => {
          if (!grouped[tx.date]) grouped[tx.date] = [];
          grouped[tx.date].push(tx);
        });

        Object.keys(grouped).sort((a, b) => b.localeCompare(a)).forEach(dateStr => {
          const txs = grouped[dateStr];
          const daySpent = txs.reduce((sum, item) => sum + item.amount, 0);

          const groupCard = document.createElement('div');
          groupCard.className = 'surface-card transaction-day-card';
          
          let listHtml = '';
          txs.forEach(tx => {
            const cat = window.CoinFlowCategories.getCategory(tx.category);
            const label = window.CoinFlowUtils.escapeHtml(tx.note || cat.name);
            listHtml += `
              <div class="tx-item-row" data-id="${tx.id}" role="button" tabindex="0" aria-label="编辑账单：${label} ¥${tx.amount.toFixed(2)}">
                <div class="tx-left">
                  ${window.CoinFlowCategories.iconHtml(cat)}
                  <div>
                    <div class="tx-note-text">${label}</div>
                  </div>
                </div>
                <div class="tx-amount">-¥${tx.amount.toFixed(2)}</div>
              </div>
            `;
          });

          groupCard.innerHTML = `
            <div class="transaction-day-header">
              <div>${window.CoinFlowUtils.formatFriendlyDate(dateStr)} <span>(${dateStr})</span></div>
              <div>日支出 <strong>¥${daySpent.toFixed(2)}</strong></div>
            </div>
            <div class="transaction-day-list">
              ${listHtml}
            </div>
          `;
          listContainer.appendChild(groupCard);
        });

      } else {
        // 金额排序：直接渲染一个大列表卡片，不按日期分组
        const groupCard = document.createElement('div');
        groupCard.className = 'surface-card transaction-day-card';
        
        let listHtml = '';
        filteredTxs.forEach(tx => {
          const cat = window.CoinFlowCategories.getCategory(tx.category);
          const label = window.CoinFlowUtils.escapeHtml(tx.note || cat.name);
          listHtml += `
            <div class="tx-item-row" data-id="${tx.id}" role="button" tabindex="0" aria-label="编辑账单：${label} ¥${tx.amount.toFixed(2)}">
              <div class="tx-left">
                ${window.CoinFlowCategories.iconHtml(cat)}
                <div>
                  <div class="tx-note-text">${label}</div>
                  <div class="tx-subtitle">${tx.date}</div>
                </div>
              </div>
              <div class="tx-amount">-¥${tx.amount.toFixed(2)}</div>
            </div>
          `;
        });
        
        groupCard.innerHTML = `<div class="transaction-day-list">${listHtml}</div>`;
        listContainer.appendChild(groupCard);
      }

    } catch (err) {
      console.error('渲染明细页失败:', err);
      // 账本读取失败（IPC 超时/文件损坏且备份不可用）时不能只剩一个空白列表。
      window.CoinFlowUtils.showToast('账单数据加载失败，请重试或重启应用', 'error');
      if (listContainer) {
        listContainer.innerHTML = `
          <div class="glass-card" style="text-align:center; padding: 40px 20px; color:var(--text-secondary); font-size:13px;">
            账单数据加载失败，请稍后重试
          </div>
        `;
      }
    }
  }

  function handleListClick(event) {
    const row = event.target.closest('.tx-item-row');
    if (!row || !listContainer.contains(row)) return;
    openEditModal(row.dataset.id);
  }

  /**
   * 打开账单修改弹窗 (极佳的闭环功能)
   */
  async function openEditModal(txId) {
    window.CoinFlowUtils.triggerHaptic('light');

    try {
      const tx = await window.CoinFlowDB.getTransactionById(txId);
      if (!tx) return;
      const safeNote = window.CoinFlowUtils.escapeHtml(tx.note || '');

      if (closeEditTimer) {
        clearTimeout(closeEditTimer);
        closeEditTimer = 0;
      }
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
      
      // 分类选项的 HTML
      let catOptionsHtml = '';
      const categoryEntries = window.CoinFlowCategories.getCategoryEntries();
      if (!categoryEntries.some(([key]) => key === tx.category)) {
        categoryEntries.push([tx.category, window.CoinFlowCategories.getCategory(tx.category)]);
      }
      categoryEntries.forEach(([key, cat]) => {
        const selected = tx.category === key ? 'selected' : '';
        const label = cat.deleted ? `${cat.name}（已删除）` : cat.name;
        catOptionsHtml += `<option value="${window.CoinFlowUtils.escapeHtml(key)}" ${selected}>${window.CoinFlowUtils.escapeHtml(cat.emoji)} ${window.CoinFlowUtils.escapeHtml(label)}</option>`;
      });

      editModalEl.innerHTML = `
        <div class="bottom-sheet">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px;">
            <h2 style="font-size: 16px; font-weight: 700; color: #fff;">修改记账</h2>
            <button id="btn-close-edit-modal" aria-label="关闭" style="background: none; font-size: 20px; color: var(--text-secondary);">×</button>
          </div>

          <form id="form-edit-transaction">
            <div class="form-group" style="margin-bottom: 12px;">
              <label for="edit-amount">消费金额 (元)</label>
              <input type="text" inputmode="decimal" id="edit-amount" class="form-input" value="${Number(tx.amount).toFixed(2)}" required>
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:12px;">
              <div class="form-group">
                <label for="edit-category">类别</label>
                <select id="edit-category" class="form-input" style="background:rgba(255,255,255,0.04); border-color:var(--glass-border); color:#fff;">
                  ${catOptionsHtml}
                </select>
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

            <div class="form-group" style="margin-bottom: 20px;">
              <label for="edit-note">备注</label>
              <input type="text" id="edit-note" class="form-input" value="${safeNote}" placeholder="添加备注..." maxlength="40">
            </div>

            <div style="display:flex; gap:10px;">
              <button id="btn-delete-tx" type="button" class="btn-secondary" style="flex:1; border-color:rgba(244,67,54,0.4); color:#EF5350; background:rgba(244,67,54,0.06); padding:10px;">
                🗑️ 删除
              </button>
              <button id="btn-update-tx" type="button" class="btn-primary" style="flex:2; padding:10px;">
                ✓ 保存修改
              </button>
            </div>
          </form>
        </div>
      `;

      document.body.appendChild(editModalEl);
      // 统一的弹窗无障碍管理：role=dialog/焦点进入/Tab 圈禁/Escape 与遮罩点击关闭/焦点还原
      window.CoinFlowUtils.openModal(editModalEl, { initialFocus: '#edit-amount' });

      // 绑定事件
      document.getElementById('btn-close-edit-modal').onclick = closeEditModal;
      document.getElementById('btn-delete-tx').onclick = () => handleDelete(txId);
      document.getElementById('btn-update-tx').onclick = () => handleUpdate(txId);
      const amountInput = document.getElementById('edit-amount');
      amountInput.addEventListener('input', () => normalizeEditAmountWhileTyping(amountInput));
      amountInput.addEventListener('blur', () => normalizeEditAmountOnBlur(amountInput));
      amountInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          handleUpdate(txId);
        }
      });
      // 备注框 Enter 与金额框一致 = 保存；Escape 由全局弹窗管理统一处理
      document.getElementById('edit-note').addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          handleUpdate(txId);
        }
      });
      if (window.CoinFlowDatePicker) {
        window.CoinFlowDatePicker.attach(document.getElementById('edit-date'), {
          trigger: document.getElementById('edit-date-trigger')
        });
      }

    } catch (e) {
      console.error(e);
    }
  }

  function normalizeEditAmountWhileTyping(input) {
    const cursorIndex = input.selectionStart === null ? input.value.length : input.selectionStart;
    const normalized = window.CoinFlowUtils.normalizeAmountText(input.value, cursorIndex);
    if (input.value === normalized.value) return;
    input.value = normalized.value;
    if (typeof input.setSelectionRange === 'function') {
      input.setSelectionRange(normalized.cursor, normalized.cursor);
    }
  }

  function normalizeEditAmountOnBlur(input) {
    const normalized = window.CoinFlowUtils.normalizeAmountForStorage(input.value);
    if (!normalized) return;
    input.value = normalized;
  }

  function closeEditModal() {
    if (!editModalEl) return;
    if (closeEditTimer) {
      clearTimeout(closeEditTimer);
    }
    const modalToRemove = editModalEl;
    editModalEl = null;
    window.CoinFlowUtils.closeModal(modalToRemove);
    closeEditTimer = setTimeout(() => {
      modalToRemove.remove();
      closeEditTimer = 0;
    }, 300);
  }

  // 修改保存（isSavingEdit 防重复提交，与 add-record/budget/category-manager 一致）
  let isSavingEdit = false;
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
      window.CoinFlowUtils.triggerHaptic('success');
      closeEditModal();
      const targetDate = updated && updated.date ? updated.date : date;
      const [targetYear, targetMonth] = targetDate.split('-').map(Number);
      const crossedMonth = targetYear !== window.CoinFlowState.currentYear || targetMonth !== window.CoinFlowState.currentMonth;
      if (crossedMonth && typeof window.setCoinFlowMonth === 'function') {
        window.setCoinFlowMonth(targetYear, targetMonth);
        if (typeof window.navigateToPage === 'function') {
          window.navigateToPage('transactions');
        }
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

  // 删除确认（应用内弹窗；原生 confirm 在 Electron 下会导致窗口失焦无法输入）
  async function handleDelete(txId) {
    const confirmed = await window.CoinFlowUtils.showConfirm('确认删除这笔账单记录吗？', {
      okText: '删除',
      danger: true
    });
    if (!confirmed) return;

    try {
      await window.CoinFlowDB.deleteTransaction(txId);
      window.CoinFlowUtils.triggerHaptic('warning');
      window.CoinFlowUtils.showToast('账单已删除', 'success');
      closeEditModal();
      window.CoinFlowUtils.events.emit('dataChanged');
    } catch (e) {
      window.CoinFlowUtils.showToast('删除失败', 'error');
    }
  }

  // 暴露组件 API
  window.CoinFlowTransactions = {
    init,
    render
  };
})();
