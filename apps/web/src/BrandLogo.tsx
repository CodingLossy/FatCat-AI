// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

/**
 * FatCat-AI 品牌几何徽标（方案 E1：双耳 F 与翘尾）：24x24 视口，纯单色 currentColor。
 * 独立于 packages/ui 单线描边图标库（icons.ts 约束所有 UI 图标无 fill）。
 */
export function BrandLogo({
    size = 24,
    className = 'icon',
    label,
}: {
    size?: number;
    className?: string;
    label?: string;
}) {
    return (
        <svg
            className={className}
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            width={size}
            height={size}
            fill="currentColor"
            role={label ? 'img' : undefined}
            aria-label={label}
            aria-hidden={label ? undefined : true}
            focusable="false"
        >
            <path d="M4.2 3.2L7.7 6.2H10.7L14.2 3.2L15.5 6.2H19.4L17.8 8.8H7.5V11.5H14.6L13.2 13.9H7.5V20.2H4.8C4.4 20.2 4.2 19.9 4.2 19.5V3.2Z" />
            <path d="M19.8 10.2L17.1 11.7V15.1C17.1 16.8 15.8 17.8 14 17.8H10.2L11.6 20.4H14.2C17.6 20.4 19.8 18.2 19.8 14.8V10.2Z" />
        </svg>
    );
}
