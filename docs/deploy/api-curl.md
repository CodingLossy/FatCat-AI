# 用 curl / PowerShell 调用 API(不开 Web UI)

English version: [api-curl.en.md](api-curl.en.md)。

> 从 README 原样移来。

所有功能都在版本化的 `/api/v1` 里,OpenAPI 文档在 `/api/v1/openapi.json`(需要鉴权)。下面的例子先用密码初始化,再换成个人访问令牌,之后的请求都带 `Authorization: Bearer`,不需要 CSRF 令牌。

```bash
API=http://127.0.0.1:8787/api/v1

# 初始化主人账户(本机直连不需要设置码);会话 Cookie 存进 jar.txt
curl -s -c jar.txt -X POST $API/auth/setup -H 'content-type: application/json' \
  -d '{"username":"owner","password":"correct horse battery staple"}' > setup.json
CSRF=$(sed -E 's/.*"csrfToken":"([^"]+)".*/\1/' setup.json)

# 换取个人访问令牌(明文只返回这一次)
TOKEN=$(curl -s -b jar.txt -X POST $API/tokens -H "x-csrf-token: $CSRF" -H 'content-type: application/json' \
  -d '{"name":"curl"}' | sed -E 's/.*"token":"([^"]+)".*/\1/')
AUTH="authorization: Bearer $TOKEN"

# 添加模型配置档;返回的 keyStatus 为 present 表示服务器读到了密钥
curl -s -X POST $API/models -H "$AUTH" -H 'content-type: application/json' \
  -d '{"label":"deepseek","kind":"openai-compatible","baseURL":"https://api.deepseek.com/v1","apiKeyRef":"env:DEEPSEEK_API_KEY","model":"deepseek-flash","purpose":["chat","cheap"]}'

# 新建会话并发送消息;-N 让回复按 SSE 事件流式输出
SID=$(curl -s -X POST $API/sessions -H "$AUTH" -H 'content-type: application/json' -d '{}' \
  | sed -E 's/.*"id":"([^"]+)".*/\1/')
curl -N -X POST $API/sessions/$SID/messages -H "$AUTH" -H 'content-type: application/json' \
  -d '{"text":"记住:我住在杭州"}'
```

当事件流里出现 `approval-required`(例如模型想调用 `memory.save` 写入记忆),运行会暂停,等你在另一个终端里批准或拒绝:

```bash
curl -s -X POST $API/approvals/<callId> -H "$AUTH" -H 'content-type: application/json' -d '{"decision":"approve"}'
```

断线后可以续看同一次运行:`curl -N $API/runs/<runId>/events -H "$AUTH" -H 'last-event-id: 0'`。

Windows PowerShell 中的同一流程(流式部分用系统自带的 `curl.exe`):

```powershell
$api = 'http://127.0.0.1:8787/api/v1'
$s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$setup = Invoke-RestMethod -Method Post "$api/auth/setup" -WebSession $s -ContentType 'application/json' `
    -Body '{"username":"owner","password":"correct horse battery staple"}'
$tok = Invoke-RestMethod -Method Post "$api/tokens" -WebSession $s -Headers @{ 'X-CSRF-Token' = $setup.csrfToken } `
    -ContentType 'application/json' -Body '{"name":"powershell"}'
$h = @{ Authorization = "Bearer $($tok.token)" }
Invoke-RestMethod -Method Post "$api/models" -Headers $h -ContentType 'application/json' -Body (@{
    label = 'deepseek'; kind = 'openai-compatible'; baseURL = 'https://api.deepseek.com/v1'
    apiKeyRef = 'env:DEEPSEEK_API_KEY'; model = 'deepseek-flash'; purpose = @('chat', 'cheap')
} | ConvertTo-Json)
$sid = (Invoke-RestMethod -Method Post "$api/sessions" -Headers $h -ContentType 'application/json' -Body '{}').id
'{"text":"Hello"}' | curl.exe -N -X POST "$api/sessions/$sid/messages" -H "Authorization: Bearer $($tok.token)" `
    -H 'content-type: application/json' --data-binary '@-'
```
