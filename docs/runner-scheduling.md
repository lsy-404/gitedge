# Runner 资源与调度

GitEdge 与 GitHub 作业都通过标准 `runs-on` 标签数组声明主机要求。标签不区分大小写，普通标签和资源要求全部满足后才能领取任务；策略标签按下文处理。

```yaml
jobs:
  build:
    runs-on: [self-hosted, linux, server, RAM-2G, CPU-2, DISK-50G]
    steps:
      - run: pnpm build
  gpu:
    runs-on: [self-hosted, windows, device, GPU-NVIDIA, VRAM-8G, RAM-16G]
    timeout-minutes: 360
    steps:
      - run: python train.py
```

## 标签

| 标签                                              | 要求                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------- |
| `self-hosted`、平台、架构及自定义标签             | runner 注册标签必须包含每一个普通标签                                     |
| `RAM-2G`、`RAM-56M`                               | 当前可用内存不少于指定值                                                  |
| `CPU-4`                                           | 不少于四个逻辑 CPU                                                        |
| `DISK-50G`、`DISK-512M`                           | broker 与 Actions 工作目录所在盘的可用空间均不少于指定值                  |
| `GPU-NVIDIA`、`GPU-AMD`、`GPU-INTEL`、`GPU-APPLE` | 实际检测到对应厂商 GPU                                                    |
| `VRAM-8G`、`VRAM-512M`                            | 一张匹配 GPU 的独立显存不少于指定值                                       |
| `need-tool-node`、`need-tool-docker`              | 检测到指定工具；Docker 要求守护进程可用                                   |
| `need-time-45m`                                   | 本地执行截止时间，同时用于预算判断                                        |
| `allow-limited-connect`                           | 允许在受限网络设备上运行；不是设备必须拥有的标签，普通联网设备仍可接单    |
| `CPU-PREFER`                                      | 软偏好，不是硬要求：在满足全部硬要求的 runner 中优先选空闲逻辑 CPU 最多者 |

`G` 与 `M` 分别表示 GiB 与 MiB，只接受正整数。内存/显存最多 1024 GiB、逻辑 CPU 最多 512、磁盘最多 1000 TiB。重复的资源要求取最大值；互相矛盾的 GPU 厂商或无法解析的资源标签不能匹配。`need-mem-2g`、`need-cpu-4` 和 `need-disk-50g` 也由同一解析器处理。

GPU 厂商和显存必须由同一张卡满足，不能累加多张小显存卡。共享系统内存不算独立显存。只有显存要求时可匹配任意厂商的单卡。探测失败、数据未知或不满足要求时，任务保持排队。`GPU-INVIDA` 是无效标签，应使用 `GPU-NVIDIA`。

未声明内存时按 512 MiB 申请；显式 `RAM-56M` 按 56 MiB 判断。未写 `timeout-minutes` 的本机任务默认 360 分钟，最大 360 分钟；显式较短的超时和 runner 所有者的预算继续生效。一个 GitEdge workflow 的总执行时间为各作业超时之和，上限 360 分钟。签名配置中已批准的显式超时不受默认值改变影响。

`RAM-`、`CPU-`、`DISK-`、`GPU-`、`VRAM-` 与 `need-` 是资源前缀，不能作为自定义主机元数据登记。`server`、`device`、`ip-residential`、`ip-datacenter` 等普通标签由管理员按实际情况维护，不会增加主机资源，也不代表自动获得更低风控。

## 受限网络与网络失败改派

在 runner 的自定义标签中添加 `limited-connect` 表示该设备处于受限网络；没有此标签表示普通联网。标签可在账户设置的 Runners 面板编辑。默认只向普通联网设备分配作业；需要允许受限网络时，在作业中显式声明：

```yaml
runs-on: [self-hosted, linux, allow-limited-connect]
```

标签不区分大小写。`allow-limited-connect` 是策略标签，不要求设备拥有该标签，也不会排除普通联网设备。作用域、普通标签、平台和资源要求继续生效。GitEdge 原生 workflow 的所有作业都必须显式允许，整个 workflow 才能在受限设备运行。

已确认结束并报告明确网络错误的失败才会自动改派；编译、测试、签名失败和取消不会触发改派。同一 GitHub workflow run 或 GitEdge 原生 workflow 最多自动改派一次，改派时排除原 runner 和所有受限网络设备；没有匹配目标则继续排队，不放松固定设备标签。第一次失败的设备、时间和原因保留在尝试记录中，执行时间继续计入预算。GitHub 的官方单作业 rerun 也会重跑其依赖作业，并保留环境审批和凭据边界。请求结果未知时不会重复发出 rerun；签名不由此机制自动重放。

使用策略标签前须升级参与调度的 broker；旧版本会把它当成普通标签而拒绝领取。

GitHub 连接凭证须有目标仓库的 Actions 写入权限才能请求自动重跑；缺少权限时记录失败，不重复请求，也不更换为其他凭证。

## 容量与领取

每个 broker 与 Actions Worker 保持一条出站 WebSocket（`GET /api/actions/runner/connect`，使用 runner 凭据）。连接建立后的第一帧必须是 `report`，之后每 30 秒以及执行槽状态变化时再次上报操作系统、架构、逻辑 CPU、负载、可用及总内存、工作盘可用空间、工具和 GPU；`capacity.slots` 为 broker 的执行槽数（1–16），`capacity.busy` 为当前占用的槽数；可用内存已扣除本机运行中任务申请的内存。Linux 使用 MemAvailable 并受 cgroup 剩余内存限制；macOS 包含可回收页面。GPU 使用 systeminformation，在独立进程中探测，最长八秒，工具与 GPU 清单缓存十分钟。显存指标为已安装的单卡独立显存。同一 runner 的新连接会以 4003 关闭旧连接；超过 90 秒没有收到上报（或连接后始终未上报）的连接视为卡死，服务端每 30 秒检查一次并以 4008 关闭、标记离线并收回其 `offer`，broker 随后重连；凭据被撤销，或注册者在每次上报、调度和领取时复查不再拥有该命名空间（所有者）或仓库（管理员）作用域时，以 4001 关闭。每条连接每 10 秒最多接收 20 帧，超出、帧无效或超过 16 KiB 时以 4002 关闭。

“Runner 位与类型”列出已发布运行包、设备最近上报的运行包和容量上报时间。版本取 SHA-256 的前 12 位。未上报版本时无法据此确认升级状态。升级失败时显示目标版本和原因代码。设备注册者查看完整账户时，预算用量包含改派前已经消耗的时间；可见任务统计单独计算。

服务端先检查作用域、标签、空闲执行槽、隔离状态、资源和预算；broker 接受任务前再次按本机容量检查。过期容量不会作为其它 runner 可接手的证据。未报告容量的旧实例不能满足显式资源要求。未连接的 runner 在面板中显示为离线，也不会收到任务。

若空闲设备与候选任务之间只差可用内存，调度器会记住这些任务中最低的内存要求。下次上报达到该值时立即重新匹配，领取仍需通过资源、作用域和预算检查。工作情况页列出可用量、所需量和差额，虚拟机宿主机的可用量会扣除正在启动的虚拟机预留。

调度由每个命名空间一个 Durable Object 完成。新任务入队、任务完成、runner 变为空闲或断开、`offer` 被拒绝或超时，以及每分钟的定时对账（按最早排队任务的顺序选择命名空间）都会触发一轮调度：已连接 runner 先按连接上记录的忙碌状态与上报时间筛选，再逐个核对数据库状态，每轮最多检查 50 台可能空闲的 runner，起点在各轮之间轮转；候选任务按创建顺序合并 GitEdge 与 GitHub 队列，每个 runner 始终检查最早的 25 项。满 25 项时，每轮再向后检查一页（最多 25 项），到队尾后从第二页重新开始。这样即使前 25 项都不满足资源要求，后面的任务也能被发现。按任务绑定的临时 runner 只查询指定任务；对每个任务，在这些满足全部硬约束的 runner 中先按类型优先级、再选择评分最低者，向其发送 `offer`（每个 runner 同时最多一个，15 秒内未确认视为超时，被拒绝、超时或领取未成功的 runner 对该任务暂时排除 30 秒；broker 因执行槽占用以 `busy`/`slot-busy` 拒绝时不设该排除，runner 视为忙碌直到下一次空闲上报）。`offer.expiresAt` 只供参考，过期只由服务端判定，broker 不应与本地时钟比较。因此任务总是交给当前最合适的空闲主机，不再有让位等待。评分不会放宽任何资源要求。`CPU-PREFER` 只改变评分：以逻辑 CPU 数乘以空闲比例（1 分钟负载折算）作为 CPU 能力，空闲的 4 核优于繁忙的 4 核，并取代默认对富余核心较少主机的偏向。它不增加硬约束，只在多台 runner 同时满足全部硬要求时影响选择；使用该标签前需先把所有 broker 更新到支持它的版本，旧 broker 会把它当作无效标签而拒绝任务。

## 类型与优先级

每个自托管注册有一个类型：`owned`（固定资产，自有硬件，默认）或 `rented`（租用的服务器或 VPS）；账户所有者可在账户设置 → Runners 中修改（`PATCH /api/actions/runners/:id/type`，请求体 `{"type":"owned"|"rented"}`）。GitHub 托管应急 runner 的类型固定为 `github-hosted`，按需唤醒的 Google Colab runner 固定为 `colab`，二者都不可修改。

账户有两个相互独立的顺序（`PUT /api/actions/runners/settings`，同时设置 `githubIncludedUsd` 与 `colabEnabled`）：`slotPriority` 是已注册类型 `owned` 与 `rented` 的一个排列，默认 `["rented","owned"]`，即租用服务器先于固定资产；`onDemandPriority` 是按需类型 `github-hosted` 与 `colab` 的一个排列，默认 `["github-hosted","colab"]`。多台 runner 同时满足一项任务的全部硬约束时，调度先按 `slotPriority` 选择，同一类型内再依次比较缓存偏好与评分；按需 runner 排在所有已注册类型之后。按需类型只在没有已注册的执行槽能接单时使用。优先级只在合格 runner 之间排序，不放宽任何标签、资源或预算要求；自定义路由标签照常生效。设置按账户个人命名空间保存，该命名空间内的任务使用它；其它命名空间使用默认顺序。

## 按需层级

GitHub 托管与 Colab 共用接替规则。没有匹配的私有 runner 或匹配节点离线超过 5 分钟时可直接接替。保持连接的节点允许一个上报周期加 5 分钟的心跳间隔。有匹配节点时先等待 15 分钟，包含宿主机暂时无法启动新虚拟机的情况。若在线匹配节点仍在执行任务，排队总时长最多延至 60 分钟。接单仍需满足全部资源条件。两个层级之间按 `onDemandPriority` 中 `github-hosted` 与 `colab` 的先后决定：默认 GitHub 托管在前，只有它无法接单（未启用应急 runner、额度状态为 `exhausted`，或该任务的 GitHub 派发已失败，例如镜像不支持）且账户启用了 Colab 时才创建 Colab 派发；把 `colab` 排到前面则先用 Colab，Colab 派发进行期间 GitHub 层级不再派发，失败后再由 GitHub 接手。定时任务先处理 Colab 再处理 GitHub，保证 Colab 优先时能先占住任务。

Colab 派发还要求账户已连接 Google 账号（需付费 Colab 方案，账号无授权错误），并且任务能在 Colab 上运行：Colab 运行时是 Ubuntu Linux x64 的 CPU 运行时；要求 Windows、macOS、ARM、`GPU-*` 或 `VRAM-*` 的任务以及签名任务不会派往 Colab。会话时长为 `need-time`（或作业超时）加 30 分钟准备时间，上限为付费方案的 24 小时。每个任务一个 Colab 会话，状态与接口见 [GitEdge Actions](actions.md#on-demand-tiers)。

## GitHub Actions 用量

账户的共享 GitHub PAT（账户设置 → Runners → 服务与签名 → 访问中保存的令牌，也是签名来源读取凭据，保存在账户 Runner 仓库；保存时先用它调用 `GET /user`，被 GitHub 拒绝（401）则不保存并返回 `github_token_invalid`，其它失败仍保存，账号登录名留空）用于读取本月 Actions 用量：先 `GET /user` 取得登录名，再调用 `GET /users/{login}/settings/billing/usage/summary?product=actions&year=Y&month=M`。令牌需要 fine-grained 的 "Plan: read" 权限或 classic 的 `user` 范围；缺少权限时状态为 `forbidden`，未配置令牌为 `no-token`，其它读取失败为 `error`，令牌不写入日志。用量中的 `discountAmount` 合计为本月抵扣总额（美元），含公开仓库等项目的抵扣。计算额度余额以 GitHub 账单的 Compute 项为准。`netAmount` 合计为已产生的付费金额，按分钟计量的 SKU 使用 `grossQuantity` 统计分钟数。

状态为 `exhausted` 的条件：付费金额大于 0，或设置了 `githubIncludedUsd` 且本月抵扣总额不低于该值；否则为 `ok`。启用了 GitHub 托管应急 runner 的账户由定时任务每 15 分钟刷新一次（每轮最多五个账户），也可用 `POST /api/actions/runners/github-quota/refresh` 立即刷新（十秒内重复请求返回缓存）。状态为 `exhausted` 时，应急 runner 不再被派发，排队任务保留在普通队列中；每月初之前的旧状态不再生效，等待新一轮读取。`GET /api/actions/runners/overview` 返回 `slotPriority`、`onDemandPriority`、`githubIncludedUsd`、`githubQuota`、`colab`（`enabled`、已连接的 Google 账号 `account`、最近十次派发 `recent`）与每台 runner 的 `type`。

broker 持有执行槽并确认后，服务端按该 runner 的作用域与标签重新读取这项任务并执行原子领取，同时核对注册标签与容量快照，避免并发更新后错误分配；领取进行期间到达的上报只刷新在线时间，不改动容量快照。领取成功后只向发出确认的那条连接下发 `assign`；若该连接已断开，GitEdge 任务按租约回到排队状态并作废其作业凭据，GitHub 作业以取消结束并由定时清理删除临时 runner，这些都不计为基础设施失败。GitHub 临时身份的启动、状态查询与清理按租约校验。清理时如果 GitHub 仍在等待原作业且仓库连接仍获授权，未获分配就被撤销的设备也可释放需求，由其他符合条件的设备接手。

broker 用 `--slots` 声明执行槽数，同一主机只保留一份注册。GitHub 作业各占一个槽并可并行；非虚拟化的 GitEdge 工作流与签名阶段独占整台主机。虚拟机池的每个作业独占一台临时虚拟机，可按槽位并行。宿主机模式在接受任务前预留申请的内存，撤回或作业结束后释放。下发 `assign` 后，服务端在收到该 runner 的下一次上报前不再向它发出新的 `offer`。运行中的任务不会因标签变更而重新分配。连续基础设施失败三次后隔离十分钟，再次失败延长隔离，最长一小时；普通工作流失败不计入隔离。

GitHub 临时 runner 可能接到同标签的另一项作业。已知 runner 执行结束并删除后，GitEdge 会核对原始作业：同一作业仍在 GitHub 排队且连接授权有效时，恢复其排队状态。已消耗的执行时间继续计入 24 小时预算，重复完成请求不会重复计费。未知 JIT 创建结果不会重放。

## 面板

排队列表优先展示只因资源或临时占用受阻的设备。等待时长从首次入队算到本次接单，仍在排队时算到服务端生成概览的时刻。同一 GitHub 作业重新入队或同一 GitEdge 运行因网络失败改派时，页面会扣除此前有记录的执行时长，单列尝试次数与耗时。最久等待取当前列表扣除后的最大值。运行历史的 `claimDelayMs` 保留入队至本次接单的总时长，`previousAttempts` 提供此前尝试的 `count` 和 `durationMs`，顶层 `durationMs` 仅计算本次执行。

Hyper-V 启动前会同时扣除同一宿主机上正在启动的虚拟机所预留的内存。宿主机内存不足时，设备卡仍显示实际占用的槽位，并另列宿主机可用内存、下一台虚拟机所需内存和启动预留量。此时该池不贡献可用槽位。历史曲线按分钟记录该分钟内是否有槽位被占用。

账户设置 → Runners 显示容量、GPU 与独立显存、当前任务、预算、近期历史及等待原因。资源不足、GPU 未确认、预算用尽、主机忙或标签不匹配会显示对应原因。容量探测未完成时显示未上报容量，不推测 GPU 性能。
