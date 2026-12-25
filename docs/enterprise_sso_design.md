# AgentHub Platform — 企业身份认证与 SSO 接入设计方案（草案 / 待实施）

> **状态**：方案草案（未实施，待确认企业实际 IdP 协议后落地，并在实施后合并回 `architecture_design.md`、`database_schema_design.md`、`api_and_spi_design.md`）。
> **核心原则**：**默认全部关闭（Opt-in）**，不影响本地开发与开箱即用；通过独立开关按需开启；适配企业以 **`staff_id`** 为核心标识、支持 **内网自动免密登录 + 域密码/MFA 降级登录** 的多形态认证体系。

---

## 1. 目标与开关设计

为兼顾本地开发、私有化小团队试用与大型企业内网合规接入，系统提供 **4 个独立开关**（支持环境变量 + 平台管理员控制台配置）：

| 配置开关 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `SSO_OIDC_ENABLED` | `false` | 启用标准 OIDC 登录（支持内网 IdP + Kerberos/IWA 自动静默登录与密码/MFA 登录） |
| `SSO_TRUSTED_HEADER_ENABLED` | `false` | 启用受信任企业网关透传 Header 免密登录（如 PingAccess / IAP / 内部反向代理） |
| `SSO_LDAP_ENABLED` | `false` | 启用直连企业 LDAP / Active Directory（`staff_id` + 域密码 Bind 认证） |
| `LOCAL_LOGIN_ENABLED` | `true` | 是否允许本地邮箱/密码登录；正式强制 SSO 后可设为 `false`，但保留 `platform_admin` Break-Glass 应急登录兜底 |

> **前端动态感知**：登录页打开时请求公开接口 `GET /api/v1/auth/providers`（仅返回启用的登录方式与按钮展示名，绝不返回任何密钥）。当企业开关均为 `false` 时，登录页与当前本地版本完全一致。

---

## 2. 三种企业认证模式（均原生支持 `staff_id`）

### 模式 A：OIDC（OpenID Connect + PKCE，最推荐）
适合对接 **PingFederate、Entra ID (Azure AD)、Okta、ForgeRock、Keycloak、飞书/企微 OIDC** 等企业统一身份平台。
- **自动免密体验**：在公司域控电脑上，AgentHub 将未登录请求重定向至 IdP（可配置 `auto_redirect: true` 实现“打开页面即自动登录”）；公司 IdP 通过 Kerberos/IWA 或现有统一会话静默认证后秒级跳回回调接口，全程无需输入用户名和密码；若会话过期或在非域环境，IdP 自动提示输入 `staff_id` + 密码/MFA。
- **安全链路**：
  1. `GET /api/v1/auth/oidc/{slug}/login`：生成随机 `state` + `PKCE code_verifier` 存入 Redis（TTL 5 分钟），重定向到 IdP。
  2. `GET /api/v1/auth/oidc/{slug}/callback`：校验 `state` → 后端直连 IdP Token Endpoint 换取 `id_token` → 通过 JWKS 公钥验签 → 提取 `sub`、`staff_id`（可配置 Claim 名，如 `preferred_username` / `employee_id`）、`email`、`name`、`groups`。
  3. 执行 JIT 建号与群组映射 → 签发 AgentHub 自己的短效 JWT Access Token + `HttpOnly` Refresh Cookie。

### 模式 B：受信任网关透传 Header（Trusted Header + 可选 LDAP 属性同步）
适合公司统一安全网关（如 **PingAccess、内部认证反向代理、GCP IAP**）挡在 AgentHub 前面统一完成自动免密与 MFA 的场景。
- **认证链路**：
  1. 网关完成企业认证后，在转发给 AgentHub 的 HTTP 请求中注入受信任 Header（如 `X-Staff-Id` / `Remote-User`，以及可选的 `X-User-Email`、`X-User-Groups`）。
  2. AgentHub **强制校验来源可信**（必须满足：来自配置的可信代理 CIDR / 内部 mTLS / 共享签名头校验，防止客户端伪造 Header）。
  3. 提取 `staff_id`；若网关未透传姓名或群组，后端可选通过只读 LDAP 服务账号按 `staff_id` 查询 `displayName`、`mail`、`memberOf`（**只查属性，不验密码**）。
  4. 执行 JIT 建号与群组映射 → 签发平台 JWT + Refresh Cookie，前端用户无感直接进入工作台。

### 模式 C：直连 LDAP / Active Directory（`staff_id` + 域密码兜底）
适合未接入统一 OIDC/网关、仅提供内网 AD/LDAP 目录的环境。
- **认证链路**：
  1. 用户在登录页输入 `staff_id`（如 `43123456`）与公司域密码。
  2. 后端经 `ldaps://`（或 `ldap://` + StartTLS，支持 `SSL_CERT_FILE` 企业自签 CA）先用只读服务账号（`bind_dn` + Vault 加密存储的 `bind_password`）按 `user_filter`（如 `(sAMAccountName={username})` / `(uid={username})` / `(employeeID={username})`）查找用户真实 DN。
  3. 使用该用户 DN + 用户输入的密码执行一次 LDAP Bind 验证密码（**AgentHub 绝不存储用户域密码**）。
  4. 读取 `mail`、`displayName`、`memberOf` 属性 → 执行 JIT 建号与群组映射 → 签发平台 JWT + Refresh Cookie。

---

## 3. JIT 自动建号与群组角色映射

1. **账号唯一标识与关联**：
   - `users` 表优先通过 `(auth_provider, external_subject)`（其中 `external_subject` 存 `staff_id` 或 OIDC `sub`）匹配账号，其次按 `email` 关联已有本地账号。
   - 首次登录且 `jit_enabled = true` 时自动创建 `users` 记录（`password_hash = NULL`）；若 LDAP/IdP 未返回邮箱，则以 `<staff_id>@internal.local` 兜底。
2. **群组 → 租户 & RBAC 角色自动同步（`group_mapping`）**：
   ```json
   {
     "platform_admin_groups": ["CN=AgentHub-Platform-Admins,OU=Groups,DC=corp,DC=internal"],
     "tenant_mappings": [
       { "group": "CN=SRE-Team,OU=Groups,DC=corp,DC=internal", "tenant_slug": "sre", "role": "developer" },
       { "group": "CN=Finance-Admins,OU=Groups,DC=corp,DC=internal", "tenant_slug": "finance", "role": "tenant_admin" }
     ],
     "default_tenant_slug": "default",
     "default_role": "member"
   }
   ```
   - 每次登录时按最新群组列表同步 `is_platform_admin` 与 `tenant_memberships`。
   - **离职自动失效**：员工在企业目录停用后即无法重新登录或刷新，已签发的短效 Access Token 最长 30 分钟内自然过期。
3. **Break-Glass 本地管理员兜底**：
   - 即使关闭普通用户 `LOCAL_LOGIN_ENABLED`，仍保留至少一名 `auth_provider = 'local'` 的 `platform_admin` 应急登录通道（如隐藏入口 `/login?local=1`），避免企业 IdP 故障时全平台锁死。

---

## 4. 数据库 Schema 规划（合并目标：`database_schema_design.md`）

1. **`users` 表扩展**：
   - `auth_provider` 扩展取值：`'local' | 'oidc:<slug>' | 'ldap:<slug>' | 'header:<slug>'`。
   - `external_subject` 存储 `staff_id` / LDAP `objectGUID` / OIDC `sub`，保留 `UNIQUE (auth_provider, external_subject)`。
   - 可选新增 `staff_id VARCHAR(64)` 索引列，便于控制台搜索与审计日志直接展示员工工号。
2. **`identity_providers` 表（替代原预留的 `oidc_providers`）**：
   ```sql
   CREATE TABLE identity_providers (
       id               UUID PRIMARY KEY,
       slug             VARCHAR(64) NOT NULL UNIQUE,   -- 如 'corp-oidc', 'corp-ad', 'ping-gateway'
       provider_type    VARCHAR(16) NOT NULL CHECK (provider_type IN ('oidc', 'ldap', 'trusted_header')),
       display_name     VARCHAR(128) NOT NULL,
       config           JSONB NOT NULL DEFAULT '{}'::jsonb,
       secret_id        UUID REFERENCES secrets(id),   -- 关联全局 Vault Secret（OIDC client_secret / LDAP bind_password / 网关签名密钥）
       group_mapping    JSONB NOT NULL DEFAULT '{}'::jsonb,
       jit_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
       auto_redirect    BOOLEAN NOT NULL DEFAULT FALSE, -- OIDC 模式下是否打开登录页自动跳转免密登录
       enabled          BOOLEAN NOT NULL DEFAULT FALSE,
       created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
       updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   ```

---

## 5. API 契约规划（合并目标：`api_and_spi_design.md`）

| Method | Endpoint | 说明 | 权限要求 |
| :--- | :--- | :--- | :--- |
| `GET` | `/auth/providers` | 返回已启用的登录方式（`local_enabled`、`auto_redirect_provider`、启用的 OIDC/LDAP/Header 列表展示名，不含密钥） | Public |
| `POST` | `/auth/ldap/login` | 使用 `staff_id` + 域密码走 LDAP Bind 认证，签发平台 JWT 与 Refresh Cookie | Public（需开启 `SSO_LDAP_ENABLED`） |
| `POST` | `/auth/header/login` | 校验受信任网关透传的 `staff_id` Header，直接签发平台 JWT 与 Refresh Cookie（前端自动静默调用） | Trusted Proxy（需开启 `SSO_TRUSTED_HEADER_ENABLED`） |
| `GET` | `/auth/oidc/{slug}/login` | 发起 OIDC Authorization Code + PKCE 重定向 | Public（需开启 `SSO_OIDC_ENABLED`） |
| `GET` | `/auth/oidc/{slug}/callback` | 校验 `state` 与 `id_token`（JWKS），签发平台 JWT 与 Refresh Cookie 并跳回前端 | Public（需开启 `SSO_OIDC_ENABLED`） |
| `GET/POST/PATCH/DELETE` | `/identity-providers` | 管理企业身份提供方配置、启停开关、群组映射规则 | `platform_admin` |
| `POST` | `/identity-providers/{id}/test` | 测试 LDAP Bind / OIDC Discovery 连通性 | `platform_admin` |

---

## 6. 落地前需向公司 IAM / IT 确认的清单

实施前确认以下信息即可直接按需编码落地：
1. **优先协议**：公司是否提供 **OIDC**（或 **PingAccess / 网关透传 Header**），还是仅提供 **AD/LDAP**？
2. **若是 OIDC**：`issuer_url`、`client_id`、`client_secret`、回调白名单 URL、`staff_id` 与 `groups` 对应的 Token Claim 名。
3. **若是受信任网关 Header**：透传 `staff_id` 的 Header 名、代理来源校验方式（可信内网 CIDR 或签名验证方式）。
4. **若是 LDAP**：`ldaps://` 地址与端口、企业根 CA 证书、`base_dn`、只读服务账号 `bind_dn` + 密码、`staff_id` 对应的属性名（如 `sAMAccountName` / `uid` / `employeeID`）以及群组属性名（通常为 `memberOf`）。
