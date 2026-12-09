// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 浏览器面板的页面快照与动作(ADR 0046 第 22 节)。壳用平台接口在面板页面里执行这段固定脚本,直接拿回返回值;
// 页面看不到、也调不到这个通道。脚本运行在页面的环境里,结果按不可信数据处理(界面与核心都会再校验)。
// 不读任何字段的值;只在本人批准之后、快照 id 仍然一致时才点击 / 填写 / 提交。
// 用法:壳把文件末尾的请求占位符换成 JSON 参数:{"op":"snapshot"} 或 {"op":"act","snapshotId","target","action","value"}。
(function (request) {
    'use strict';
    var MAX_ELEMENTS = 800;
    var MAX_TEXT = 24000;
    var SENSITIVE_TYPES = ['password', 'file', 'hidden'];
    var SENSITIVE_AUTOCOMPLETE = /^(cc-|one-time-code$|current-password$|new-password$)/;
    var SENSITIVE_NAME = /password|passcode|passwd|密码|验证码|cvv|cvc|card.?number|银行卡|安全码|\bpin\b/i;
    var TEXT_TYPES = [
        '',
        'text',
        'search',
        'email',
        'tel',
        'url',
        'number',
        'date',
        'time',
        'datetime-local',
        'month',
        'week',
    ];

    function clip(s, n) {
        s = String(s == null ? '' : s)
            .replace(/\s+/g, ' ')
            .trim();
        return s.length > n ? s.slice(0, n) : s;
    }
    function pathOnly(href) {
        try {
            var u = new URL(href, location.href);
            return clip(u.origin + u.pathname, 300);
        } catch (e) {
            return '';
        }
    }
    function hidden(el) {
        if (el.closest('[aria-hidden="true"],[inert]')) return true;
        var style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.05) return true;
        var r = el.getBoundingClientRect();
        return r.width === 0 || r.height === 0;
    }
    function roleOf(el) {
        var tag = el.tagName.toLowerCase();
        var type = (el.getAttribute('type') || '').toLowerCase();
        var aria = (el.getAttribute('role') || '').toLowerCase();
        if (tag === 'a') return 'link';
        if (tag === 'button') return 'button';
        if (tag === 'select') return 'combobox';
        if (tag === 'textarea') return 'textbox';
        if (tag === 'input') {
            if (type === 'checkbox') return 'checkbox';
            if (type === 'radio') return 'radio';
            if (['submit', 'button', 'reset', 'image'].indexOf(type) >= 0) return 'button';
            return 'textbox';
        }
        if (['button', 'link', 'checkbox', 'radio', 'combobox', 'textbox'].indexOf(aria) >= 0) return aria;
        return 'other';
    }
    function nameOf(el) {
        var label = el.getAttribute('aria-label');
        if (!label && el.labels && el.labels.length) label = el.labels[0].innerText;
        if (!label) {
            var tag = el.tagName.toLowerCase();
            var type = (el.getAttribute('type') || '').toLowerCase();
            // 按钮形状的 input 的 value 是按钮文字,不是用户填的内容
            if (tag === 'input' && ['submit', 'button', 'reset'].indexOf(type) >= 0) label = el.getAttribute('value');
            else if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') label = el.innerText;
        }
        if (!label) label = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt');
        if (!label) label = el.getAttribute('name') || '';
        return clip(label, 200);
    }
    function isSensitive(el) {
        var type = (el.getAttribute('type') || '').toLowerCase();
        var auto = (el.getAttribute('autocomplete') || '').toLowerCase();
        if (el.tagName.toLowerCase() === 'input' && SENSITIVE_TYPES.indexOf(type) >= 0) return true;
        if (SENSITIVE_AUTOCOMPLETE.test(auto)) return true;
        var words = [nameOf(el), el.getAttribute('name') || '', el.getAttribute('id') || ''].join(' ');
        return SENSITIVE_NAME.test(words);
    }
    function submits(el) {
        var tag = el.tagName.toLowerCase();
        var type = (el.getAttribute('type') || '').toLowerCase();
        if (!el.form) return false;
        if (tag === 'button') return type === '' || type === 'submit';
        return tag === 'input' && (type === 'submit' || type === 'image');
    }
    function formOf(el) {
        var form = el.form || (el.tagName.toLowerCase() === 'form' ? el : null);
        if (!form) return undefined;
        var fields = [];
        for (var i = 0; i < form.elements.length && fields.length < 50; i++) {
            var f = form.elements[i];
            var n = f.getAttribute('name') || f.getAttribute('id');
            if (n && fields.indexOf(n) < 0) fields.push(clip(n, 100));
        }
        return {
            action: pathOnly(form.getAttribute('action') || location.href),
            method: clip((form.getAttribute('method') || 'get').toLowerCase(), 10),
            fields: fields,
        };
    }
    function fnv(s, seed) {
        var h = seed >>> 0;
        for (var i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 16777619) >>> 0;
        }
        return ('0000000' + h.toString(16)).slice(-8);
    }

    var SELECTOR =
        'a[href],button,input,select,textarea,[role=button],[role=link],[role=checkbox],[role=radio],[role=combobox],[role=textbox]';

    function collect() {
        var nodes = [];
        var elements = [];
        var all = document.querySelectorAll(SELECTOR);
        var vw = window.innerWidth;
        var vh = window.innerHeight;
        for (var i = 0; i < all.length && elements.length < MAX_ELEMENTS; i++) {
            var el = all[i];
            if ((el.getAttribute('type') || '').toLowerCase() === 'hidden') continue;
            if (el.disabled || hidden(el)) continue;
            var r = el.getBoundingClientRect();
            var item = {
                ref: 'e' + (elements.length + 1),
                role: roleOf(el),
                name: nameOf(el),
                sensitive: isSensitive(el),
                offscreen: r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw,
                submits: submits(el),
            };
            var tag = el.tagName.toLowerCase();
            if (tag === 'input') item.inputType = clip((el.getAttribute('type') || 'text').toLowerCase(), 30);
            var auto = el.getAttribute('autocomplete');
            if (auto) item.autocomplete = clip(auto, 60);
            var href = tag === 'a' ? pathOnly(el.getAttribute('href')) : '';
            if (href) item.href = href;
            var form = formOf(el);
            if (form) item.form = form;
            nodes.push(el);
            elements.push(item);
        }
        var shape =
            location.href +
            '\n' +
            elements
                .map(function (e) {
                    return [e.ref, e.role, e.name, e.inputType || '', e.form ? e.form.action : ''].join('\t');
                })
                .join('\n');
        return { nodes: nodes, elements: elements, id: fnv(shape, 2166136261) + fnv(shape, 84696351) };
    }

    function snapshot() {
        var page = collect();
        var text = document.body ? document.body.innerText || '' : '';
        var truncated = text.length > MAX_TEXT || page.nodes.length >= MAX_ELEMENTS;
        return {
            snapshotId: page.id,
            url: location.href.slice(0, 2048),
            title: clip(document.title, 300),
            elements: page.elements,
            text: text.slice(0, MAX_TEXT),
            truncated: truncated,
        };
    }

    // 用原型上的 setter 写值,框架页面(React 等)才会看到变化
    function setValue(el, value) {
        var proto =
            el.tagName.toLowerCase() === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        var setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        setter.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function act(args) {
        var page = collect();
        if (page.id !== args.snapshotId) return { error: 'stale_snapshot' };
        var index = Number(String(args.target).slice(1)) - 1;
        var el = page.nodes[index];
        var item = page.elements[index];
        if (!el || !item) return { error: 'stale_snapshot' };
        if (item.sensitive) return { error: 'refused' };
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        if (args.action === 'click') {
            el.click();
            return { ok: true };
        }
        if (args.action === 'fill') {
            var tag = el.tagName.toLowerCase();
            var value = String(args.value == null ? '' : args.value);
            if (tag === 'select') {
                var match = -1;
                for (var i = 0; i < el.options.length; i++) {
                    if (el.options[i].value === value || clip(el.options[i].text, 200) === value) {
                        match = i;
                        break;
                    }
                }
                if (match < 0) return { error: 'refused' };
                el.selectedIndex = match;
                el.dispatchEvent(new Event('change', { bubbles: true }));
                return { ok: true };
            }
            var type = (el.getAttribute('type') || '').toLowerCase();
            if (tag === 'textarea' || (tag === 'input' && TEXT_TYPES.indexOf(type) >= 0)) {
                el.focus();
                setValue(el, value);
                return { ok: true };
            }
            return { error: 'refused' };
        }
        if (args.action === 'submit') {
            var form = el.form || el.closest('form');
            if (!form) return { error: 'refused' };
            if (typeof form.requestSubmit === 'function') form.requestSubmit(submits(el) ? el : undefined);
            else form.submit();
            return { ok: true };
        }
        return { error: 'refused' };
    }

    try {
        return request.op === 'snapshot' ? snapshot() : act(request);
    } catch (e) {
        return { error: 'failed' };
    }
})(__FATCAT_REQUEST__);
