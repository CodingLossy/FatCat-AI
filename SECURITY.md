# 安全策略 / Security Policy

## 报告漏洞 / Reporting a Vulnerability

请通过 **GitHub 私密漏洞报告**(Security Advisories)报告安全漏洞,这是唯一的主渠道:
<https://github.com/CodingLossy/FatCat-AI/security/advisories/new>

请**不要**在公开的 Issue、Pull Request 或讨论区报告安全漏洞。只有在无法使用 GitHub 时,才发邮件到
**x19169738916@163.com**,标题以「[FatCat-AI Security]」开头。

Please report security vulnerabilities through **GitHub private vulnerability reporting** (Security Advisories), which
is the only primary channel: <https://github.com/CodingLossy/FatCat-AI/security/advisories/new>

Do **not** report security vulnerabilities in public issues, pull requests or discussions. Only if you cannot use
GitHub, email **x19169738916@163.com** with a subject starting with "[FatCat-AI Security]".

### 报告里请写明 / What to include

- 受影响的版本 / Affected version(s)
- 部署方式:Docker、桌面应用或源码 / How it is deployed: Docker, desktop app or from source
- 复现步骤 / Steps to reproduce
- 影响范围 / Impact
- 修复建议(可选)/ A suggested fix (optional)

### 响应 / Response

我们会在 5 个工作日内确认收到。修复随新版本发布,并在对应的 Advisory 中公开;报告者愿意的话,会在其中署名致谢。

We acknowledge reports within 5 business days. Fixes ship in a new release and are disclosed in the matching
advisory, crediting the reporter if they wish.

## 支持的版本 / Supported Versions

只有最新的正式版本接收安全修复。Only the latest official release receives security fixes.

| 版本 / Version                                   | 支持 / Supported |
| ------------------------------------------------ | ---------------- |
| 1.1.x                                            | ✅               |
| 1.0.x                                            | ❌               |
| < 1.0(未发布的开发版本 / unreleased development) | ❌               |

## 范围外 / Out of Scope

- 用户自己配置的模型端点、邮箱、渠道或第三方插件本身的漏洞。
  Vulnerabilities in model endpoints, mailboxes, channels or third-party plugins that you configure yourself.
- 没有按部署指南暴露到公网(没有反向代理 + HTTPS)造成的问题。
  Problems caused by exposing the server to the internet without following the deployment guide (no reverse proxy
  with HTTPS).

Copyright (C) 2026 尹绪柏 (Theodore Yin)
