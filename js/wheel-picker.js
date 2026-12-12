/**
 * CoinFlow iOS 26 Liquid Glass Wheel Picker Engine
 * Supports mouse wheel stepping, click-to-center, pointer drag, touch scroll, and keyboard navigation.
 */
(function () {
    const ITEM_HEIGHT = 38;

    function clamp(n, min, max) {
        return Math.max(min, Math.min(max, n));
    }

    function createColumn(options) {
        const {
            items = [],
            value = '',
            ariaLabel = '滚轮选择',
            className = '',
            onChange = null,
            onCommit = null,
        } = options || {};

        let currentItems = Array.isArray(items) ? items.slice() : [];
        let selectedIndex = 0;
        let rafId = null;
        let settleTimer = null;
        let wheelDeltaAcc = 0;
        let wheelResetTimer = null;
        let isDragging = false;
        let dragMoved = false;
        let dragStartY = 0;
        let dragStartScroll = 0;

        const columnEl = document.createElement('div');
        columnEl.className = `wheel-column${className ? ` ${className}` : ''}`;

        const viewport = document.createElement('div');
        viewport.className = 'wheel-viewport';
        viewport.tabIndex = 0;
        viewport.setAttribute('role', 'listbox');
        viewport.setAttribute('aria-label', ariaLabel);
        columnEl.appendChild(viewport);

        function findIndexByValue(val) {
            const target = String(val ?? '');
            const idx = currentItems.findIndex((item) => String(item.value) === target);
            return idx >= 0 ? idx : 0;
        }

        function updateVisualOffsets() {
            const optionEls = viewport.querySelectorAll('.wheel-option');
            if (!optionEls.length) return;
            const centerIdx = viewport.scrollTop / ITEM_HEIGHT;
            optionEls.forEach((el, idx) => {
                const dist = Math.abs(idx - centerIdx);
                let bucket = 'far';
                if (dist < 0.45) bucket = '0';
                else if (dist < 1.45) bucket = '1';
                else if (dist < 2.45) bucket = '2';
                if (el.dataset.offset !== bucket) {
                    el.dataset.offset = bucket;
                }
                const isActive = idx === selectedIndex;
                el.setAttribute('aria-selected', isActive ? 'true' : 'false');
            });
        }

        function emitSelection(index, { silent = false } = {}) {
            if (!currentItems.length) return;
            const clamped = clamp(index, 0, currentItems.length - 1);
            const changed = clamped !== selectedIndex;
            selectedIndex = clamped;
            updateVisualOffsets();
            if (changed && !silent && typeof onChange === 'function') {
                const item = currentItems[selectedIndex];
                onChange(item.value, item, selectedIndex);
            }
        }

        function scrollToIndex(index, { smooth = true, silent = false } = {}) {
            if (!currentItems.length) return;
            const clamped = clamp(index, 0, currentItems.length - 1);
            const targetTop = clamped * ITEM_HEIGHT;
            emitSelection(clamped, { silent });
            if (smooth && typeof viewport.scrollTo === 'function') {
                viewport.scrollTo({ top: targetTop, behavior: 'smooth' });
            } else {
                viewport.scrollTop = targetTop;
            }
            window.requestAnimationFrame(updateVisualOffsets);
        }

        function renderOptions() {
            viewport.innerHTML = '';

            const topSpacer = document.createElement('div');
            topSpacer.className = 'wheel-spacer';
            topSpacer.setAttribute('aria-hidden', 'true');
            viewport.appendChild(topSpacer);

            currentItems.forEach((item, idx) => {
                const opt = document.createElement('button');
                opt.type = 'button';
                opt.className = 'wheel-option';
                opt.setAttribute('role', 'option');
                opt.dataset.index = String(idx);
                opt.dataset.value = String(item.value);
                opt.dataset.offset = 'far';

                if (item.emoji) {
                    const iconSpan = document.createElement('span');
                    iconSpan.className = 'wheel-option-emoji';
                    iconSpan.textContent = item.emoji;
                    opt.appendChild(iconSpan);
                }

                const labelSpan = document.createElement('span');
                labelSpan.className = 'wheel-option-label';
                labelSpan.textContent = item.label;
                opt.appendChild(labelSpan);

                if (item.sublabel) {
                    const subSpan = document.createElement('span');
                    subSpan.className = 'wheel-option-sub';
                    subSpan.textContent = item.sublabel;
                    opt.appendChild(subSpan);
                }

                opt.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dragMoved) return;
                    const alreadySelected = idx === selectedIndex;
                    scrollToIndex(idx, { smooth: true, silent: false });
                    if (alreadySelected && typeof onCommit === 'function') {
                        onCommit(item.value, item, idx);
                    }
                });

                viewport.appendChild(opt);
            });

            const bottomSpacer = document.createElement('div');
            bottomSpacer.className = 'wheel-spacer';
            bottomSpacer.setAttribute('aria-hidden', 'true');
            viewport.appendChild(bottomSpacer);
        }

        function handleScroll() {
            if (rafId) return;
            rafId = window.requestAnimationFrame(() => {
                rafId = null;
                const nearest = clamp(
                    Math.round(viewport.scrollTop / ITEM_HEIGHT),
                    0,
                    Math.max(0, currentItems.length - 1)
                );
                emitSelection(nearest, { silent: false });
                updateVisualOffsets();

                clearTimeout(settleTimer);
                settleTimer = window.setTimeout(() => {
                    if (isDragging) return;
                    const snapIdx = clamp(
                        Math.round(viewport.scrollTop / ITEM_HEIGHT),
                        0,
                        Math.max(0, currentItems.length - 1)
                    );
                    const exactTop = snapIdx * ITEM_HEIGHT;
                    if (Math.abs(viewport.scrollTop - exactTop) > 1) {
                        viewport.scrollTo({ top: exactTop, behavior: 'smooth' });
                    }
                    emitSelection(snapIdx, { silent: false });
                }, 110);
            });
        }

        viewport.addEventListener('scroll', handleScroll, { passive: true });

        viewport.addEventListener(
            'wheel',
            (e) => {
                if (!currentItems.length) return;
                e.preventDefault();
                e.stopPropagation();
                wheelDeltaAcc += e.deltaY;
                clearTimeout(wheelResetTimer);
                wheelResetTimer = window.setTimeout(() => {
                    wheelDeltaAcc = 0;
                }, 140);

                const threshold = 28;
                if (Math.abs(wheelDeltaAcc) >= threshold) {
                    const step = wheelDeltaAcc > 0 ? 1 : -1;
                    wheelDeltaAcc = 0;
                    scrollToIndex(selectedIndex + step, { smooth: true, silent: false });
                }
            },
            { passive: false }
        );

        viewport.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            isDragging = true;
            dragMoved = false;
            dragStartY = e.clientY;
            dragStartScroll = viewport.scrollTop;
            viewport.classList.add('is-dragging');
        });

        const onPointerMove = (e) => {
            if (!isDragging) return;
            const dy = e.clientY - dragStartY;
            if (Math.abs(dy) > 4) {
                dragMoved = true;
            }
            if (dragMoved) {
                viewport.scrollTop = dragStartScroll - dy;
                updateVisualOffsets();
            }
        };

        const onPointerUp = () => {
            if (!isDragging) return;
            isDragging = false;
            viewport.classList.remove('is-dragging');
            if (dragMoved) {
                const snapIdx = clamp(
                    Math.round(viewport.scrollTop / ITEM_HEIGHT),
                    0,
                    Math.max(0, currentItems.length - 1)
                );
                scrollToIndex(snapIdx, { smooth: true, silent: false });
                window.setTimeout(() => {
                    dragMoved = false;
                }, 40);
            }
        };

        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerUp);

        viewport.addEventListener('keydown', (e) => {
            if (!currentItems.length) return;
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                scrollToIndex(selectedIndex + 1, { smooth: true, silent: false });
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                scrollToIndex(selectedIndex - 1, { smooth: true, silent: false });
            } else if (e.key === 'PageDown') {
                e.preventDefault();
                scrollToIndex(selectedIndex + 4, { smooth: true, silent: false });
            } else if (e.key === 'PageUp') {
                e.preventDefault();
                scrollToIndex(selectedIndex - 4, { smooth: true, silent: false });
            } else if (e.key === 'Home') {
                e.preventDefault();
                scrollToIndex(0, { smooth: true, silent: false });
            } else if (e.key === 'End') {
                e.preventDefault();
                scrollToIndex(currentItems.length - 1, { smooth: true, silent: false });
            } else if (e.key === 'Enter' && typeof onCommit === 'function') {
                e.preventDefault();
                const item = currentItems[selectedIndex];
                if (item) onCommit(item.value, item, selectedIndex);
            }
        });

        renderOptions();
        selectedIndex = findIndexByValue(value);
        viewport.scrollTop = selectedIndex * ITEM_HEIGHT;
        updateVisualOffsets();

        return {
            el: columnEl,
            viewport,
            getValue() {
                return currentItems[selectedIndex]?.value ?? '';
            },
            getSelectedItem() {
                return currentItems[selectedIndex] || null;
            },
            setValue(nextVal, { silent = true, smooth = false } = {}) {
                const idx = findIndexByValue(nextVal);
                scrollToIndex(idx, { smooth, silent });
            },
            setItems(nextItems, nextVal, { silent = true } = {}) {
                currentItems = Array.isArray(nextItems) ? nextItems.slice() : [];
                renderOptions();
                const idx = findIndexByValue(nextVal);
                selectedIndex = idx;
                viewport.scrollTop = idx * ITEM_HEIGHT;
                updateVisualOffsets();
                if (!silent && typeof onChange === 'function' && currentItems[idx]) {
                    onChange(currentItems[idx].value, currentItems[idx], idx);
                }
            },
            syncPosition() {
                viewport.scrollTop = selectedIndex * ITEM_HEIGHT;
                updateVisualOffsets();
            },
            focus() {
                viewport.focus({ preventScroll: true });
            },
            destroy() {
                clearTimeout(settleTimer);
                clearTimeout(wheelResetTimer);
                if (rafId) window.cancelAnimationFrame(rafId);
                window.removeEventListener('pointermove', onPointerMove);
                window.removeEventListener('pointerup', onPointerUp);
                window.removeEventListener('pointercancel', onPointerUp);
            },
        };
    }

    function createWheelGroup(columns) {
        const group = document.createElement('div');
        group.className = 'wheel-group';

        const band = document.createElement('div');
        band.className = 'wheel-selection-band';
        band.setAttribute('aria-hidden', 'true');
        group.appendChild(band);

        const colsWrap = document.createElement('div');
        colsWrap.className = 'wheel-columns';
        columns.forEach((col) => {
            colsWrap.appendChild(col.el);
        });
        group.appendChild(colsWrap);

        return group;
    }

    function positionPopover(popover, anchor, options = {}) {
        if (!popover || !anchor) return;
        const {
            align = 'left',
            margin = 12,
            gap = 8,
            preferTop = false,
        } = options;

        const rect = anchor.getBoundingClientRect();
        const popRect = popover.getBoundingClientRect();
        const popW = popRect.width || 280;
        const popH = popRect.height || 260;

        const vw = window.innerWidth;
        const vh = window.innerHeight;

        let left = rect.left;
        if (align === 'center') {
            left = rect.left + (rect.width - popW) / 2;
        } else if (align === 'right') {
            left = rect.right - popW;
        }
        left = clamp(left, margin, Math.max(margin, vw - popW - margin));

        const spaceBelow = vh - rect.bottom - margin;
        const spaceAbove = rect.top - margin;

        let top;
        if (preferTop && spaceAbove >= popH + gap) {
            top = rect.top - popH - gap;
        } else if (!preferTop && spaceBelow >= popH + gap) {
            top = rect.bottom + gap;
        } else if (spaceAbove > spaceBelow && spaceAbove >= popH + gap) {
            top = rect.top - popH - gap;
        } else {
            top = clamp(
                spaceBelow >= spaceAbove ? rect.bottom + gap : rect.top - popH - gap,
                margin,
                Math.max(margin, vh - popH - margin)
            );
        }

        popover.style.left = `${Math.round(left)}px`;
        popover.style.top = `${Math.round(top)}px`;
    }

    window.CoinFlowWheelPicker = {
        ITEM_HEIGHT,
        createColumn,
        createWheelGroup,
        positionPopover,
    };
})();
