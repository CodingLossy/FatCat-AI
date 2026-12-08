// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 渠道框架(ADR 0022):适配器接口、IM 指令、富文本降级与切段、限流与退避。
// 绑定、会话与审批的编排在子路径 `@fatcat-ai/channels/hub`(ADR 0050),根入口不依赖存储与运行管理。
export * from './types.js';
export * from './commands.js';
export * from './format.js';
export * from './limits.js';
export * from './ilink.js';
export * from './wechat.js';
export * from './qq.js';
export * from './telegram.js';
