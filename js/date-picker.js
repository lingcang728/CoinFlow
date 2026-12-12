/**
 * CoinFlow iOS 26 Wheel Date Picker
 * Replaces the calendar grid with a silky 3-column Year / Month / Day drum wheel.
 */
(function () {
    let activePicker = null;
    const instancesByInput = new WeakMap();

    function pad(n) {
        return String(n).padStart(2, '0');
    }

    function toDateString(year, month, day) {
        return `${year}-${pad(month)}-${pad(day)}`;
    }

    function parseDate(str) {
        if (!str || !/^\d{4}-\d{2}-\d{2}$/.test(str)) {
            const now = new Date();
            return {
                year: now.getFullYear(),
                month: now.getMonth() + 1,
                day: now.getDate(),
            };
        }
        const [year, month, day] = str.split('-').map(Number);
        return { year, month, day };
    }

    function getDaysInMonth(year, month) {
        return new Date(year, month, 0).getDate();
    }

    function buildYearItems(centerYear) {
        const nowYear = new Date().getFullYear();
        const start = Math.min(nowYear - 6, centerYear - 3);
        const end = Math.max(nowYear + 2, centerYear + 2);
        const items = [];
        for (let y = start; y <= end; y++) {
            items.push({ value: String(y), label: `${y}年` });
        }
        return items;
    }

    function buildMonthItems() {
        const items = [];
        for (let m = 1; m <= 12; m++) {
            items.push({ value: String(m), label: `${m}月` });
        }
        return items;
    }

    function buildDayItems(year, month) {
        const count = getDaysInMonth(year, month);
        const items = [];
        for (let d = 1; d <= count; d++) {
            items.push({ value: String(d), label: `${d}日` });
        }
        return items;
    }

    function attach(input, options = {}) {
        if (!input) return null;
        if (instancesByInput.has(input)) {
            const existing = instancesByInput.get(input);
            existing.updateLabel();
            return existing;
        }
        const trigger = options.trigger || input.parentElement?.querySelector('.date-trigger-btn, .date-field');
        if (!trigger) return null;

        const labelEl = trigger.querySelector('[data-date-label], .date-trigger-value') || trigger;
        const popover = document.createElement('div');
        popover.className = 'wheel-popover date-wheel-popover date-picker-popover glass-surface';
        popover.setAttribute('role', 'dialog');
        popover.setAttribute('aria-label', '选择消费日期');
        popover.hidden = true;
        document.body.appendChild(popover);

        const initial = parseDate(input.value);
        let draftYear = initial.year;
        let draftMonth = initial.month;
        let draftDay = initial.day;

        let yearCol = null;
        let monthCol = null;
        let dayCol = null;
        let previewLabel = null;
        let built = false;

        function updatePreview() {
            if (!previewLabel) return;
            const today = parseDate('');
            const isToday =
                draftYear === today.year && draftMonth === today.month && draftDay === today.day;
            previewLabel.textContent = `${draftYear}年${pad(draftMonth)}月${pad(draftDay)}日${isToday ? ' · 今天' : ''}`;
        }

        function commitDraft({ closeAfter = false } = {}) {
            const maxDay = getDaysInMonth(draftYear, draftMonth);
            draftDay = Math.min(draftDay, maxDay);
            const nextVal = toDateString(draftYear, draftMonth, draftDay);
            if (input.value !== nextVal) {
                input.value = nextVal;
                input.dispatchEvent(new Event('change', { bubbles: true }));
            }
            updateLabel();
            if (closeAfter) close();
        }

        function ensureBuilt() {
            if (built) return;
            built = true;

            const Wheel = window.CoinFlowWheelPicker;

            const header = document.createElement('div');
            header.className = 'wheel-popover-header';
            const title = document.createElement('span');
            title.className = 'wheel-popover-title';
            title.textContent = '选择日期';
            previewLabel = document.createElement('span');
            previewLabel.className = 'wheel-popover-preview';
            header.appendChild(title);
            header.appendChild(previewLabel);

            yearCol = Wheel.createColumn({
                items: buildYearItems(draftYear),
                value: String(draftYear),
                ariaLabel: '选择年份',
                className: 'wheel-col-year',
                onChange(val) {
                    draftYear = Number(val);
                    const maxDay = getDaysInMonth(draftYear, draftMonth);
                    if (draftDay > maxDay) draftDay = maxDay;
                    dayCol.setItems(buildDayItems(draftYear, draftMonth), String(draftDay), { silent: true });
                    updatePreview();
                    commitDraft({ closeAfter: false });
                },
            });

            monthCol = Wheel.createColumn({
                items: buildMonthItems(),
                value: String(draftMonth),
                ariaLabel: '选择月份',
                className: 'wheel-col-month',
                onChange(val) {
                    draftMonth = Number(val);
                    const maxDay = getDaysInMonth(draftYear, draftMonth);
                    if (draftDay > maxDay) draftDay = maxDay;
                    dayCol.setItems(buildDayItems(draftYear, draftMonth), String(draftDay), { silent: true });
                    updatePreview();
                    commitDraft({ closeAfter: false });
                },
            });

            dayCol = Wheel.createColumn({
                items: buildDayItems(draftYear, draftMonth),
                value: String(draftDay),
                ariaLabel: '选择日期',
                className: 'wheel-col-day',
                onChange(val) {
                    draftDay = Number(val);
                    updatePreview();
                    commitDraft({ closeAfter: false });
                },
                onCommit() {
                    commitDraft({ closeAfter: true });
                },
            });

            const wheelGroup = Wheel.createWheelGroup([yearCol, monthCol, dayCol]);

            const footer = document.createElement('div');
            footer.className = 'wheel-popover-footer';

            const todayBtn = document.createElement('button');
            todayBtn.type = 'button';
            todayBtn.className = 'wheel-footer-btn';
            todayBtn.textContent = '回到今天';
            todayBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const now = parseDate('');
                draftYear = now.year;
                draftMonth = now.month;
                draftDay = now.day;
                yearCol.setItems(buildYearItems(draftYear), String(draftYear), { silent: true });
                monthCol.setValue(String(draftMonth), { silent: true, smooth: true });
                dayCol.setItems(buildDayItems(draftYear, draftMonth), String(draftDay), { silent: true });
                updatePreview();
                commitDraft({ closeAfter: true });
            });

            const doneBtn = document.createElement('button');
            doneBtn.type = 'button';
            doneBtn.className = 'wheel-footer-btn primary';
            doneBtn.textContent = '完成';
            doneBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                commitDraft({ closeAfter: true });
            });

            footer.appendChild(todayBtn);
            footer.appendChild(doneBtn);

            popover.appendChild(header);
            popover.appendChild(wheelGroup);
            popover.appendChild(footer);
        }

        function updateLabel() {
            const val = input.value;
            labelEl.textContent = val || '选择日期';
        }

        function syncWheelsToInput() {
            const parsed = parseDate(input.value);
            draftYear = parsed.year;
            draftMonth = parsed.month;
            draftDay = parsed.day;
            yearCol.setItems(buildYearItems(draftYear), String(draftYear), { silent: true });
            monthCol.setValue(String(draftMonth), { silent: true, smooth: false });
            dayCol.setItems(buildDayItems(draftYear, draftMonth), String(draftDay), { silent: true });
            updatePreview();
        }

        function reposition() {
            if (popover.hidden) return;
            window.CoinFlowWheelPicker.positionPopover(popover, trigger, {
                align: 'left',
                margin: 12,
                gap: 8,
            });
        }

        function open() {
            if (activePicker && activePicker !== instance) {
                activePicker.close();
            }
            ensureBuilt();
            syncWheelsToInput();
            popover.hidden = false;
            popover.classList.add('is-open');
            trigger.setAttribute('aria-expanded', 'true');
            activePicker = instance;

            reposition();
            yearCol.syncPosition();
            monthCol.syncPosition();
            dayCol.syncPosition();
            window.requestAnimationFrame(() => {
                reposition();
                yearCol.syncPosition();
                monthCol.syncPosition();
                dayCol.syncPosition();
            });
        }

        function close() {
            if (popover.hidden) return;
            popover.hidden = true;
            popover.classList.remove('is-open');
            trigger.setAttribute('aria-expanded', 'false');
            if (activePicker === instance) {
                activePicker = null;
            }
        }

        trigger.setAttribute('aria-haspopup', 'dialog');
        trigger.setAttribute('aria-expanded', 'false');
        trigger.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (popover.hidden) open();
            else close();
        });

        popover.addEventListener('click', (e) => {
            e.stopPropagation();
        });

        input.addEventListener('change', updateLabel);
        updateLabel();

        function destroy() {
            close();
            if (yearCol) yearCol.destroy();
            if (monthCol) monthCol.destroy();
            if (dayCol) dayCol.destroy();
            popover.remove();
            instancesByInput.delete(input);
        }

        const instance = {
            input,
            trigger,
            popover,
            open,
            close,
            render: syncWheelsToInput,
            updateLabel,
            reposition,
            destroy,
        };
        instancesByInput.set(input, instance);
        return instance;
    }

    document.addEventListener('click', (e) => {
        if (!activePicker) return;
        if (activePicker.popover.contains(e.target) || activePicker.trigger.contains(e.target)) {
            return;
        }
        activePicker.close();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && activePicker) {
            e.stopPropagation();
            activePicker.close();
        }
    });

    window.addEventListener('resize', () => {
        if (activePicker) activePicker.reposition();
    });

    window.CoinFlowDatePicker = {
        attach,
        toDateString,
        parseDate,
    };
})();
