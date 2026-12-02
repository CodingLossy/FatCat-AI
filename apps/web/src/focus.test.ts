// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 焦点工具(ADR 0055 第 3 节):审批快捷键、模态对话框里 Tab 循环。浏览器里的完整流程见 e2e/a11y-keyboard.e2e.ts。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusFirstInvalid, isApprovalShortcut, trapTab } from './focus.js';

const key = (code: string, mods: Partial<Record<'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey', boolean>> = {}) => ({
    code,
    altKey: false,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    ...mods,
});

describe('isApprovalShortcut', () => {
    it('只认 Alt+Shift+A', () => {
        expect(isApprovalShortcut(key('KeyA', { altKey: true, shiftKey: true }))).toBe(true);
        expect(isApprovalShortcut(key('KeyA'))).toBe(false);
        expect(isApprovalShortcut(key('KeyA', { altKey: true }))).toBe(false);
        expect(isApprovalShortcut(key('KeyA', { altKey: true, shiftKey: true, ctrlKey: true }))).toBe(false);
        expect(isApprovalShortcut(key('KeyB', { altKey: true, shiftKey: true }))).toBe(false);
    });
});

/** 只有 trapTab 用到的那点 DOM:三个可聚焦元素的对话框。 */
function fakeDialog() {
    let active: unknown = null;
    const make = (name: string) => {
        const el = {
            name,
            tabIndex: 0,
            closest: () => null,
            getClientRects: () => [{}],
            focus: vi.fn(() => (active = el)),
        };
        return el;
    };
    const items = [make('first'), make('middle'), make('last')];
    const root = {
        querySelectorAll: () => items,
        contains: (el: unknown) => el === root || items.includes(el as (typeof items)[number]),
        focus: vi.fn(() => (active = root)),
    };
    vi.stubGlobal('document', {
        get activeElement() {
            return active;
        },
    });
    return { root: root as unknown as HTMLElement, items, setActive: (el: unknown) => (active = el) };
}

const tab = (shiftKey = false) => ({ key: 'Tab', shiftKey, preventDefault: vi.fn() });

describe('trapTab', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('在最后一个元素上按 Tab 回到第一个', () => {
        const { root, items, setActive } = fakeDialog();
        setActive(items[2]);
        const event = tab();
        expect(trapTab(root, event)).toBe(true);
        expect(event.preventDefault).toHaveBeenCalled();
        expect(items[0]!.focus).toHaveBeenCalled();
    });

    it('在第一个元素上按 Shift+Tab 到最后一个', () => {
        const { root, items, setActive } = fakeDialog();
        setActive(items[0]);
        expect(trapTab(root, tab(true))).toBe(true);
        expect(items[2]!.focus).toHaveBeenCalled();
    });

    it('中间的元素交给浏览器正常移动', () => {
        const { root, items, setActive } = fakeDialog();
        setActive(items[1]);
        const event = tab();
        expect(trapTab(root, event)).toBe(false);
        expect(event.preventDefault).not.toHaveBeenCalled();
    });

    it('焦点在对话框外时拉回第一个;别的键不管', () => {
        const { root, items, setActive } = fakeDialog();
        setActive({ outside: true });
        expect(trapTab(root, tab())).toBe(true);
        expect(items[0]!.focus).toHaveBeenCalled();
        expect(trapTab(root, { key: 'Enter', shiftKey: false, preventDefault: vi.fn() })).toBe(false);
    });
});

describe('focusFirstInvalid', () => {
    it('聚焦第一个 aria-invalid 的字段;没有时返回 false', () => {
        const field = { focus: vi.fn() };
        const selectors: string[] = [];
        const root = {
            querySelector: (sel: string) => {
                selectors.push(sel);
                return field;
            },
        } as unknown as ParentNode;
        expect(focusFirstInvalid(root)).toBe(true);
        expect(field.focus).toHaveBeenCalled();
        expect(selectors[0]).toContain('[aria-invalid="true"]');
        expect(focusFirstInvalid({ querySelector: () => null } as unknown as ParentNode)).toBe(false);
        expect(focusFirstInvalid(null)).toBe(false);
    });
});
