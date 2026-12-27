# Eucli Box Release Workflows

Layer-2 isolated domain release repository (`eucli-projects/eucli-box-release-workflows`) for the **Eucli Box** ecosystem.

Supports building, verifying, and publishing all three Eucli Box artifact kinds:

| `kind` | Source Directory | Archive Name |
| --- | --- | --- |
| `tool` | `tools/<id>` | `tool-<id>_<version>_windows-x64.zip` |
| `plugin` | `system-plugins/<id>` | `plugin-<id>_<version>_windows-x64.zip` |
| `provider-plugin` | `provider-plugins/<id>` | `provider-plugin-<id>_<version>_windows-x64.zip` |

## 3-Layer Architecture / 三层拼接架构

```text
Layer 3 (Caller Artifact Repo)      -- AI tools / system plugins / provider plugins
   │  uses: eucli-projects/eucli-box-release-workflows/.github/workflows/release-box-artifact.yml@main
   ▼
Layer 2 (This Repo: Domain Engine)  -- Box manifest rules, toolpack/config guards, overlay staging
   │  dynamically loads lib/index.mjs via --core / RELEASE_CORE_DIR
   ▼
Layer 1 (eucli-projects/release-workflows) -- Pure universal GitHub Release, ZIP, SemVer & index primitives
```

- **Zero runtime dependencies**: Pure Node.js (`>= 20.0.0`, ESM).
- **Zero single-artifact hardcoding**: All extra build/bundled assets are driven by declarative contracts (`prepare_assets_script`, `--overlay-dir`, `config.json`, `toolpack.json`).
- **Central index**: Publishes `aggregate-history` snapshots (`artifacts`, `scopeFields: { kind }`, `versions`) to `eucli-projects/eucli-box-series-release` (`release-catalog/index.json`). `dataVersion` is preserved in `release-product.json` and intentionally omitted from `IndexVersion` entries.

## Cloud `workflow_call` Usage / 云端复用工作流

```yaml
jobs:
  release:
    uses: eucli-projects/eucli-box-release-workflows/.github/workflows/release-box-artifact.yml@main
    with:
      kind: tool # tool | plugin | provider-plugin
      artifact_id: demo_tool
      prepare_assets_script: .dev-tools/prepare-assets.mjs # optional
      setup_rust: false # optional: set true if prepare_assets_script builds Rust helpers
      dry_run: false
      force: false
      domain_ref: main
      core_ref: main
    secrets:
      INDEX_REPO_TOKEN: ${{ secrets.INDEX_REPO_TOKEN }}
```

## Declarative Asset Contract (`--overlay-dir` & `toolpack.json`) / 声明式资产契约

1. **Asset preparation (`prepare_assets_script` -> `--overlay-dir`)**:
   - When `prepare_assets_script` is provided, the workflow invokes:
     `node <script> --id <artifact_id> --out-dir <RUNNER_TEMP>/prepared-overlay --cache-dir <RUNNER_TEMP>/box-asset-cache`
   - Any files emitted into `--out-dir` are merged directly into the package staging root via `--overlay-dir` (symlinks are rejected).
   - `--providers-dir <dir>` is also supported for directly merging into `staging/providers`.

2. **Bundled provider guard (`tools/<id>/config.json`)**:
   - Every provider with `mode === "bundled"` and `enabled !== false` has all `windows/amd64` executable paths verified as non-empty files in staging and inside the final ZIP.

3. **Declarative asset-root guard (`tools/<id>/toolpack.json`)**:
   - When `tools/<id>/toolpack.json` exists, every entry in `assetRoots` with `"requiredInPackage": true` must define safe relative `target` and `requiredFile` paths:

   ```json
   {
     "assetRoots": [
       {
         "target": "helper",
         "requiredFile": "demo-helper.exe",
         "requiredInPackage": true
       }
     ]
   }
   ```

   - The engine fails fast if `<stagingDir>/<target>/<requiredFile>` is missing or empty, and verifies `<target>/<requiredFile>` inside the final ZIP archive.

## Local CLI Usage / 本地命令行用法

```bash
node bin/box-release.mjs \
  --core ../release-workflows \
  --repo /path/to/artifact-repo \
  --kind tool \
  --id demo_tool \
  --overlay-dir /path/to/prepared-overlay \
  --dry-run \
  --json
```

If `--core` is omitted, the loader resolves `RELEASE_CORE_DIR`, then falls back to sibling `../release-workflows`.

## Running Tests & Unified Verification / 运行测试与统一验证

- **Node 单元测试**：

```bash
RELEASE_CORE_DIR=../release-workflows npm test
```

- **快速本地全检（静态门禁 + 元自检 + Node 与底座单测）**：

```bash
go -C .dev-tools run ./cmd/run-actions --root .. verify-fast
```

- **离线全量验收（含隔离、造数、可复现构建、基准与占位检查）**：

```bash
go -C .dev-tools run ./cmd/run-actions --root .. verify-all-local
```

> 仓库统一动作清单见 `eucli-run.json`（支持 `eucli-run verify-fast` / `eucli-run verify-all` 跨仓调度）。

## 开发与验证工具总目录（[开发工具总索引](.dev-tools/README.md)）

### 底座支撑与编排工具

| 模块 / 工具 | 干嘛的 | 什么时候翻阅 |
| --- | --- | --- |
| [共享支撑底座 (`common/`)](.dev-tools/common/README.md) | 零依赖公共支撑：自隔离会话、进程树回收、哨兵目录、零污染守卫、造数引擎、CI 路由与预览原语 | 扩展新验证原子、接入业务造数主题或编写隔离实机工具时 |
| [跨平台动作执行器 (`run-actions`)](.dev-tools/cmd/run-actions/README.md) | 读取 `eucli-run.json` 顺序编排薄封装动作，防循环依赖并跨平台透传退出码 | 维护组合验证入口或排查动作串行调度时 |
| [云端 CI 路由器 (`ci-route`)](.dev-tools/cmd/ci-route/README.md) | 将 `verify-all` / `verify-instances` 默认路由到 GitHub Actions 云端 CI 并保留 `*-local` 兜底 | 调整云端验证路由、排查未推送拦截或离线兜底时 |
| [测试数据生成器 (`eucli-testdata`)](.dev-tools/cmd/eucli-testdata/README.md) | 测试数据即代码：必备基底 + 主题原子 + 预设 + 冻结故障样本，外部目录注入与安全回收 | 生成确定性隔离数据、扩展业务主题或排查目标目录守卫时 |

### 独立验证原子

| 验证原子 | 干嘛的 | 覆盖边界 |
| --- | --- | --- |
| [静态文档体检 (`verify-doc-check`)](.dev-tools/cmd/verify-doc-check/README.md) | 封装无状态 `edm` 执行严格文档与一跳直达门禁 | 死链、野文档、一跳深度超限、依赖锚点与临时目录双项负向反证 |
| [静态密钥扫描 (`verify-secret-scan`)](.dev-tools/cmd/verify-secret-scan/README.md) | 封装 `gitleaks` 执行工作区/暂存区/全量历史脱敏扫描 | `.gitleaks.toml` 官方规则继承校验与运行时合成陷阱负向反证 |
| [静态代码检查 (`verify-static-lint`)](.dev-tools/cmd/verify-static-lint/README.md) | 统一执行 `gofmt`、`go vet` 与 `golangci-lint`（含配置核验与串行锁保护） | `.dev-tools` Go 模块的编译/类型/广义 Lint 规则门禁 |
| [单一事实源基线 (`verify-ssot`)](.dev-tools/cmd/verify-ssot/README.md) | 通用基线 + 模板提示：自动核对现存根清单版本一致性并输出五类单一事实源核查方向 | 多清单版本漂移/畸形清单拦截、按需跳过缺失清单与 `template_baseline` 定制引导 |
| [多栈 Lint 配置基线 (`verify-lint-baseline`)](.dev-tools/cmd/verify-lint-baseline/README.md) | 通用基线 + 模板提示：递归扫描并核对现存多栈严格 Lint 配置基线（`LINT-09/10/11`） | 嵌套子项目覆盖、无对应栈自动跳过与 `template_baseline` 定制引导 |
| [硬编码超时反模式基线 (`verify-timeout-baseline`)](.dev-tools/cmd/verify-timeout-baseline/README.md) | 通用基线 + 模板提示：全仓扫描非测试 Go 与 JS/TS 裸写硬编码超时（`AP-01`） | Go `http.Client.Timeout` / `context.WithTimeout`、JS/TS `AbortSignal.timeout` 拦截 |
| [测试体系元自检 (`verify-test-system`)](.dev-tools/cmd/verify-test-system/README.md) | 校验仓库测试与治理体系自身是否遵守全部技术栈无关硬性规范 | 导入与同级隔离、原子独立性、配置文件与 CI 规则（`CI-01`/`CI-02`）、单文件行数上限（`SIZE-01`）、文档树与洁净度 |
| [隔离与进程树自检 (`verify-isolation`)](.dev-tools/cmd/verify-isolation/README.md) | 以真实独立探针二进制验证多实例隔离与零污染契约 | 并发端口/数据隔离、锁与端口冲突拒绝、参数优先级、孙进程清零与零污染 |
| [测试数据端到端验收 (`verify-testdata`)](.dev-tools/cmd/verify-testdata/README.md) | 校验 `eucli-testdata` 全生命周期与确定性指纹契约 | 逐字节确定性、防重追加、非法/受保护目录拒绝、安全回收与源码树零污染 |
| [可复现构建验收 (`verify-repro-build`)](.dev-tools/cmd/verify-repro-build/README.md) | 双独立临时目录与独立缓存下核验产物逐字节一致 | Go 静态可复现编译、通用命令文件与归档逐项差异定位及工作区零污染 |
| [性能基准验收 (`verify-benchmark`)](.dev-tools/cmd/verify-benchmark/README.md) | 预热加多轮采样的中位数/P95 性能门禁原子 | 内置自基准与外部命令基准、绝对阈值与基线 JSON 回归退化双重门禁 |

### 按仓定制占位入口

| 占位入口 | 对应场景 | 处理方式 |
| --- | --- | --- |
| [功能正确性 (`verify-functional`)](.dev-tools/cmd/verify-functional/README.md) | 发布引擎核心契约、异常分支、历史回归与属性/模糊测试 | 运行查看指引；按需扩展契约/属性测试后摘除占位 |
| [子进程安全与进程树 (`verify-subprocess-safety`)](.dev-tools/cmd/verify-subprocess-safety/README.md) | `lib/box-artifact.mjs` 派生 `git` / `go build` 子进程的限流与进程树清理 | 运行查看指引；补齐实测后摘除占位 |
| [安全策略判定 (`verify-security-policy`)](.dev-tools/cmd/verify-security-policy/README.md) | 路径穿越守卫、符号链接拦截与工作流脚本路径输入校验 | 运行查看指引；补齐实测后摘除占位 |
| [云端构建缓存互通 (`verify-build-cache`)](.dev-tools/cmd/verify-build-cache/README.md) | 日常 CI 与可复用发布工作流缓存策略核对与互通 | 运行查看指引；核验落地后摘除占位 |
| [路径与文件名函数化归口 (`verify-path-centralization`)](.dev-tools/cmd/verify-path-centralization/README.md) | 制品清单与导出固定路径/文件名收敛到入口函数派生 | 运行查看指引；完成收敛与门禁后摘除占位 |
