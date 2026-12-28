## 中文

### 修复
- 修复开启 TUN / Fake-IP 代理模式（`198.18.0.0/15`、`2001:2::/48` 等）时，直连 HTTPS 域名解析结果被误判为私有地址导致大批站点提示「站点不可用」的问题。
- 修复在同时启用代理与自定义 DNS 时，连接目标地址未透传代理隧道的问题。

### 插件更新
- 笔趣小说 0.0.2：固定使用桌面端请求头访问原站，修复移动 User-Agent 被 301 重定向至手机版导致列表与详情解析失败的问题。

## English

### Fixes
- Fixed TUN / Fake-IP VPN setups (`198.18.0.0/15`, `2001:2::/48`, etc.) misclassifying direct HTTPS domain resolutions as private addresses and marking sources unavailable.
- Fixed resolved IP connections bypassing configured HTTP proxies when custom DNS is active.

### Plugin updates
- Biqu100 0.0.2: Send a desktop User-Agent so requests are not redirected to the mobile site layout and fail parsing.
