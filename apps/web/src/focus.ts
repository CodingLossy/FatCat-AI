// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 对话框与弹出层的焦点管理(ADR 0055 第 3 节):打开时焦点移进去,模态时 Tab 不跑出去,
// Esc 关闭,关闭后焦点回到打开它的元素。
import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';

const FOCUSABLE = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

/** root 里能用 Tab 走到的元素,按文档顺序。 */
export function tabbables(root: HTMLElement): HTMLElement[] {
    return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (el) => el.tabIndex >= 0 && !el.closest('[hidden], [inert]') && el.getClientRects().length > 0,
    );
}

/** 模态时把 Tab / Shift+Tab 留在 root 里;返回是否处理了这次按键。 */
export function trapTab(root: HTMLElement, event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>): boolean {
    if (event.key !== 'Tab') return false;
    const items = tabbables(root);
    const active = document.activeElement as HTMLElement | null;
    if (items.length === 0) {
        event.preventDefault();
        root.focus();
        return true;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const inside = active !== null && root.contains(active);
    if (event.shiftKey && (!inside || active === first || active === root)) {
        event.preventDefault();
        last.focus();
        return true;
    }
    if (!event.shiftKey && (!inside || active === last)) {
        event.preventDefault();
        first.focus();
        return true;
    }
    return false;
}

export interface DialogFocusOptions {
    /** Esc 时调用;不给就不处理 Esc。 */
    onClose?: () => void;
    /** 模态:Tab 不跑出对话框。 */
    modal?: boolean;
    /** 打开时先聚焦的元素;不给就聚焦第一个可聚焦元素,再没有就聚焦对话框本身。 */
    initial?: RefObject<HTMLElement | null>;
}

/**
 * 对话框挂载时调用(open 为 true 时渲染 ref 指向的元素)。
 * 打开时记住当前焦点并把焦点移进去;关闭(open 变 false 或卸载)时把焦点还回去。
 */
export function useDialogFocus(
    ref: RefObject<HTMLElement | null>,
    open: boolean,
    { onClose, modal = false, initial }: DialogFocusOptions = {},
): void {
    const closeRef = useRef(onClose);
    useEffect(() => {
        closeRef.current = onClose;
    });

    useLayoutEffect(() => {
        if (!open) return;
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const root = ref.current;
        if (root && !root.contains(document.activeElement)) {
            const target = initial?.current ?? (root ? tabbables(root)[0] : undefined) ?? root;
            if (target === root && !root.hasAttribute('tabindex')) root.tabIndex = -1;
            target.focus();
        }
        return () => {
            // 焦点还在对话框里(或已经掉回 body)时才还回去,不抢用户自己移走的焦点
            const now = document.activeElement;
            const lost = now === null || now === document.body || (root !== null && root.contains(now));
            if (lost && previous?.isConnected) previous.focus();
        };
        // 只在打开 / 关闭时执行
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    useEffect(() => {
        const root = ref.current;
        if (!open || !root) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && closeRef.current && !event.defaultPrevented) {
                event.preventDefault();
                event.stopPropagation();
                closeRef.current();
                return;
            }
            if (modal) trapTab(root, event);
        };
        root.addEventListener('keydown', onKey);
        return () => root.removeEventListener('keydown', onKey);
    }, [open, modal, ref]);
}

/**
 * 表单提交失败后把焦点移到第一个出错的字段(`aria-invalid="true"`,ADR 0055 第 4 节);
 * 字段用 `aria-describedby` 连着错误说明,屏幕阅读器聚焦时会一起读出。找到返回 true。
 */
export function focusFirstInvalid(root: ParentNode | null): boolean {
    const field = root?.querySelector<HTMLElement>('[aria-invalid="true"]:not([disabled])');
    if (!field) return false;
    field.focus();
    return true;
}

/** error 从无到有(或换了内容)时调用 focusFirstInvalid。 */
export function useFocusInvalid(ref: RefObject<HTMLElement | null>, error: string | null): void {
    useEffect(() => {
        if (error) focusFirstInvalid(ref.current);
    }, [error, ref]);
}

/** 跳到第一张待处理审批卡片的快捷键(Alt+Shift+A;不占用屏幕阅读器常用的单字母键)。 */
export function isApprovalShortcut(event: Pick<KeyboardEvent, 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'code'>) {
    return event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyA';
}

/**
 * 把焦点移到第一张待处理审批卡片的「批准」按钮:先找当前会话(main 里)的,再找其他会话的;
 * 其他会话的审批收起时,聚焦展开它的按钮。找到返回 true。
 */
export function focusFirstApproval(doc: Document = document): boolean {
    const target =
        doc.querySelector<HTMLElement>('#main [data-approval-actions] button:not([disabled])') ??
        doc.querySelector<HTMLElement>('[data-approval-actions] button:not([disabled])') ??
        doc.querySelector<HTMLElement>('[data-approval-review]');
    if (!target) return false;
    target.scrollIntoView({ block: 'center' });
    target.focus();
    return true;
}
