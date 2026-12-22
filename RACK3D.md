# Rack3D 扩展说明（基于 Rackula 二次开发）

> 本文件是 **Rack3D 自有文档**，不属于 Rackula 上游内容。上游说明见 `README.md`。

---

## 一、本次新增能力

| # | 能力 | 入口 | 对应代码 |
| --- | --- | --- | --- |
| 1 | 本地部署基座工程 | `npm run dev` | `rackula/`（上游） |
| 2 | 界面中文汉化 | 默认 `zh-CN` | `src/lib/i18n/` |
| 3 | 右侧「实时数据映射」页签 | 右侧面板第三个页签 | `src/lib/components/TelemetryPanel.svelte`、`src/lib/telemetry/` |
| 4 | 3D 机柜查看模块 | 画布右上角 `3D` 角标 | `src/lib/components3d/Rack3DViewer.svelte`、`src/lib/three/` |
| 5 | 正交 / 透视相机切换（默认正交） | 3D 工具条分段控件 | `rack-scene.ts` `setCameraMode()` |
| 6 | 视角预设下拉（斜视 / 正视 / 侧视 / 顶视） | 3D 工具条 `视角` 下拉 | `rack-scene.ts` `setViewPreset()` |
| 7 | 点击设备 / 机柜自动聚焦（可开关） | 3D 工具条 `自动聚焦` | `rack-scene.ts` `focusDevice()` / `focusRack()` |
| 8 | 选中轮廓（Selection Outline，深度/ID 遮罩 + 合并通道，**支持遮挡**） | 点击设备 / 机柜 | `rack-scene.ts` `buildPostPipeline()` / `refreshSelection()` |
| 9 | 场景元素摆放（立方体 / 球体 / 桌子 / 椅子） | 3D 工具条 `摆放` | `rack-scene.ts` 地平面交互、`view.svelte.ts` `addProp()` |
| 10 | 机柜作为**整体交互对象**：整柜轮廓 + 柜级弹窗；选中他柜转半透明 | 点击机柜柜体（立柱 / 顶底板） | `rack-scene.ts` `setSelectedRack()` / `applyRackOpacity()` |
| 11 | 取景填充比：机柜占视窗宽 **80%**、设备占 **85%**、**全场景（整排机柜总宽）占 80%** | 自动聚焦 / 重置视角 | `rack-scene.ts` `FRAME_FILL_RACK` / `FRAME_FILL_DEVICE` / `FRAME_FILL_SCENE` |
| 12 | 2D 画布 ↔ 3D 视窗**双向选中同步**（选中机柜/设备 → 3D 同选 + 轮廓 + 弹窗；画布无选中 → 3D 复位并关闭弹窗） | 在 2D 画布点选 / 点空白 | `Rack3DViewer.svelte` 统一 sync `$effect`，真相源 = `selection` store |
| 13 | **黑 / 白两套三维场景主题**一键切换（配色 + 打光 + 材质反射特性） | 3D 工具条 `暗色 / 亮色` 分段控件 | `rack-scene.ts` `THEMES` / `setSceneTheme()` / `applyTheme()` |
| 14 | 选中轮廓**被遮挡段弱化显示**（仍可见，强度约为露出段的一半） | 点击设备 / 机柜 | `rack-scene.ts` 合并通道 `uAlpha` / `uOccludedAlpha` |

---

## 二、开发与运行

```bash
cd G:/Rackula-main/Rackula-main
npm install --ignore-scripts   # 国内网络建议；--ignore-scripts 跳过 sharp/husky 的二进制下载
npm run dev                    # http://localhost:5173
npm run build                  # 产物在 dist/
npm run check                  # svelte-check 类型检查（当前 0 error / 0 warning）
```

> 依赖里 `sharp` / `playwright` 仅用于图片处理与 E2E，不影响开发与运行。

> ⚠️ **`npm install` 若卡在「建完空目录后不动」，是工具沙箱拦截了 `node_modules` 写入，不是网速问题**。请让执行命令脱离沙箱（`dangerouslyDisableSandbox`）后重跑。

### 遥测联调（可选）

```bash
# 终端 A：启动零依赖的模拟数据源
node tools/mock-telemetry-server.mjs --port 8787 --count 12

# 终端 B：启动前端
npm run dev
```

在「实时数据映射」页签把适配器改为 **REST / HTTP 轮询**，端点填 `http://127.0.0.1:8787/api/devices`，再为机柜/设备新增绑定即可。

> 零配置演示可直接选 **本地模拟器（演示）** 适配器，无需启动任何服务端。

> ⚠️ `index.html` 的 meta CSP 为 `connect-src 'self'`，浏览器会拦截跨域直连。演示阶段请使用 **本地模拟器** 适配器（零配置、开箱可用）；正式接入采集平台时，请在部署层（`deploy/security-headers.conf`）追加 `connect-src` 域名，不要改动上游 `index.html`。

### 端到端验证工具（`tools/`）

本机无 Chrome，但有 Edge，因此用工程自带的 `playwright-core` 驱动系统 Edge， **无需下载 Chromium**：

```bash
node tools/e2e.mjs tools/rack3d-verify-v3.mjs   # 推荐入口：同进程内起 Vite → 跑脚本 → 关 Vite
node tools/rack3d-verify.mjs      # 基础验证：控制台报错 + 三处功能截图
node tools/rack3d-seed-demo.mjs   # 注入演示布局（双柜 12 台设备 + 11 条绑定）后验证
node tools/rack3d-verify-opt.mjs  # 三项展示层优化的客观断言（配色 / 渲染模式 / 设备数据卡片）
node tools/rack3d-verify-v2.mjs   # 第二轮 8 项断言（相机 / 视角 / 投影 / 自动聚焦 / 高光 / 染色 / 弹窗 / 摆放）
node tools/rack3d-verify-v3.mjs   # 第三轮 11 项断言（几何对齐 / 机柜交互 / 遮罩轮廓 / 取景距离 / 同步 / 主题），见下表
node tools/rack3d-verify-v4.mjs   # 第四轮断言（去雾 / 半球光 / 材质提亮 A/B / 点空白复位不跳回），见下表
node tools/rack3d-verify-v5.mjs   # 第五轮断言（排列顺序同步 / 复位 80% / 地面提亮 / 未选柜整体降透明 / 透视外壳不可选 / 弹窗全指标），见下表
node tools/rack3d-verify-v6.mjs   # 第六轮断言（复位不计入场景元素 / 弹窗不溢出 / 网格 30%+地背景同色 / 设备聚焦 70%），见下表
node tools/shot-theme.mjs         # 主题对照截图（同一机柜在 暗/亮 两套主题下各截一张 3D 视口图）
node tools/probe-load.mjs          # 页面加载体检：错误收集 + 3D 画布像素统计 + 依赖 URL 状态清单
node tools/probe-canvas-readback.mjs # 诊断：画布读回（drawImage）与真实截图是否一致
node tools/probe-framing.mjs      # 取景诊断探针（转储 orthoHalfHeight / sceneBox / 相机参数，定位取景 NaN）
node tools/rack3d-probe-racks.mjs # 机柜拾取诊断探针（逐机柜命中详情，定位"只有第一个柜可点"类问题）
node tools/rack3d-color-probe.mjs # 配色聚焦探针（鼠标移开后再读计算样式，排除 :hover 干扰）
node tools/rack3d-pixel-probe.mjs # 画布像素网格采样（定位顶视图/背景色等观感问题）
node tools/rack3d-ls-dump.mjs     # 导出浏览器 localStorage，用于分析布局 schema
```

> ⚠️ **本机沙箱会在宿主命令结束时回收整棵进程树**：后台任务、`Start-Process`、detached 子进程都活不过一条命令，所以"先起服务、再跑探针"两步走一定失败。 `tools/e2e.mjs` 把「起 Vite → 跑脚本 → 关 Vite」放进**同一进程组**，是唯一稳定姿势。起 Vite 涉及写 `node_modules/.vite` 缓存，命令需要 `dangerouslyDisableSandbox`。

`rack3d-verify-v3.mjs` 覆盖 A–J 十一项断言：

| 断言 | 含义 |
| --- | --- |
| A | 设备盒体**底边**贴合 U 槽底；最高 U 设备顶面低于柜内净高（不穿顶板） |
| B | **任意**机柜点击都能弹出机柜弹窗（不只是第一个柜） |
| C | 选中机柜时其余机柜转半透明（两个方向都验） |
| D | 选中设备走深度/ID 遮罩，出现选中色（粉）像素且跨度足够 |
| E | 轮廓被前方几何体**弱化显示**：顶视图仍可见，但强度（`max(r-g)`）低于正视图 75% |
| F | 取景填充比：机柜 ≈ 0.80、设备 ≈ 0.85 |
| G | 无选中时复位到「全部设备都可见」的取景（`orthoTop` 与复位值逐位相等） |
| H | 黑白两套场景主题可切换：`theme` 字段随切换变化，且画布角落亮度 亮 ≈ 193 / 暗 ≈ 2 |
| I | 2D 画布点选机柜 → 3D 整柜选中 + 机柜弹窗（双向同步的 2D→3D 方向） |
| J | 2D 画布点空白 → 3D 复位到未选中、弹窗数归零 |

> ⚠️ **轮廓"遮挡强度"要用通道差当代理量，不能靠粉色像素计数**：换个视角后物体在屏幕上的投影尺寸也变了，像素计数既受强度影响也受几何影响，无法区分"变弱"和"变小"。`r - g` 差值只取决于混色 alpha（纯粉 ≈ 134，混到柜体灰面上按 alpha 线性衰减），换视角不会干扰，是稳定可比的强度代理量。实测：正视图 `max(r-g)=190` → 顶视图（被顶板挡住）= 91，约为 48%。

`rack3d-verify-v4.mjs` 覆盖 K–O 五项断言：

| 断言 | 含义 |
| --- | --- |
| K | 场景**不使用雾**：`scene.fog === null`（且光照对象数 ≥ 4，防"读不到 scene 导致恒 null"的假通过） |
| L1 | 半球光存在且已增强：`hemiIntensity = 2.8`、`groundColor = #59626f`（暗色主题） |
| L2 | 环境光 `0.72` / 补光 `1.45`（暗色主题）；L3 金属度已压低（框架 ≤ 0.4、机身 ≤ 0.15） |
| L4 | **A/B 提亮对照**：把旧光照/材质参数在运行期套回去再测一次，机身面板亮度 `65.9 → 103.7`（×1.57）、全模型 `53.3 → 86.8`（×1.63） |
| L6 | 旧参数改完后 `setSceneTheme()` 能**完整还原**（金属度、半球光强度回到原值） |
| M | **点空白复位不跳回**：2D 画布选中机柜 → 相机推近（`orthoTop` 1.132 → 0.519）→ 点 2D 画布空白 → 复位到 1.132，**再等 3 秒仍为 1.132**；同时 `activeRackId` 仍残留 `rack-1`，证明修复来自"聚焦只看 selection"而非副作用顺手清干净 |
| N | 3D 视窗内点空白 → 仍能清空选中 + 复位到全场景（回归保护） |
| O | 亮色主题 A/B：去雾会略微压低亮色主题亮度，因此同样做同比，机身面板 `117.5 → 138.5`（×1.18），**不得倒退** |

`rack3d-verify-v5.mjs` 覆盖 P–U 六项断言：

| 断言 | 含义 |
| --- | --- |
| P | 机柜**排列顺序**同步到 3D：布局里数组顺序与 `position` 顺序故意相反，3D 仍按 `organizeRackRow()` 的 position 顺序排列（实测 `rack-2` 在左 x=-0.29、`rack-1` 在右 x=+0.29）。实现点：`Rack3DViewer.orderedRacks()` 用 `organizeRackRow()` 取行顺序 + `layoutSignature` 计入 `rack.position`（否则只改顺序时签名不变、场景永不重建） |
| Q | 复位取景：机柜排在视窗里的**横向占比实测 0.8026**（目标 80%，`FRAME_FILL_SCENE` 在宽度受限的竖长视口下正好命中） |
| R | 地面提亮：`floor #1c1f26 → #343b48`（网格线同步 `#3d4453/#252a34 → #4a5364/#2f3644`），隐藏机柜后整幅亮度 `22.8 → 31.9`（**×1.40**） |
| S | 选中某柜时，**其它柜的柜内设备 / 面板凹槽 / 灯座 / 指示灯**一起降透明度（设备与凹槽 0.30、框架 0.18、侧板 0.06、指示灯 0.55），被选柜保持完全不透明，清空选中后完全复原 |
| T | 透视（xray）模式下**机柜外壳不参与拾取**：同一坐标在实体模式下选中机柜、透视模式下不选中（按「点空白」处理）；点柜内设备仍可正常选中 |
| U | 3D 弹窗列出**全部**绑定指标（功率/电流/电压/温度/湿度/状态/开关/转速）：设备弹窗 11 行（含进度条 + 趋势图），机柜弹窗 13 行（柜级绑定 + 进度条） |

> ⚠️ **弹窗指标行与进度条/趋势图刻意会重复显示同一个数值**：行给"精确读数"，图给"占比 / 趋势"，二者口径一致（`METRIC_FULL_SCALE` 与阈值 `crit` 同源）。不要为了去重把数值指标从行里滤掉——那正是「弹窗缺指标项」这个需求的起因。

> ⚠️ **透视模式下关掉外壳选中，必须在 `pick()` 里做而不是 `hitTestRacks()`**： `debugProbe()` 诊断接口复用 `hitTestRacks()`，如果在里面过滤，探针就再也看不到外壳命中，验证脚本会失去"扫描外壳点"的能力。

`rack3d-verify-v6.mjs` 覆盖 V–Y 四项断言：

| 断言 | 含义 |
| --- | --- |
| V | 默认 / 复位取景**不计入**机柜以外摆放的三维模型：`sceneBox()` 不再 `expandByObject(propGroup)`，远处放了元素后 `resetView()` 的 `orthoTop` 与"没放元素时"逐位相等（实测 1.065738 == 1.065738） |
| W | 弹窗**不溢出** 3D 视窗、不遮挡标题与按钮：设备弹窗（中部 / 最顶部）/ 机柜弹窗三种场景的 rect 都完整落在 `.rack3d-viewport` 内。实测卡片高 469px（远超旧常量估算的 250px），这正是以前顶出去的原因 |
| X | 地面网格线不透明度 30%（`THEMES.gridOpacity`），且**地面色 == 背景色**（暗 `#191a21`、亮 `#e9e9e9`） |
| Y | 聚焦机柜内设备：设备包围盒宽度占屏幕宽度 **0.70**（`FRAME_FILL_DEVICE` 从 0.85 调低） |

`rack3d-verify-v7.mjs`（Round E，第七轮）覆盖 A–C 六项断言：

| 断言 | 含义 |
| --- | --- |
| A1 | 线框蓝色线框 `opacity = 0.5` 且 `transparent = true` |
| A2 | 线框混合模式 = `AdditiveBlending`（three.js 枚举 `2`，即「叠加」；叠加在实体之上呈发光式叠绘，而非普通半透明压暗） |
| B1 | 地面材质 = `MeshBasicMaterial`（无光材质，`isMeshBasicMaterial === true`，不接受任何光照影响；颜色只由主题决定） |
| C1 | 每台机柜顶部都有常驻名称标签（`Sprite` + 画布纹理），初始 `visible = true` |
| C2 | 选中机柜并弹出其弹窗时，该机柜的标签 `visible` 被置为 `false`（避免与弹窗标题重复） |
| C3 | 关闭机柜弹窗后，该机柜标签恢复 `visible = true` |

> ⚠️ **机柜名称标签是装饰性 Sprite，必须"三不"：不计入取景包围盒、不参与射线拾取、不随主题重绘**。
>
> - 不计入取景：`setFromObject(runtime.group)` 会把标签一起算进去，而标签浮在柜顶且比柜体还宽（0.72m），一旦计入就会把 `focusRack()` / `rackDepth()` 的包围盒撑大、相机被推远、机柜本体显小。因此新增 `rackBodyBox(runtime)` 显式跳过 `labelSprite`，`focusRack()` 与 `rackDepth()` 都用它。
> - 不参与拾取：标签 `sprite.raycast = () => {}`，否则点机柜顶部附近会误命中标签、或在 xray 下挡住柜内设备的穿透点击。
> - 不随主题重绘：标签用深色药丸 + 白字，暗/亮两套主题下都可读，省去 `applyTheme()` 里重建纹理。标签是 `group` 的子节点，随机柜平移自动跟随；`setRackLabelHidden(rackId, hidden)` 控制显隐，由 `Rack3DViewer` 的 `$effect`（监听 `rackPopup`）在"选中该柜且弹窗打开"时隐藏、关闭后恢复。

> ⚠️ **弹窗夹取必须用实测尺寸，不能用常量估算**。卡片高度由指标行数决定（8 个指标 + 进度条 + 趋势图 ≈ 469px），常量 250px 会让 `yMin/yMax` 算出一个"装得下"的假区间，卡片实际顶出视窗压到标题栏上。做法：`getDeviceAnchor/getRackAnchor` 接受可选的 `cardWidth/cardHeight`，组件在渲染循环里直接读 `popupEl.offsetWidth/offsetHeight` 传入；CSS 再加 `max-height: calc(100% - 16px); overflow-y: auto` 兜底，视窗加 `overflow: hidden` 作最后防线。

> ⚠️ **验证"点空白/点外壳"前必须先关掉上一轮弹窗**：弹窗浮在画布上层且 `pointer-events: auto`，它盖住的区域里 `debugProbe` 扫出的坐标点下去实际命中的是弹窗，画布根本收不到 click——症状是"机柜弹窗切不过去"，极易误判成选中逻辑坏了。先 `document.querySelectorAll(".popup-close").forEach(b => b.click())`。

> ⚠️ **像素统计脚本必须挂上 mock 遥测绑定**：没有绑定 = 所有设备状态是「未接入」，机身与被测色全是灰的，`devicePixelPct` 会恒为 0，看起来像"读画布坏了"。排查顺序永远是：先怀疑探针的**输入数据**，再怀疑引擎，最后才怀疑读回机制。

> ⚠️ **"更亮了"这类主观断言必须做 A/B，不能设绝对阈值**。绝对亮度受相机距离、主题、设备数量、遥测状态共同影响，阈值毫无说服力。做法：在运行期把旧参数直接套回活场景（`ambientLight.intensity`、材质 `metalness`、重算 `userData.baseColour` 后 `setDeviceStatuses()`），同一相机同一场景再测一次，用比值下断言；测完走 `setSceneTheme(c.theme)` 正常还原并顺带验证可复原性。

> ⚠️ **验证脚本里的点击坐标不能手填比例，必须由引擎算出**。3D 视口在本机是**竖长条**（canvas 约 393×701，宽高比 0.56），场景按"宽度受限" 取景，机柜只占屏幕中间约 1/4 高度——任何硬编码的 `(0.1, 0.8)` 之类比例都会落在机柜之外，表现为"点什么都没反应"，从而误判成功能坏了。正确做法：用引擎只读诊断接口 `window.__rack3d.debugProbe(x, y)` 在画布上**扫描**出满足条件的坐标（命中指定机柜且未命中设备 / 命中指定设备 / 什么都没命中）再点它。另外**扫描必须趁"全场景取景"时做完**：一旦选中某个机柜，自动聚焦就把相机推过去了，另一个机柜随即移出视野，再扫也扫不到。

脚本会输出客观指标：`pageerror` 数量、3D 画布非背景像素占比、 `placeholder/title/aria-label` 的翻译结果、以及本该被译掉的英文残句清单。

`rack3d-verify-v2.mjs` 覆盖 A–H 八组断言：

| 断言 | 含义                                                       |
| ---- | ---------------------------------------------------------- |
| A    | 默认相机为「正交」，视角下拉含 斜视/正视/侧视/顶视         |
| B    | 四个视角预设切换后画面均改变且都完整落在视口内             |
| C    | 正交 ↔ 透视切换保构图（覆盖率不发生数量级跳变）            |
| D    | 自动聚焦：开启时点击设备显著放大，关闭时不放大             |
| E    | 选中高光：出现选中色（粉）像素，且关闭数据卡片后仍保留     |
| F    | 状态染色：出现状态色（绿 / 琥珀 / 红）像素                 |
| G    | 弹窗新布局：行式列表 + 进度条 + 折线路径非空 + `contained` |
| H    | 摆放：元素面板、地面落地、浮动条改色并落库                 |

> ⚠️ **画布像素统计必须按「原生分辨率」采样 + 用「色相关系」判色**：线框只有 1px 宽，先缩小再判色会把线宽稀释成背景色（粉 `#ff79c6` 缩到 0.7px 变成 `(184,91,147)`），用欧氏距离判色会直接漏检。

`rack3d-verify-opt.mjs` 额外输出：

| 指标 | 含义 |
| --- | --- |
| `panelBorderIsRed` / `titleIsRed` / `closeIsRed` | 是否残留告警红 `#e05252`（期望全为 `false`） |
| `cyan` | 青色线框像素占比 —— 实体模式应≈0，线框/透视模式显著 >0 |
| `contained` | 设备数据卡片是否完整落在 3D 视口内（不被 `overflow` 裁切） |
| `moved` | 轨道旋转后卡片是否跟随相机移动 |
| `XRAY PICK` | 透视模式下能否"看穿柜体"点中内部设备 |

> ⚠️ **探针读计算样式前必须先把鼠标移开**：Playwright 点击后鼠标会停在元素上，若目标恰好被后续打开的面板覆盖，读到的是 `:hover` 态色值，会得出"样式没生效"的错误结论。

---

## 三、汉化方案：运行期词典层

### 为什么不是逐组件替换

Rackula 有 150+ Svelte 组件、800+ 条界面文案。逐条替换会把自有改动散布到几乎每个上游文件，后续 `upstream/main` rebase 将不可维护（企划 6.4 要求上游代码原则上不动）。因此采用**运行期 DOM 词典层**：

```text
src/lib/i18n/
├── dict.zh-CN.ts   ← 唯一维护面：英文原文 → 简体中文
├── translator.ts   ← DOM 遍历 + MutationObserver，幂等翻译
├── locale.ts       ← 语言状态（localStorage: rack3d_locale）
└── index.ts        ← 导出入口
```

- **零侵入**：不修改任何上游组件。
- **幂等**：译文不再是词典 key，自身写入不会自激循环。
- **渐进降级**：未收录的文案保留英文，不出现空白或占位符。
- **动态内容**：Svelte 重新渲染回英文时会被观察器再次翻译。

### 新增/修改词条

打开 `dict.zh-CN.ts`，把英文原文原样作为 key 加入 `TEXT` 即可：

```ts
export const TEXT: Record<string, string> = {
  "Add device": "添加设备",
  // ...
};
```

带变量的动态文案走 `RULES`：

```ts
[/^(\d[\d,]*) devices$/, "$1 台设备"],
```

替换值也可以是**函数**，入参会先被二次查词，用于「句子里夹着英文词条」的情况：

```ts
[
  /^Storage status: (.+), (.+)$/,
  (label, place) => `存储状态：${label} · ${place}`,
],
```

### 三条翻译通道（按需选用）

| 通道 | 适用场景 |
| --- | --- |
| `TEXT` | 精确整串匹配，覆盖绝大多数文案 |
| `RULES` | 正则替换；替换值为字符串（`$1` 引用捕获组）或函数 |
| 整句通道 | 上游含插值的句子（`No {face}-facing devices yet.`）在 DOM 上是多个文本节点，逐节点匹配永远对不上，由 `applyComposed` 按**整句**匹配并整体替换 |

另外，翻译覆盖 `placeholder` / `title` / `aria-label` / `alt` / `data-tooltip` 五个属性，且**必须遍历整棵子树** —— 只处理根元素会让所有后代属性漏翻。

> 注意：若用脚本按英文 `aria-label` 定位元素，汉化生效后会失效（属性已被译成中文），请改用 `class` 或 `data-testid`。

### 切换语言

默认中文。切换后整页重载（译文替换不可逆，重载是最可靠的还原路径）。临时切回英文可在浏览器控制台执行：

```js
localStorage.setItem("rack3d_locale", "en");
location.reload();
```

---

## 四、实时数据映射（企划 M3 前端侧）

### 数据流

```text
采集平台 ──▶ 适配器(插件) ──▶ 归一化 TelemetryFrame ──▶ store ──▶ 面板 + 3D 状态
             rest / mock      { asset_id, ts, metrics, quality }
```

### 扩展一个新平台

在 `src/lib/telemetry/store.svelte.ts` 的 `ADAPTER_RUNNERS` 注册表里加一项即可， **不需要改动面板与 3D 层**：

```ts
const ADAPTER_RUNNERS: Record<AdapterType, Runner | null> = {
  mock: (binding) => {
    /* ... */
  },
  rest: (binding) => pollRest(binding),
  mqtt: (binding) => pollMqtt(binding), // ← 新增
  // ...
};
```

### 字段映射

优先按绑定里的 `point_map`（原始点位 → 标准指标）映射；未配置时按字段别名自动识别：

| 采集平台字段                            | 标准指标    |
| --------------------------------------- | ----------- |
| `power` / `power_w` / `watts`           | `power_w`   |
| `temp` / `temperature`                  | `temp_c`    |
| `on` / `off` / `switch` / `power_state` | `on_off`    |
| `status` / `state`                      | `status`    |
| `rpm` / `fan_rpm`                       | `rpm`       |
| `current` / `amp`                       | `current_a` |
| `voltage`                               | `voltage_v` |

### 断链兜底

连续失败时保留最后一帧并标记 `bad`（面板显示「链路异常」，3D 指示灯转红），超过 8 秒无新帧自动降级为 `stale`。**绝不静默显示假数据。**

---

## 五、3D 机柜查看模块（企划 M2）

### 建模规则（全部为规则化程序建模，无需外部模型）

| 配置属性 | 3D 映射 |
| --- | --- |
| `u_height` | 设备高度 = U 数 × 44.45mm（EIA-310） |
| `is_full_depth` | 全深机箱 / 半深机箱 |
| `category` / `colour_override` | 材质基色 |
| `face` | 安装面（front / rear / both） |
| `position` | 机架内位置（内部单位，**U1 = 6**）；见下方「U 位对齐」 |
| Bayed 分组 | 多柜沿 X 轴排列，柜间距 100mm |
| 遥测状态 | 面板指示灯颜色 + 机身材质自发光 |

#### U 位对齐（易错点）

Rackula 的内部单位是「1 起算」的：**U1 对应 `position = UNITS_PER_U = 6`**，而不是 0（见 `src/lib/utils/position.ts` 与 `collision.ts`：`U1 = UNITS_PER_U`，设备占位 `[position, position + uHeight*6 - 1]`，柜顶上限 `height*6 + 5`）。而 3D 机箱底板在 `y = 0`、`u=0` 刻度线也在 `y = 0`。因此换算必须减 1U：

```ts
const yBottom = (device.position / UNITS_PER_U - 1) * U_HEIGHT_M;
```

若写成 `position / UNITS_PER_U * U_HEIGHT_M`，**所有设备会整体上移 1U**：U1 设备悬空一格、最高 U 的设备溢出柜顶（顶视图会看到「柜顶伸出两块矩形」）。这是本项目真实踩过的坑，排查时先看顶视图有没有溢出、底视图有没有空一格。

#### 设备盒体定位基准（另一个易错点）

设备盒体比 U 槽位**矮**（`boxHeight = 机箱高 × 0.94`，留出上下散热缝），所以定位基准必须是**盒体包围盒的底边**，而不是槽位中心：

```ts
const boxHeight = deviceHeight * 0.94;
const yBottom = (device.position / UNITS_PER_U - 1) * U_HEIGHT_M;
const yCenter = yBottom + boxHeight / 2; // ← 以底边为基准，不是槽位中心
```

若按槽位中心对齐（`yCenter = yBottom + deviceHeight / 2`），盒体整体上浮 `deviceHeight × 0.03`（1U 约 1.3mm），看起来就是"设备浮在槽里 / 和相邻件穿模"。柜体顶底板同理要贴在柜体**外表面**（`y = ±0.006` / `heightM ± 0.006`）：若把 12mm 板厚嵌进柜内，最高那台设备的顶面必然与顶板互相穿插。

### 交互

- 左键拖拽旋转 / 滚轮缩放 / 右键平移
- 点击**机柜柜体**（立柱 / 顶底板）→ 整柜进入选中态：整柜轮廓 + **柜级弹窗** （规格 / 形态 / 设备数 / 柜内状态分布 / 柜级绑定），并同步 2D 画布的活动机柜；开启自动聚焦时相机推近到整柜（宽度占视窗 80%）
- 点击设备 → 轮廓 + 状态染色 + 设备弹窗；开启自动聚焦时相机推近到该设备（占屏 85%）
- **点击空白处** → 清空全部选中（含活动机柜），相机复位到「全部设备都可见」的取景
- 底部工具条：重置视角 / 侧板显隐 / 遥测着色开关 / 导出 PNG
- 顶部工具条：相机投影分段控件（正交 / 透视）、**场景主题分段控件（暗色 / 亮色）**、视角下拉、自动聚焦开关、摆放开关

### 2D ↔ 3D 选中双向同步

`selection` store（`selectedType` / `selectedRackId` / `selectedDeviceId`）是**唯一真相源**，两个方向都往它写、也都从它读：

| 方向 | 触发 | 结果 |
| --- | --- | --- |
| 3D → 2D | 在 3D 里点机柜 / 设备 | `onSelectRack` / `onSelectDevice` 回写 `selection.selectRack()` / `selectDevice()` |
| 2D → 3D | 在 2D 画布点机柜 / 设备 | `Rack3DViewer` 的统一 sync `$effect` 读 store → 3D 整柜/设备选中 + 轮廓 + 弹窗 |
| 清空 | 任一侧点空白（2D 画布空白 / 3D 画布空白） | 3D `clearSelection()`：关闭全部弹窗、取消轮廓、他柜恢复不透明；开启自动聚焦时复位取景 |

实现要点：

```ts
// 只依赖 store 的变化；picked / pickedRack / anchor 都是 untrack 的本地副本，
// 否则"弹窗开关"会反过来触发这个 effect，形成回环。
$effect(() => {
  const type = selection.selectedType;
  const deviceId = selection.selectedDeviceId ?? null;
  const rackId = selection.selectedRackId ?? null;
  void sceneToken; // 控制器重建后要重放
  untrack(() => {
    /* device → rack → 无选中 三分支 */
  });
});
```

> ⚠️ 3D 内点空白时，`onSelectRack(null)` 必须**无条件**清 `layoutStore.activeRackId`。若只在 `rackId` 为真时才写，3D 高亮会残留上一个机柜。

> ⚠️ **自动聚焦的判断依据只能取 `selection` store，不能把 `layoutStore.activeRackId` 或 `pickedRack` 算进去。** `activeRackId` 是「侧栏活动机柜」语义——2D 画布点空白走的是 `selection.clearSelection()`，它**只清选中态、不会清 activeRackId**。早先的 key 写成 `selectedDeviceId | pickedRack | activeRackId`，于是「2D 画布点空白 → 相机复位到全场景 → key 仍解析出机柜 → 又 `focusRack()` 跳回去」，表现正是*复位后立刻跳回来聚焦*。现在 key 只由 `selectedDeviceId` / `selectedRackId` 组成：这两个 id 在 `clearSelection()` 里必被清空，因此无选中时天然不会误触发；而 3D 内点选本来就会回写 `selection`，功能不受影响。

> ⚠️ **多柜场景下"只有第一个机柜能点中"的根因**： `THREE.Raycaster.params.Line.threshold` 默认是 **1 个世界单位**，而本场景整排机柜也只约 1m 宽——于是 U 位刻度线、线框叠加层的"射线-线段"判定几乎全屏误命中。再叠加"先命中的机柜就 `break`"的旧循环，第一个机柜只要被擦到就永远独占选中。修法两条一起上：① `Line.threshold` 降到 `0.004`、`Points.threshold` 降到 `0.01`；② 拾取改为 `hitTestRacks()`——**对每个机柜单独取最近命中，再全局比距离**，并把纯装饰的 `Line` 对象整体排除在拾取之外。

### 相机与视角

| 项   | 默认                 | 说明                                           |
| ---- | -------------------- | ---------------------------------------------- |
| 投影 | **正交**             | 工程读数优先，无近大远小畸变；可切透视用于观感 |
| 视角 | **默认视图（斜视）** | 下拉可切 正视图 / 侧视图 / 顶视图              |

**取景填充比**（`frameBox(box, fill)`）——`fill` 是目标在"视窗较吃紧的那一维"上占的比例：

| 场景                                     | 常量                | 值     |
| ---------------------------------------- | ------------------- | ------ |
| 聚焦机柜                                 | `FRAME_FILL_RACK`   | `0.8`  |
| 聚焦设备                                 | `FRAME_FILL_DEVICE` | `0.85` |
| 全场景（视角预设 / 重置视角 / 清空选中） | `FRAME_FILL_SCENE`  | `0.8`  |

> 全场景取景的包围盒横跨**整排机柜的总宽**（`sceneWidth` 含柜间距），因此 `0.8` 的实际观感就是需求里的"所有机柜的宽度占视窗 80%"。早期取 0.88 会明显偏小（四周留白过多）。

> ⚠️ 视口是**竖长条**（宽高比 ≈ 0.56）时机柜/设备都是横向更吃紧，所以实际表现就是"宽度占 80% / 85%"；横长视口下同一套参数会变成高度受限，这是几何约束，不是取景算法的问题。

- 两套相机（`perspectiveCamera` / `orthoCamera`）常驻，切换时按当前 FOV 反推 `halfHeight` 并重新取景，**保证构图不跳变**。切换相机必须**重建 `OrbitControls`**（它绑定在相机实例上）并释放旧实例。
- 视角预设各对应一个单位方向向量，取景用**支撑函数投影** （`extentOn(axis) = Σ|half_i · axis_i|`，即包围盒在相机三轴上的半投影），比包围球更贴合正交视角，避免顶 / 侧视图溢出或过小。
- ⚠️ 带 `direction` 取景时**必须当帧重算相机三轴**（worldUp × forward），不能读 `camera.matrixWorld`——那是上一帧的姿态，会导致除斜视外全部取景失准。

### 选中轮廓（Selection Outline：深度/ID 遮罩 + 合并通道）

实现是**三段式后处理**，不是外扩的 `EdgesGeometry` 线框：

1. **主通道** → `sceneRT`：整个场景（颜色 + `DepthTexture`）；
2. **遮罩通道** → `maskRT`：只把选中对象（或其整个机柜）标到 `MASK_LAYER`，用白色 `overrideMaterial` 渲一遍（颜色 + 独立 `DepthTexture`）；
3. **合并通道**：全屏四边形同时采样两张颜色与两张深度：
   - **轮廓环** = 对"选中物体大范围覆盖"做 5×5 邻域膨胀，再扣掉本体覆盖区；
   - **可见性** = 遮罩非空 **且** 场景深度 ≈ 遮罩深度（主通道里选中物体本身也参与渲染，所以"自己就是最前面那个面"等价于可见，场景深度更近则说明被前面的几何体挡住）。半透明件不写深度，因此不会把轮廓挡掉，与"透视模式能看穿柜体"的观感一致。

这样做的收益正是需求里说的两点：轮廓**屏幕空间等宽**（不受物体远近影响），且**会被前方几何体正确遮挡**。

> ⚠️ **合并通道必须做 linear→sRGB 输出编码，否则整场景偏暗约 4×**。`sceneRT`/`maskRT` 是渲染目标，纹理默认**线性空间**；three.js 只会对"直渲到 canvas 的材质"自动套 `renderer.outputColorSpace`（sRGB）解码，**不会对 RT 纹理做这一步**。合并通道的 `ShaderMaterial` 是后处理、直写 `gl_FragColor` 到 canvas，若不在片元末尾写 `#include <colorspace_fragment>`，浏览器就把线性值当成 sRGB 显示 → 背景/地面/ 一切颜色都严重偏暗（如 `#191a21` 实际显示 ≈ `#050507`，`#31343f` ≈ `#080a0d`）。现象就是"颜色怎么调都还是很黑"。修法：在 `gl_FragColor = ...;` 之后、`}` 之前加 `#include <colorspace_fragment>`（见 `buildPostPipeline()` 的 composite 片元）。改主题色/调亮前务必确认此步已就位。⚠️ **composite 片元里的 GLSL `//` 注释绝不能带反引号**：误写 `` `#include <colorspace_fragment>` `` 会提前闭合 JS 模板字符串，导致整文件 1527 报错、Vite 500。写 `#include` 注释时不要加反引号。

#### 遮挡段弱化（不是直接抹掉）

需求是"被遮挡的部分也要显示一些，但弱于未被遮挡的部分"，所以合并通道做了**两次膨胀**：

```glsl
// visDil：邻域内是否有"露出来的"选中面
// occDil：邻域内是否有选中面（无论露没露出来）
float ringVisible  = visDil * (1.0 - occupied);   // 露出来的那一段
float ringOccluded = occDil * (1.0 - occupied);   // 被挡住的那一段
float strength = ringVisible >= 0.5 ? uAlpha : uOccludedAlpha;
```

| uniform          | 含义               | 值     |
| ---------------- | ------------------ | ------ |
| `uAlpha`         | 未被遮挡的轮廓强度 | `0.92` |
| `uOccludedAlpha` | 被遮挡的轮廓强度   | `0.45` |

> ⚠️ 遮挡强度**不能取得太低**：低于 ~0.4 时，混色结果叠在深色柜体/背景上会退化成几乎不可见的暗红（连"这是选中色"都看不出来），失去"提示方位"的意义。0.45 既能稳定辨认为选中色，又只有满强度的一半左右。

> ⚠️ 不要把轮廓环的判定写成"环像素处的场景深度比较"。那样只会在**被遮挡物边缘之外**留下一条浮空的轮廓线：设备贴着柜体前沿时，膨胀出来的环会越过顶板边缘伸到背景上（背景深度远 → 判定"没被挡" → 按满强度画出来），顶视图就会看到柜体外侧浮着一条粉色直线。先按**覆盖**膨胀得到环，再用**可见性** 决定这一段该用满强度还是弱强度，才是干净的。

> ⚠️ 合并通道要采样**深度纹理**，所以两个渲染目标都配了 `DepthTexture`；若驱动/版本组合下多重采样渲染目标的深度解析不生效（读出来恒为 0），遮挡判定会整体失效。`tools/rack3d-verify-v3.mjs` 的 **E 断言**就是这条的回归保险。

### 状态染色

- 高光/轮廓跟随 `selection` store 的选中真值（2D / 3D 共享），**不跟随弹窗**，关闭数据卡片后轮廓仍在。
- 状态染色：机身材质从基色向状态色按 `STATUS_TINTS` 强度插值，**每帧从基色出发**，避免多帧叠加漂移。强度：正常 `0.35` / 告警 `0.62` / 严重 `0.72` / 离线 `0.65`。
- 机身材质存**两级颜色**，缺一不可：
  - `userData.dataColour` = 数据里的原始基色（**不随主题变**）；
  - `userData.baseColour` = 当前主题下的机身色（由 `dataColour` 灰度化 + 明度收敛得到）。

  切主题时从 `dataColour` 重新折算 `baseColour`，再重跑一次 `setDeviceStatuses()`；若只存 `baseColour`，切主题后颜色会被反复灰度化而逐次漂移。

- 蓝色线框只染 `userData.rackTick === true` 的 U 位刻度线；否则会把线框叠加层一起染成高亮色。刻度线的"非高亮色"取自当前主题（`THEMES[theme].tick`），**不能写死**——否则切主题后会还原成暗色主题的刻度色。

### 场景元素摆放

- 机柜与其内部设备**视为一个整体，不可在 3D 内移动**（位置仍由 2D 布局决定）。
- 可摆放基础元素：立方体 / 球体 / 桌子 / 椅子。**优先地平面交互**，高度摆放不是高频行为，因此拾取直接与 `Plane(y=0)` 求交。
- 摆放模式：点击元素面板选中型号 → 点击地面落地；**若射线先命中机柜则拒绝落地** （避免把元素塞进柜体）。拖拽时临时 `controls.enabled = false`，且 `pointerdown/move/up` 监听**注册在 OrbitControls 之前**，否则轨道会抢事件。
- 选中元素显示浮动条：8 色调色板改色 + 删除。元素持久化在 `localStorage: rack3d_scene_props`。

### 渲染模式（三档，工具条上方分段控件）

| 模式 | 表现 | 用途 |
| --- | --- | --- |
| 实体 `solid` | 默认实体渲染，线框层隐藏 | 日常查看 |
| 线框 `wireframe` | 叠加蓝色线框（cyan `#8be9fd`，`opacity 0.5` + `AdditiveBlending` 叠加发光），材质保持实体 | 看清轮廓与结构 |
| 透视 `xray` | 叠加蓝色线框 + 机柜框架透明度降至 `0.2`、侧板 `0.08` | 看穿柜体，点选内部设备 |

透视模式下射线拾取会**跳过半透明件继续往后找**，因此能直接点中柜内设备；命中「不透明且不属于任何设备」的物体（立柱、顶底板）则视为遮挡并停止。

线框叠加层（`wireGroup` / `wireMaterials`）的 `LineBasicMaterial` 设 `opacity = 0.5` + `blending = AdditiveBlending`（叠加）：蓝色线框在实体之上呈"发光式"叠绘，而非普通半透明压暗。 `AdditiveBlending` 在 three.js 枚举值为 `2`（`NormalBlending = 1`），`applyTheme()` 只改色不改混合模式。

> ⚠️ **地面必须是无光材质 `MeshBasicMaterial`，不能用 `MeshStandardMaterial`。** 早期地面用 `MeshStandardMaterial`（受场景灯光影响），切视角/切主题时地面亮度会随打光忽明忽暗，与"地面色 == 背景色"的恒定观感冲突。改成 `MeshBasicMaterial` 后颜色只由主题决定， `applyTheme()` 里 `this.floor.material.color.setHex(p.floor)` 仍生效（基类 `Material.color` 不变）。

透明度由 `applyRackOpacity()` **统一按「渲染模式 + 是否选中了别的机柜」计算**：选中某个机柜时，其余机柜框架压到 `0.18`、侧板 `0.06` 且 `depthWrite = false` （突出当前关注对象，同时不让它们挡住轮廓判定）。这层归并是必要的——否则「切渲染模式」会覆盖掉「他柜压暗」，反之亦然。

### 场景主题（黑 / 白，工具条分段控件）

一键切换整套三维场景观感，**只改颜色与打光，不重建几何** （`setSceneTheme()` → `applyTheme()`）。配色风格对齐参考图「Future Smart Campus」：低彩度、明亮、影子很软，机身做灰度化，只保留状态色承担语义。

> **场景刻意不使用雾（`scene.fog = null`）**。本场景整体只有 ~1 米见方，任何有意义的 `fog near/far` 都会把机柜"洗"成背景色：暗色主题下等于给模型整体压暗，亮色主题下则把它冲淡。纵深层次改由地面网格 + 光照方向表达。实测去掉雾 + 强化半球光后， **暗色主题机身面板平均亮度 65.9 → 103.7（+57%）**、全模型平均亮度 53.3 → 86.8（+63%）。

| 项 | 暗色 `dark`（默认） | 亮色 `light` |
| --- | --- | --- |
| 视口背景（无雾） | `#191a21` | `#e9e9e9` |
| 地面底板 | `#191a21`（== 背景） | `#e9e9e9`（== 背景） |
| 网格 主线 / 次线 / 不透明度 | `#4a5364` / `#2f3644` / `0.3` | `#a4acb7` / `#c5cbd3` / `0.3` |
| 机柜框架 | `#828c99` | `#b2bac4` |
| 侧板 | `#39404c`（opacity `0.32`） | `#d6dbe2`（opacity `0.55`） |
| U 位刻度线 | `#4b5361` | `#c0c7d0` |
| 线框叠加层 | `#8be9fd` | `#0e7490` |
| 面板凹槽 / 灯座 | `#1b1f27` / `#2a2f3a` | `#7c848e` / `#9aa2ac` |
| 环境光 / 半球光 / 主光 / 补光（强度） | `0.72` / `2.8` / `2.2` / `1.45` | `1.0` / `2.3` / `1.9` / `1.0` |
| 半球光 天空色 / 地面色 | `#e6edfa` / `#59626f` | `#ffffff` / `#ced3da` |
| 机身灰度化 / 明度基准 | `0.85` / `0.72` | `0.88` / `0.88` |
| 框架金属度 / 粗糙度 | `0.35` / `0.6` | `0.06` / `0.82` |
| 机身金属度 / 粗糙度 | `0.12` / `0.6` | `0.04` / `0.62` |

主题选择持久化在 `localStorage: rack3d_scene_theme`（`view.svelte.ts`）。

> ⚠️ **半球光是"照亮暗部"的主力，比继续堆方向光有效得多。** 方向光只能照亮迎光面，背光面/底面会留死黑；`HemisphereLight` 用天空色照朝上的面、用**地面色**照朝下与背光的面，能整体托起模型的暗部。所以它的 `groundColor` 不能设得太暗——旧值 `#2b313c` 几乎等于"再压一层暗"，现已提到 `#59626f`。

> ⚠️ **金属度必须由主题决定，不能写死在材质里。** three.js 的 `MeshStandardMaterial` 在**没有环境贴图**时，金属度越高漫反射越少、镜面又无处可反射 → 直接渲染成近黑。这正是早期"整场景太暗"的主因。只调光强是治标不治本；**降低金属度**才是提亮材质的根本手段。早期暗色主题保留 `0.65` 是为了"近黑金属"的观感，但代价是整体发闷；现已降到 `0.35`（框架）/ `0.12`（机身），亮色主题更低（`0.06` / `0.04`）。

> ⚠️ `applyTheme()` 必须能**完整复原**受主题影响的每一层状态：灯光/地面/网格/框架/侧板/线框/面板凹槽/灯座/机身颜色，以及**活动机柜高亮**（`setActiveRack(this.activeRackId)`）和**遥测状态染色**（`setDeviceStatuses(this.lastStatuses)`）。因此 `setActiveRack()` 要记住 `activeRackId`、`setDeviceStatuses()` 要记住 `lastStatuses`，否则切主题会把高亮与状态一起弄丢。另外 `setRacks()` 重建场景后也要调一次 `applyTheme()`—— `applyTheme()` 只在构造期被 `buildEnvironment()` 调过，新建的材质不会自动套主题。

> ⚠️ 亮色主题下视口内的浮层（元素面板 / 提示 / 图例）也要一起提亮（`.rack3d-viewport.scene-light`），否则深色半透明浮层压在浅色场景上又脏又糊，深色文字（`--colour-text` 是浅色）在白色浮层上还会直接看不见。

### 三维内的二维数据卡片

- 锚点：设备**顶部前缘**（`deviceAnchors`），每帧用 `Vector3.project(camera)` 投影成画布 CSS 像素。
- 位置**在引擎侧夹取到视口内**，锚点上方空间不足时置 `flip = true`，卡片翻到设备下方。否则靠近边缘的设备会把卡片顶出面板，被 `.rack3d-panel` 的 `overflow: hidden` 裁掉。
- 内容：状态点 + 名称 + 机型/U 高/安装面/所属机柜 + 链路状态与数据质量徽标 + 绑定指标明细。明细改为**行式布局**（左粗标签 / 右对齐数值），并附：第一个数值指标的**进度条**（宽度 = 当前值 / 阈值满量程）、第一个攒够 ≥2 个采样点的指标的 **SVG 折线图**（宽度 200 / 高 40）。
- 折线数据来自遥测 store 的**环形缓冲** `history`（每资产每指标保留最近 48 点， `HISTORY_LIMIT = 48`；数值指标在 `commitFrame` 时入队）。
- **未绑定的设备显示提示文案，绝不显示假数据。**
- 组件侧用 `onFrame` 回调 + `>0.5px` 阈值过滤，避免每帧触发 Svelte 更新。

### 配色（与设计系统统一）

面板边框 `--colour-border`、标题 `--colour-text`、关闭按钮 `--colour-text-muted`（悬停转 `--colour-text`）、工具条按钮 `--button-bg`、选中态 `--colour-selection`。 **不使用告警红** —— 红色只保留给「严重」状态与链路异常徽标，避免与状态语义混淆。

### 状态色

| 状态   | 色值      |
| ------ | --------- |
| 正常   | `#3ddc84` |
| 告警   | `#e0b341` |
| 严重   | `#e05252` |
| 离线   | `#6b7280` |
| 未接入 | `#5a6478` |

---

## 六、对上游文件的最小改动清单

改动全部为"接入点"，逻辑均在 Rack3D 命名空间内：

| 文件 | 改动 |
| --- | --- |
| `src/main.ts` | 挂载后调用 `initI18n()`（+2 行） |
| `src/App.svelte` | 引入并挂载 `Rack3DViewer` + `3D` 启动角标 + 样式 |
| `src/lib/stores/ui.svelte.ts` | `SidePanelTab` 增加 `"telemetry"` 及校验 |
| `src/lib/components/SidePanel.svelte` | 三页签标签/焦点映射 |
| `src/lib/components/SidePanelContent.svelte` | 新增 Telemetry 页签 Trigger 与 Content |
| `package.json` | 增加 `three`、`@types/three` |

---

## 七、上游同步策略

```bash
git remote add upstream https://github.com/RackulaLives/Rackula.git   # 若可直连
git fetch upstream && git rebase upstream/main
```

Rack3D 代码集中在 4 个自有目录，上游冲突面仅限上表 6 处接入点，季度评估一次即可。

---

## 八、HD 第 31 轮：静态机柜件合并、重建防抖与共享实例批

### 需求与实现

- **机柜非设备件合并**：框架 / 侧板 / 顶底板按材质烘成少量 Mesh，门把手 / 百叶 / 散热孔按材质合并；门把手保持独立以保留拾取；移除「侧板隐藏」按钮，机柜外观恒显。A/B：`?noStaticMerge=1`。
- **2D 变更导致 3D 卡死**：`Rack3DViewer.svelte` 对 `layoutSignature` 的重建加 90ms debounce，并在组件卸载时清理 timer；`clearRacks()` 改为共享资源去重 dispose，避免反复重建时重复释放或遗漏纹理。连续移动 / 删除 / 新建的重建次数从 12 次降到 2 次。
- **deviceShell / 壳体件实例化**：扩展 `batchStaticDeviceDetails()`，允许无 `mergedDetail` 标记但几何重复的设备壳体、PCB、导轨、连接器等按几何 + 材质指纹进入共享实例批；轮廓代理只给原代理件，不覆盖 `deviceMeshes`。A/B：`?noShellBatch=1`。
- **状态 / 动画件实例化**：`bayHandleMount` 进入共享批；拔出态透明拾取盒改为共享池，按 `source.visible` 逐桶切换 `batch.visible` 并零缩放收起，全部隐藏时不产生 draw call。A/B：`?noPlaceholderPool=1`。

### 实测结果

| 场景 | 默认 | `?noStaticMerge=1` | `?noShellBatch=1` | `?noPlaceholderPool=1` |
| --- | --: | --: | --: | --: |
| 关门未选中 | 41 | 53 | 41 | 41 |
| 开门未选中 | 151 | 163 | 360 | 151 |
| 开门近景选中设备 | 136 | 147 | 316 | 136 |
| 开门整柜选中 | 152 | 168 | 332 | 152 |

- 第 30 轮基线开门 372 / 近景 327 → 第 31 轮默认 151 / 136。
- `perf_instancing`：开启 153 calls / 152 meshes，关闭 536 calls / 479 meshes，节省 383 calls / 327 meshes。
- `verify_round30`：19 个共享批、287 个共享实例、1 个灯池网格、3 个 LAN 池网格；插拔动画跟随、拔出收起、LAN alpha、无浏览器错误全部通过。
- `verify_round19–30` + `perf_vertex_merge` + `perf_instancing` 共 14 个脚本全部 exit=0；`npm run check` 0 error / 0 warning。

### 补充修复：创建/修改设备后重开 3D 卡住

- 现象：2D 创建或修改空开后重新打开 3D 视窗，渲染看起来停住。脚本复现确认 WebGPU 后端仍在出帧，但重开时会叠加一次过期重建：面板关闭期间 `layoutSignature` 变化排入的 debounce 定时器，在重开后与 canvas effect 的同步 `rebuild()` 撞在一起，且可能落在 `renderer.init()` 期间。
- 修复：`scheduleRebuild()` 在 `controller` 为空时直接不排队；canvas effect 创建新控制器前清理遗留 timer；几何重建 effect 不再因 `sceneToken` 追加延迟重建（控制器创建时已同步 rebuild）。
- `_diag_layout_rebuild.mjs` 扩展为断言脚本：覆盖关闭面板 → 创建/改名/改色/改导轨位置空开 → 重开 3D → 3D 打开状态下再次创建/修改空开。`reopenKeepsRendering` / `openEditKeepsRendering` / `noBrowserErrors` 全部通过，WebGPU 后端确认。

---

## 九、HD 第 32 轮：横轨位移快速路径、默认正交与首屏预热

### 需求与实现

- **横轨空开位移 100% 卡住**：诊断 `_diag_rail_move.mjs` 把尖峰定位到「首次把柜内细节显示出来的那一帧」——WebGPU 在 600–930ms 内编译渲染管线；横移本身的全量 `setRacks()` 还要 150–260ms。`setRacks()` 新增 `tryApplyRailDelta()`：布局快照对比后若**只有 `rail.xStartMM` 变化**，只平移对应 `railGroup` / anchor / 线框并重算共享实例矩阵，不再重建机柜。诊断探针新增 `lastSetRacksFastPath` / `railFastPathCount`。
- **默认视角改正交**：`view.svelte.ts` 默认值由 `perspective` 改为 `ortho`；`rack-scene.ts` 构造器直接以 `simOrthoCamera` 为当前相机，修掉「mode=ortho 但 camera=perspectiveCamera」导致首屏相机距离设定不生效、必须切一次透视才正常的 Bug。
- **首屏 / 重建后管线预热**：`renderer.init()` 后调用 `warmPipelines()`，临时显示所有 `lodContent` 并 `compileAsync()`，期间用 `renderPaused` 暂停出帧，完成后恢复 LOD 再渲染；全量 `setRacks()` 也在微任务里排队一次预热。避免「第一次点击设备 / 第一次开门」才编译管线造成 500ms+ 卡帧。
- **透明度状态更新**：`applyRackOpacity()` 改走 `setMaterialOpacityState()`，只有 `transparent` / `depthWrite` 真变化时才 `needsUpdate=true`，避免选中和开门时把上百材质标脏触发 WebGPU 管线重编译。
- **柜顶标签不再参与拾取**：低 FOV 正交模拟下名称 Sprite 会覆盖大片画面，`hitTestRacks()` / `debugProbe()` / 双击空白 / 摆放 blocker 统一排除 `Sprite`，避免空白点击被误判为命中机柜。

### 实测结果

| 指标 | 修复前 | 修复后 |
| --- | --: | --: |
| 选中 + 横移后最慢渲染帧 | 930.6ms | 33.0ms |
| 横移触发的 `setRacks()` | 206.9ms | 2.2ms（快速路径） |
| `hitTestRacks()` 中位 / 最大耗时 | — | 0.3ms / 2.1ms（30 次采样） |
| 首屏相机 | mode=ortho 但需切一次透视才生效 | 直接 `mode=ortho`、FOV 8°、minDistance 3m |

- 点击拾取是 `pointerdown / pointermove / pointerup / dblclick` 事件驱动，不在每帧渲染循环里；生产路径单次射线耗时 0.3ms 量级，不是当前瓶颈，`debugProbe()` 的高成本只属于 E2E 诊断路径，暂无优化必要。
- 历史脚本随默认正交口径同步：`verify_round23.mjs` 新增首屏相机断言；`verify_round22/26/27.mjs` 在需要透视构图的段落显式切回透视。`_diag_layout_rebuild.mjs` 新增 `selectedRailMoveUsesFastPath` / `selectedRailMoveNoLongFrame` 断言。
- 最终回归：`verify_round19–30`（12 个）、`perf_vertex_merge`、`perf_instancing`、`_diag_layout_rebuild` 共 15 个脚本全部 exit=0；`npm run check` 0 error / 0 warning。

---

## 十、HD 第 33 轮：首屏 MRT 预热、横轨实例同步与空开动画可读性

### 1. 正交模式首屏空白（真正根因）

- 现象：首次打开 3D 视窗，正交模式整块空白，切到透视就正常；再切回正交也正常。
- 排除项：draw call、`visibleMeshes`、相机图层、Pass/Outline/GTAO 的相机引用与投影矩阵都一致；关 GTAO、只输出主通道颜色仍空白；绕过后期直接 `renderer.render(scene, camera)` 则正常。
- 真正根因：第 32 轮新增的 `warmPipelines()` 在**默认单颜色附件**状态下调用 `compileAsync(scene, camera)`。WebGPU 缓存了只有 fragment output 0 的材质管线；主通道实际是 `mrt({output, normalView})` 双附件，后续渲染时校验失败（`Color target has no corresponding fragment stage output` / `Invalid CommandBuffer`），帧被整体丢弃。这个坑只在首屏预热路径出现，所以「切一次相机模式」能绕开。
- 修复：预热前临时把 renderer 的 renderTarget / MRT 切到 `scenePass.renderTarget` 与 `scenePass._mrt`，`compileAsync()` 结束后恢复；`?noWarm=1` 保留 A/B。`resize()` 里关于「GTAO 投影导致空白」的旧猜测注释已更正。
- 验证：`_diag_ortho_clean.mjs` 干净会话不注入任何渲染干预，断言两种模式都出帧、无 MRT 管线警告；`_diag_ortho_blank.mjs` 保留 A/B 分段（关 GTAO / 纯主通道 / 直接渲染 / 手动合成）供复查。

### 2. 空开横移后 3D 不同步

- 诊断 `_diag_rail_sync.mjs`：移动 9mm 后 anchor、轮廓代理、可见组都 +0.009，但共享实例矩阵仍停在旧位置——只有轮廓跟着走，实体没跟上。
- 根因：`batchStaticDeviceDetails()` 只登记 `noInstancing` 祖先（板卡 cardGroup）内的实例；导轨器件挂在各自 `railGroup` 下，横轨快速路径平移了父组，静态烘焙的实例矩阵却不会重算。
- 修复：只要 `instanceColorEnabled`，所有带 `deviceId` 的共享实例都登记 `parent / localMatrix / centreOffset`；`updateSharedDetailInstances()` 在横轨快速路径与动画状态变化时统一重算。多出的矩阵计算只发生在状态变化，不在每帧。
- 断言：`sharedInstancesSynced` 检查每个实例 X 位移都等于 `(afterRailX - beforeRailX) / 1000`。

### 3. 空开开关动画「失效」

- 实测链路并没有断：点击弹窗按钮后 `custom_fields.simState.on=false`、拨杆 `rotation.x` 从 -0.52 到 +0.52、状态窗由绿变灰、渲染帧持续增长。
- 真正问题是观感：`BREAKER_SIM_MS=450ms` 叠加 `cubic-bezier(0.16,1,0.3,1)`，约 200ms 就走完九成行程，看起来像瞬间跳变。
- 修复：时长改为 1200ms，保留既定 ease-out 曲线。`_diag_breaker_anim.mjs` 先在横轨上移动空开再切换，断言中间姿态（`progress` 在 0.05–0.95 之间且角度严格位于起止值之间）、指示色跟随、2D 状态写入、持续出帧、无浏览器错误。

### 补充回归：非板卡设备选中与空开状态窗

- 把动态实例登记条件放宽时，原实现在登记后直接 `continue`，顺带跳过了共享批的**轮廓代理**创建。板卡故意不建代理（沿用完整 cardGroup），但导轨器件 / 空开等设备的可见件已被合批，`deviceMeshes` 失去代理后就没有可描边、可聚焦的实体，表现为「点击空开不聚焦、无高光」。
- 修复：登记实例后不再 `continue`，仍按 `outlineProxy` 决定是否建代理；非板卡设备重新建立代理并登记进 `deviceMeshes`。
- 同时暴露一个次生问题：`deviceMeshes` 变成代理后，横轨快速路径只平移了代理，共享实例的真实父组（railGroup）没动，可见实体又停在旧位置。新增 `deviceModelGroups` 单独记录 register() 时的真实父组，快速路径同时平移代理与真实父组（用 Set 去重）。
- 空开状态窗指示灯：窗口 mesh 进共享批后，状态切换只改到不再被渲染的原材质，而且批材质共享会把整批染成同色。修复为批材质克隆成白色基色，每台设备的颜色走 `instanceColor`；`SharedDetailBatch.indicatorInstances` 记录 deviceId→index，`setSharedIndicatorColour()` 在切换时只写对应实例，并把它登记进 `detailMaterials` 以保留整柜透明度同步。
- `_diag_breaker_regress.mjs` 断言：空开有几何代理、轮廓目标包含该设备、选中后相机推近、拨杆角度翻转、自身 `instanceColor` 由绿变灰且其它空开不变、持续出帧、无浏览器错误。

### 回归

- `verify_round19–30`（12 个）、`perf_vertex_merge`、`perf_instancing`、`_diag_layout_rebuild`、`_diag_ortho_clean`、`_diag_rail_sync`、`_diag_breaker_anim`、`_diag_breaker_regress` 共 19 个脚本全部 exit=0。
- `npm run check`：0 error / 0 warning。
- 单轮批量回归中 `verify_round25.mjs` 偶发 exit=1：采样窗口落在预热 / 首屏 LOD 切换期，`mainCalls` 出现 0→9→41 的中间态。脚本改为等 `frameCount` 与 `renderCount` 都 >6 并再等 600ms 后采样、前两帧丢弃；连续重跑稳定全绿。

### 第 33 轮再补充：拨杆动画、线框透明度与板卡排序

- **拨杆不转**：拨杆三个零件进了共享实例批，动画只改 `leverPivot.rotation.x`，批内实例矩阵没重算。`stepSimAnimations()` 新增 `breakerChanged`，在拨杆动画帧同样调用 `updateSharedDetailInstances(runtime)`（板卡专属的图集 / 灯池 / 网口池更新仍只在 `cardChanged` 时跑）。`_diag_breaker_anim.mjs` 增加 `batchedLeverFollowsPivot` 断言，直接比对拨杆实例矩阵在动画中发生变化。
- **线框太淡**：用户截图中的淡蓝线是线框叠加层（不是粉色选中描边）。`wireMaterial.opacity` 由 0.5 提到 0.8，保留 Additive 混合与 `depthWrite=false`。`_diag_breaker_regress.mjs` 断言 `wireOpacity80`。
- **板卡坞排序不同步**：`layoutSignature` 只含 id / position / face / type / 颜色 / 名称 / railX；板卡子设备的 `position` 常同为 0，2D 交换 `slot_id` 后签名不变，3D 不重建。签名补上 `container_id` 与 `slot_id`。`_diag_card_reorder.mjs` 实测两张卡锚点 X 由 -0.33687 / -0.27562 互换为 -0.27562 / -0.33687，且 `setRacks` 调用次数 +1。
- 本轮最终 20 个脚本全部 exit=0；`npm run check` 0 error / 0 warning。

## 十一、HD 第 34 轮：2D 改色隔离、FPS 抖动定位与整卡渐隐

### 1. 2D 改色不再同步 3D

- 用户复现：在右侧属性面板改空开颜色后，3D 视窗卡死。根因是 `layoutSignature` 把 `colour_override` 也算进几何签名，每次颜色变化都触发 `setRacks()` 全量重建并重新编译 WebGPU 管线。
- `Rack3DViewer.svelte` 的签名移除 `colour_override`；导轨器件（空开 / 电源）的 3D 机身在 `buildRailObject()` 改为按 slug 取实物色（`hd-psu*` = `#23272e`，其它 = `#e8eaee`），不再读取 2D 覆盖色。板卡前面板本来就是固定 `#23272e`，保持不受 2D 影响。
- 探针新增 `setRacksCount`；`_diag_round34.mjs` 断言改色前后该计数不变且 `renderCount` 继续增长。实测 1 → 1，帧 22 → 24。

### 2. FPS 波动结论

- HUD 增加 `renderMs / renderMsAvg / renderMsMax`，区分「rAF 掉帧」和「重绘次数变多」。`?noBlink=1` 可关闭灯闪烁做 A/B。
- 干净静止态实测：默认 rAF ≈ 60 FPS、重绘 4.3/s、单帧渲染 4.2ms；关灯闪烁后重绘 0/s、rAF 仍 ≈ 60 FPS。说明灯闪烁只触发约 4 次/s 的按需渲染，不是静止态掉帧主因；用户截图里的 3 FPS 与改色触发的全量重建 / 管线编译吻合，已随第 1 条修复。

### 3. 副本短命名

- `default-names.ts`：`withCopySuffix("空开")` → `空开1`，再复制 `空开1` → `空开2`；布局库 `copySuffix(n)` 直接返回数字。`layouts-library.ts` 注释同步。

### 4. 空开底部圆柱角度

- 旧实现把圆柱底座挂进 `leverPivot`，分闸/合闸时跟着转 ±0.52rad，圆形端面倾斜。现在底座留在 `railGroup`，只让摇臂和橙色端帽随 pivot 转；`DeviceSimRuntime.basePart` 与探针 `baseRotationX` 供断言。实测切换过程中 `rotationX` -0.52 → 0.267，底座恒为 π/2。

### 5. 板卡整卡渐隐

- 共享批材质不能逐卡改 opacity，旧实现只把 `fadeMaterials` 里的非共享材质淡出，PCB / 壳体仍实心。现在每个共享 detail 批挂 `batchAlpha` 实例属性，`opacityNode = batchAlpha × materialOpacity`，`DeviceSimRuntime.fadeOpacity` 在动画帧写入逐实例 alpha。批处理材质统一改为 `MeshStandardNodeMaterial` 并加入 `detailMaterials`，保持降透明 / xray 链路。
- `_diag_round34.mjs` 实测：拔卡中段 `sharedDetailAlphaMin=0.064`、材质 opacity=0.064，结束为 0；插入可恢复。

### 回归

- 新增 `_diag_round34.mjs`，并修复 `verify_round22.mjs` 空白点扫描：透视复位后固定拉远到 30m 再扫描，避免偶发找不到空白点。
- 21 个 E2E 脚本（round19–30 + perf×2 + 8 个诊断脚本 + round34）全部 exit=0；`npm run check` 0 error / 0 warning。

---

## 十二、HD 第 35 轮：板卡换槽局部同步、Outline 强度与正交动画同步

### 1. 板卡横向换槽不再全量重建

- 用户反馈：板卡位置横向改动会卡很久，局部修改不应整柜重建。
- `rack-scene.ts` 新增 `tryApplyCardSlotDelta()`：仅当除 `cardSlotCol` 外其余场景字段一致时，直接平移 `deviceMeshes` / `deviceModelGroups` / `deviceAnchors` / 线框，并重算共享实例、文字图集、灯池、网口池与占位池；`setRacks()` 内先尝试该路径，命中即 return。
- 稳定键 `cardSlotStableRackKey()` 对设备字段排序并过滤 `undefined`，避免 2D 重建对象时属性顺序或 JSON 克隆丢字段造成误判。
- 诊断 `_diag_round35.mjs`：换槽后锚点 X 由 -0.33687 / -0.27562 互换，`cardSlotFastPathCount` 0 → 1，`setRacksCount` 保持 1，渲染继续。
- `_diag_card_reorder.mjs` 旧断言「`setRacks` 调用 +1 = 重建」已改为新口径：局部路径 +1、全量 `setRacksCount` 不增加。

### 2. 选中高光确实改的是 Outline 本体

- 此前只提高过线框透明度；本轮直接把 `OUTLINE_ALPHA` 1.25 → 2.2、`OUTLINE_OCCLUDED_ALPHA` → 1.3，可见段与被遮挡段同步增强，保持 `edgeGlow=0`、4px 实线。
- 探针暴露 `outlineAlpha` / `outlineOccludedAlpha`；`verify_round24/26/28` 与 `_diag_round35` 均按新数值断言通过。

### 3. 正交聚焦与开门动画同步

- 新增 `FRAMING_TWEEN_MS = 500` 与 `easeOutCubic()`；相机正交/透视补间与门动画共用同一时长和缓出曲线。`DoorRuntime` 增加 `from / startedAt / duration`，开门、关门、互斥关门统一走该曲线，不再用指数 lerp。
- `debugProbe().doorAnimation` 暴露进度 / 起止角 / 动画中标记；进度计算改用 `Math.abs(openAngle)`，避免门角为负时显示 0。
- `_diag_round35.mjs` 实测中段门进度 0.411、相机进度 0.406、同步误差 0.005；结束时门进度 1 且 `doorAnimating=false`。

### 4. 回归与测试口径同步

- 按需渲染下静止态不应持续重绘：`verify_round25.mjs` 等待条件改为「首帧 renderCount > 0」，后续采样显式触发重绘；`_diag_round34.mjs` 的改色断言由 `afterFrames > beforeFrames` 改为 `>=`；`_diag_ortho_clean.mjs` 出帧断言改为首屏 2 帧、切模式后再加 1 帧。
- `src/tests/layouts-library.test.ts` 的副本命名断言同步为 `<base>1` / `<base>2`，与用户要求的短命名一致，15/15 通过。
- `npm run check`：0 error / 0 warning。第 19–30 轮、round34/35、性能与全部诊断 E2E 脚本均 exit=0。

---

## 十三、HD 第 36 轮：机柜增删与元素复制不再重复预热卡死

### 1. 现象与根因

- 用户反馈：新建 / 删除整个机柜、复制机柜或元素后，3D 视窗会卡死很久。
- 诊断 `_diag_rack_lifecycle.mjs` 实测：全量 `setRacks()` 本身只要 140–430ms，但每次重建末尾都会 `queueMicrotask(() => warmPipelines())`；`warmPipelines()` 置 `renderPaused=true` 并 `compileAsync()`，三次操作分别耗时 1256.7 / 1663.3 / 2323.5ms，期间没有任何渲染。这才是用户感知的「卡死」。
- 首屏预热是必要的（避免近景首次选中编译），但 WebGPU 管线按 shader + vertex layout 缓存，同一渲染器里重复创建 Material 实例并不需要重新编译。原注释写「只跑一次」，实际每次全量重建都会跑。

### 2. 修复

- `rack-scene.ts` 新增 `warmDone`：首个 controller 成功预热一次后，后续 `warmPipelines()` 直接返回并累加 `warmSkipped`；重建期间排队的预热也直接丢弃，不再二次 `compileAsync`。
- 关闭 3D 面板会销毁 controller，重开时新 controller 的 `warmDone=false`，仍会预热一次；`?noWarm=1` 行为不变。
- 探针新增 `warmCount / warmLastMs / warmTotalMs / warmSkipped / warmDone / renderPaused`，便于区分「重建慢」和「预热暂停渲染」。

### 3. 验证

- 新增 `_diag_rack_lifecycle.mjs`，覆盖 addRack / deleteRack / duplicateRack / duplicateDevice 四条 2D 路径。
- 修复前：每次操作 `warmDelta=1`、稳定耗时 1.8–3.4s；修复后：`warmDelta=0`、稳定耗时 0.14–0.79s，每次只做一次全量 `setRacks`，渲染立即恢复，最终 `warmCount=1`、`warmSkipped=4`。
- `_diag_layout_rebuild.mjs`：首次选中近景仍会一次性编译轮廓/后处理管线（实测 1128ms），第二次同设备移动仅 8.9ms。断言改为对第二次移动判定长帧，避免把一次性编译误判为局部同步卡死。
- `_diag_ortho_blank.mjs` 等待条件改为按需渲染口径（`renderCount > 0`），不再要求静止态 `frameCount > 2`。
- `npm run check`：0 error / 0 warning；第 19–35 轮、性能与全部诊断 E2E 脚本均 exit=0。

---

## 十四、HD 第 37 轮：ECS-lite 渲染实体表与系统管线

### 1. 决策边界

参考 bitECS 0.4.0 后没有整体引入 bitECS：它是约 5KB 的 SoA ECS 存储/查询库，不负责 Three.js 渲染、InstancedMesh 上传或 LOD。当前项目已完成最值钱的部分（实例池、共享 detail、文字图集、按需渲染），因此本轮只抽取轻量 ECS-lite，不把 bitECS 依赖加入 `package.json`。

边界保持不变：2D layout store 是唯一真相源；ECS-lite 只保存 3D 渲染投影，不反向修改 2D，不创建 Mesh / Material，不触发 WebGPU 管线变化。

### 2. 新增模块

- `src/lib/three/ecs/ecs-lite.ts`
  - SoA 平行数组：`Transform / Velocity / Motion / State / Render / Hierarchy` 组件。
  - `EcsLiteWorld`：`uuid ↔ eid` 稳定映射、kind 升级、位置增量、motion 推进、渲染脏位、统计探针。
  - `advance()` 即 motionSystem：统一推进 `rawTime / progress / moveEased / fadeEased / done`，只写组件数组。
- `src/lib/three/ecs/easing.ts`
  - 从 `rack-scene.ts` 抽出 `cubicBezierEase()`，ECS 系统与现有动画路径共用同一条曲线，避免两处实现漂移。
- `src/tests/ecs-lite.test.ts`
  - 覆盖稳定 id、位置增量累积、motion 推进与脏位、动画完成收口，4/4 通过。

### 3. 接入点

- `setRacks()` 为每个设备登记 ECS 实体；`clearRacks()` 重置 world，避免全量重建后 id 泄漏。
- `tryApplyRailDelta()` / `tryApplyCardSlotDelta()` 在平移真实对象的同时调用 `applyTransformDelta()`。
- `setDeviceSimStates()` 启动状态动画时调用 `startMotion()`：空开/板卡复用设备实体，LAN 口使用独立 `rack:device:lan:port` 实体。
- `stepSimAnimations()` 由 ECS motionSystem 提供动画进度，并用 `RenderDirtyBit` 决定是否刷新文字图集、灯池、插座池、网线池、占位池和共享 detail 实例批。
- `?noEcs=1` 保留旧本地取值口径 A/B；ECS 组件仍记录数据。
- `debugProbe().ecs` 暴露 `entities / activeEntities / activeMotions / systemTicks / motionWrites / transformWrites / stateWrites / lastAdvanced / renderDirty / resets`。

### 4. 验证

- `npm run check`：0 error / 0 warning。
- `src/tests/ecs-lite.test.ts`：4/4 通过。
- 新增 `tools/hd-models/_diag_ecs_lite.mjs`：真实浏览器里横移空开后 ECS transform.x +0.009、transformWrites +1；分闸后 stateWrites +1、activeMotions 1→0、中间姿态可见、渲染继续、无浏览器错误，全绿。
- 关键回归：`_diag_rack_lifecycle`、`_diag_layout_rebuild`、`_diag_rail_move`、`_diag_breaker_anim`、`_diag_breaker_regress`、`_diag_card_reorder`、`_diag_round34/35`、`_diag_ortho_clean`、`perf_instancing` 全部 exit=0；实例化仍为 154 calls vs 534 calls，节省 380 calls / 324 meshes。

---

## 十五、HD 第 38 轮：复制导轨架容器不再触发 NodeBuilder 重编译

### 1. 现象与根因

- 用户反馈：复制整个「含空开的导轨架容器」后，页面会卡住很久。
- 新增 `tools/hd-models/_diag_container_copy.mjs`，用真实悬浮工具条 UI 按钮复现，并用 CDP CPU Profiler + `NodeBuilder.build()` / `renderer._nodes.getForRender()` 埋点拆时间。
- 实测：点击动作仅约 19–38ms，2D `duplicateDevice()` 正常，全量 `setRacks()` 约 170–270ms，`warmDelta=0`；真正卡点在重建后的首帧 `renderFrame()`，修复前达到 850–1100ms。
- CPU 热点集中在 `three/webgpu` 的 `NodeBuilder.build / getNodeChildren / build`。一次容器复制触发 34 次 `NodeBuilder.build`（约 900ms），其中 24 次来自新建共享 detail 实例批的 `MeshStandardNodeMaterial`。
- 根因：`RenderObject.getMaterialCacheKey()` 会把 `InstancedMesh.uuid` 编进节点缓存键；每次全量重建都给实例池分配随机 uuid，旧材质 `dispose()` 又会删掉 `nodeBuilderCache`，导致所有实例批重新构建节点图和着色器。第 36 轮的 `warmDone` 只挡住重复 `compileAsync()`，不覆盖这条路径。

### 2. 修复

- `rack-scene.ts` 新增 `stableInstancedUuid(key)`：共享 detail 批、透明占位池、文字图集、灯池、LAN 池、插座池的 `InstancedMesh` 都按「机柜 id + 桶指纹」写稳定 uuid；跨重建直接命中 `renderer._nodes.nodeBuilderCache`。
- 新增 `sharedBatchMaterialCache` / `sharedLanPoolMaterialCache`：共享 detail 批与 LAN 池材质按 rackId + 材质指纹复用；`sharedLampInstancedMaterial` 改为全场景单例。
- `clearRacks()` 的 `collectMaterial()` 跳过 `sharedBatchCache` / `sharedPoolMaterial`，避免旧场景释放缓存材质；`dispose()` 时统一释放这些缓存。
- `debugProbe().sharedBatchMaterial` 暴露 `size / hits / misses`；诊断脚本输出 CPU 热点、NodeBuilder 构建次数与 renderObject 缓存命中明细。

### 3. 验证

- `_diag_container_copy.mjs`：修复前首帧 `renderFrame≈950ms`、`NodeBuilder.build=34`、稳定耗时 1.3–1.9s、最大帧间隔 1.8s；修复后 `renderFrame≈150ms`、`NodeBuilder.build=6`、稳定耗时约 620ms、最大帧间隔约 462ms，`warmDelta=0`、无浏览器错误。剩余 6 次重编译来自门/外壳普通材质、文字图集与精灵，不再构成「卡住很久」。
- `npm run check`：0 error / 0 warning；`src/tests/ecs-lite.test.ts` 4/4 通过。
- 回归：`_diag_rack_lifecycle`、`_diag_ecs_lite`、`_diag_breaker_regress`、`_diag_round34`、`verify_round25`、`verify_round29`、`verify_round30` 均通过；容器复制、灯/LAN/共享 detail 动画与绘制调用断言保持全绿。

---

## 十六、板卡换槽路径复测与 ECS 决策边界

### 1. 三条换槽路径实测

- 新增 `tools/hd-models/_diag_card_slot_move.mjs`，覆盖：
  1. 拖到已有模块触发的 `swapContainerChildren`
  2. 内部模块编辑条 / `moveDeviceToSlot`
  3. 选中板卡后走真实动作调度的 `move-container-child-right`
- 当前代码下三条路径均满足：
  - `cardSlotFastPathCount +1`，`setRacksCount` 不变，没有全量 `clearRacks()` / 重建。
  - 2D `slot_id` 变化后，3D `deviceAnchors` 的 X 立即同步。
  - 首帧 `renderFrame` 约 **7–46ms**；NodeBuilder 累计约 **0–12ms**（来自首次选中 / 轮廓小图，不是实例批重编译）。
  - 无 200ms 以上长任务，无浏览器错误。
- `npm run check` 0 error / 0 warning；`_diag_round35`、`_diag_card_reorder`、`_diag_container_copy` 同时通过。

### 2. 为什么「2D 修改」会反复牵连 3D

链路是：

```text
2D layout store 变更
  → Svelte effect 计算 layoutSignature
  → Rack3DViewer 调 inst.setRacks(sceneRacks)
  → 命中 / 未命中局部快速路径
  → 未命中时 clearRacks() 重建 Mesh / Material / InstancedMesh
  → WebGPU 首帧重建 NodeBuilder / shader 管线
  → 用户感知为「3D 视窗卡死」
```

所以卡顿不是 2D 数据本身慢，而是「3D 是否必须重建 GPU 对象」决定的。过去几轮修复都在收敛这条链路：横轨位移、板卡换槽、容器复制分别补了局部路径；`warmPipelines` 只预热一次；实例池固定 uuid、材质按指纹复用，避免 NodeBuilder 反复重建。

### 3. 是否要全量 ECS

结论：**不要全量替换成 bitECS / 不要用 ECS 接管 2D store；继续扩展 ECS-lite 作为 3D 投影层。**

理由：

- bitECS / 任何 ECS 只管理组件数组和 system 调度，不负责 Three.js 的 `InstancedMesh` 上传、LOD、NodeBuilder / WebGPU 管线缓存。当前反复出现的卡死根因在 GPU 对象重建，不在「实体遍历慢」。
- 当前 ECS-lite 已覆盖 motion / transform 增量；下一步有效方向是让**所有设备 3D 对象常驻**，新增 / 删除才创建或销毁，换槽 / 横移只写 transform、visible 和 instance buffer。
- 全量 ECS 反而会增加一层状态复制和同步口径，如果 2D store 不再是真相源，撤销 / 布局持久化 / 导入导出都要重做，风险远大于收益。
- 升级阈值：单场景 >50 机柜、>5000 设备、>1000 同时动画实体，或 profile 显示 ECS 数组更新 / 矩阵写入成为 p95 热点时，再考虑引入更完整的 ECS 存储。

---

## 十七、HD 第 40 轮：板卡指示灯闪烁修复

### 1. 现象与根因

- 用户反馈「板卡模型的指示灯也没有动画了」。新增 `tools/hd-models/_diag_light_blink.mjs`，采样 `runtime.boardLights` 中 `blinkHz > 0` 的灯，记录 `blinkOn`、灯光 `instanceColor.array` 与 `renderCount`。
- 修复前：99 个闪烁灯，`changingLights=0`、`renderDelta=0`，即颜色完全不变、也不驱动按需重绘。
- 根因在 `src/lib/three/rack-scene.ts` 的 animate 循环直接读 `this.clock.elapsedTime`。`THREE.Clock` 的 `elapsedTime` 字段不会自行推进，只有调用 `getElapsedTime()` / `getDelta()` 才更新；因此闪烁相位计算 `Math.sin(t * Math.PI * 2 * hz)` 永远相同，`markDirty()` 不触发。

### 2. 修复与验证

- 将 animate 循环统一改为：

  ```ts
  // THREE.Clock.elapsedTime 只有调用 getElapsedTime()/getDelta() 才推进；
  // 直接读字段会永远停在 0，灯闪烁因此不再触发。这里统一推进一次。
  const t = this.clock.getElapsedTime();
  ```

- 修复后 `_diag_light_blink.mjs`：`changingLights=32`、`renderDelta=4`，绿灯 1Hz / 红灯 2Hz 相位翻转时只改 `instanceColor` 并请求一帧，静止态仍不是 60fps 常驻重绘。
- `RACK3D_QUERY='?noBlink=1'` A/B 复验：`noBlink=true`，颜色不变化、无额外重绘，断言全绿。
- `npm run check`：0 error / 0 warning；`_diag_card_slot_move`、`_diag_container_copy`、`verify_round25` 保持通过。

---

## 十八、常驻 3D 投影实体实施方案（ECS-lite 第二阶段）

> 本节是后续实施路径，不代表已经落地；当前代码仍以 `setRacks()` 全量重建为兜底、局部快速路径为优化。

### 1. 目标边界

- 2D layout store 仍是唯一真相源；ECS-lite 只保存 3D 渲染投影，不反向写 2D，不接管撤销 / 持久化 / 导入导出。
- 每个 2D 设备对应一个长期存在的投影实体：`new/delete` 才创建 / 销毁；换槽、横移、状态变化只写 `transform / visible / instance buffer`。
- 直接收益是把「2D 变更 → `clearRacks()` → WebGPU 对象 churn → NodeBuilder 重编译」从常态降为异常路径。

### 2. 实体键与生命周期

- 统一键：设备 `rackId:deviceId`，容器子设备 `rackId:containerId:deviceId`，LAN `rackId:deviceId:lan:port`，透明占位 `rackId:deviceId:slot`。复制产生新 2D UUID，因此自然是新实体；撤销 / 重做保留 UUID，因此实体不变。
- `ecs-lite.ts` 需补 `deactivate(key)` / `release(key)` 与 generation：删除设备先把实体置为 inactive 并隐藏实例，不立刻释放 InstancedMesh / Material；只有机柜删除、布局切换或 viewer 销毁时才真正回收该柜资源池。
- `reset()` 不再由普通 `clearRacks()` 调用，只在 viewer 生命周期结束时调用，避免设备 id 与实例槽位无谓抖动。

### 3. `setRacks()` 改为 reconcile

1. 由新 `racks` 构造 `desiredKeySet`。
2. 对旧投影做差集：缺失 key 调 `deactivate()`，只写 visible 与零缩放矩阵。
3. 对新增 key 调 `getOrCreate()`，分配实例槽位并登记 `registerRender(eid, batchKey, instanceIndex)`。
4. 对已有 key 逐字段 diff：几何 / 文字 / 材质指纹变化才迁移实例桶；位置变化只写 Transform；状态变化只写 Motion / State。
5. 最后按 `RenderDirtyBit` 批量刷新图集、灯池、LAN 池、占位池、共享 detail 批的 `instanceMatrix` / `instanceColor` / `batchAlpha`。

### 4. 各类变化的写入口径

| 2D 变化 | 投影写入 | 是否重建 GPU 对象 |
| --- | --- | --- |
| 板卡换槽 | `transformX` 局部偏移 + 共享 detail 矩阵 | 否 |
| 导轨横移 | 父容器 `transformX`，子实体按 hierarchy 重算 | 否 |
| 空开分合 | `startMotion()` + 状态窗 `instanceColor` | 否 |
| 板卡插拔 | `fadeOpacity` + `batchAlpha` + 透明占位 visible | 否 |
| LAN 插拔 | LAN 实体 motion + 网线头矩阵 | 否 |
| 灯态变化 | 灯池 `instanceColor` | 否 |
| 新增设备 | 新 eid + 既有桶内分配实例槽 | 否（除非新桶） |
| 删除设备 | `deactivate()` + 隐藏实例 | 否 |
| 新增 / 删除机柜 | 为该柜创建 / 回收资源池 | 是，但仅限该柜 |

### 5. 分阶段落地

- **阶段 A（观测）**：`debugProbe()` 暴露 `projectionKeys / eid / activeEntities / instanceIndex / nodeBuilderBuilds`，先证明一次 2D 移动不产生新 eid 与新 NodeBuilder。
- **阶段 B（生命周期）**：给 ECS-lite 加 deactivate / release / generation；`setRacks()` 先只做 key reconcile，不改渲染结果。
- **阶段 C（实例槽位）**：把共享 detail、灯、LAN、占位、图集槽位绑定到 eid；移动只写矩阵，删除只隐藏实例。
- **阶段 D（统一 diff）**：把 `tryApplyRailDelta()` / `tryApplyCardSlotDelta()` 收编为通用 reconcile 的输出；两者保留为过渡 fallback，验收后移除特例。
- **阶段 E（收敛重建）**：只有机柜增删、布局切换、viewer 销毁允许创建 / 释放 GPU 资源；稳定 uuid 与材质缓存继续作为兜底，不再作为主要修复手段。

### 6. 验收指标

- 同一设备换槽 / 横移前后 eid 不变，`setRacksCount` 不增加，`NodeBuilder.build` 增量为 0。
- 2D 连续拖动只更新实例 buffer，p95 同步耗时 < 16ms，静止态重绘次数不因投影层上升。
- 新增 / 删除设备只改变 `activeEntities`，不触发全场景 `clearRacks()`；删除后显存池可被复用。
- 撤销 / 重做、布局导入、容器复制、LAN / 灯 / 空开动画回归全部保持现有行为。

---

## 十九、HD 第 41 轮：常驻投影实体阶段 A–D 落地

### 1. ECS-lite 生命周期扩展

- `ecs-lite.ts` 新增 `deactivate(key)` / `release(key)` / `isActive(key)` / `setTransform(key,x,y,z)` / `addRenderSlot()` / `clearRenderSlots()` / `getRenderSlots()` / `listEntities()`。
- `getOrCreate()` 对已退休的 key 复用原 eid，只提升 generation 并重新激活；`reset()` 不再由 `clearRacks()` 调用，只在 viewer `dispose()` 时执行。
- `EcsLiteStats` 增加 `deactivatedEntities / renderSlots`；实体视图暴露稳定的 `eid / generation / batch / instanceIndex / slots`，供 `debugProbe()` 诊断。

### 2. RackSceneController 接入

- `setRacks()` 入口先调 `reconcileProjectionLifecycle(racks)`：2D 删除的设备只 `deactivate()` 投影，eid 保留；撤销恢复时复用同一 eid。
- `buildRack()` 后对每个设备写 `setTransform()`（轨位 mm→m、板卡按列中心），并把共享 detail、文字图集、灯池、插座池、占位池、LAN 池的实例槽位登记到 eid。
- 新增 `tryApplyProjectionDelta()` 通用 diff：只要 `projectionStableRackKey()` 未变（忽略轨位、槽位、sim 状态与 2D 颜色），位置变化只写 Transform、实对象平移和实例池刷新，不触发全量重建。旧 `tryApplyRailDelta()` / `tryApplyCardSlotDelta()` 暂保留为过渡快速路径。
- LAN ECS key 统一为 `rackId:deviceId:lan:port`，与 2D 投影键和探针口径一致。
- `debugProbe()` 新增 `projectionFastPathCount / projectionReconcileCount / projectionDeactivateCount / projection.{total,entities}`。

### 3. 验证结果

- 新增 `tools/hd-models/_diag_projection_lifecycle.mjs`：空开横移后 eid 保持 43、`setRacksCount` 不变、轨位快速路径 +1、X 从 0.37225 变为 0.38125；删除后实体 inactive 但 eid 仍为 43；撤销后同一 eid 重新 active，全部断言通过。
- `src/tests/ecs-lite.test.ts` 6/6 通过；`npm run check` 0 error / 0 warning。
- 回归：`_diag_ecs_lite`、`_diag_card_slot_move`、`_diag_container_copy`、`_diag_rack_lifecycle`、`_diag_light_blink`、`_diag_round34/35`、`_diag_breaker_regress`、`_diag_ortho_clean`、`verify_round25` 全部 exit=0。

### 4. 阶段 E 进展（承接第二十节）

- 设备新增 / 删除已从「全场景 `clearRacks()`」收敛为「单柜 scoped rebuild」；原先容器复制约 15s 的等待已降到约 0.5s。
- 但单柜路径仍调用 `buildRack()`，会新建该柜的 InstancedMesh / 图集纹理；CPU 热点仍在 WebGPU 的 `createBuffer` / `createBindGroup`。**尚未达成「设备增删完全不重建 GPU 对象」**，详见第二十节。
- 在设备级池化落地之前，稳定 uuid 与共享材质缓存仍是容器复制路径的必要兜底，不能移除。

---

## 二十、HD 第 42 轮：单柜 scoped rebuild 与设备级池化边界

### 1. 单柜 scoped rebuild

- `setRacks()` 的快速路径顺序调整为：`reconcileProjectionLifecycle()` → `tryApplyRailDelta()` → `tryApplyCardSlotDelta()` → `tryApplyProjectionDelta()` → `tryApplyRackScopedRebuild()` → 全量 `clearRacks()`。
- `tryApplyRackScopedRebuild()` 用 `projectionStableRackKey()` 定位唯一变化机柜，只替换该柜 runtime；机柜数 / id 变化或多柜同时变化仍走全量路径。
- 新增 `layoutRackRuntimes()` 统一重排并柜 X 坐标并居中，单柜路径与全量路径共用；替换后重算 `sceneWidth / sceneHeight`，并继承主题、渲染模式、选中态、门状态。
- `debugProbe()` 暴露 `rackRebuildCount`，用于区分「全量 setRacks」与「单柜 scoped rebuild」。

### 2. `releaseGpu=false` 的由来

- 单柜路径首次实现时沿用了 `disposeRuntimes(..., releaseGpu=true)`，立即触发 WebGPU 异常：

  ```text
  TypeError: Invalid value used as weak map key
  at WeakMap.set / Textures.get / Textures.updateTexture / Bindings._init
  ```

- 根因：共享批材质与节点缓存仍持有旧场景的 geometry / texture，提前 dispose 后下一帧 `Textures.get` 拿到已释放对象。
- 现改为单柜路径只从场景树摘除旧 runtime、不 dispose GPU 资源；全量 `clearRacks()` 与 viewer `dispose()` 仍正常释放。**这是过渡兜底，不是最终形态**，反复设备增删存在资源残留风险。

### 3. 诊断口径更新

- `_diag_rack_lifecycle.mjs` 与 `_diag_container_copy.mjs` 的等待条件与断言改为 `setRacksDelta + rackRebuildDelta` 口径。
- 实测单个空开复制：`setRacksDelta=0`、`rackRebuildDelta=1`、`settleMs≈467ms`、`maxRebuildMs≈211ms`；容器复制：`deviceDelta=13`、`settleMs≈494ms`、`maxRebuildMs≈190ms`，`warmDelta=0`，6 项断言全绿、无浏览器错误。
- CPU profile 显示单柜重建热点为 WebGPU `createBuffer` / `createBindGroup` / `NodeBuilder.build`，证明该柜的 InstancedMesh / 图集纹理仍被重建。

### 4. 剩余目标：「设备增删完全不重建 GPU 对象」

当前只做到单柜粒度，尚未做到设备粒度。真正落地需要：

1. 在 `RackRuntime` 上按 eid 记录每个设备占用的实例槽位（共享 detail / shell / 灯 / LAN / 插座 / 占位 / 图集 cell）。
2. 各实例池按「当前需求 + 冗余」预分配 `InstancedMesh.count`，图集预留空闲 cell；新增设备只写空闲槽位的矩阵 / alpha / UV，删除设备只把槽位置零并回收。
3. 把 `buildRack()` 的 per-device 循环抽成可单独调用的 `buildDevice()`，使新增设备无需重建整柜 runtime。
4. 明确资源回收策略：`releaseGpu=false` 只能过渡，最终要在 viewer 销毁或槽位长期空闲时才释放 GPU 对象。

验收：设备增删前后 `NodeBuilder.build` 增量 0、`createBuffer` 增量 0、`setRacksDelta + rackRebuildDelta` 均为 0，只增加 / 回收 ECS 活动实体与实例槽位；原有快速路径与动画回归保持全绿。

---

## 二十一、HD 第 43 轮：共享实例池刷新口径统一

### 1. 问题与修复

- 用户反馈板卡位置变更后灯仍留在原位置。排查发现 `tryApplyRailDelta()`（导轨 / 容器横移路径）的收尾只调用了 `updateSharedDetailInstances()` 与 `updateLabelAtlasInstances()`，**漏掉灯池 / 网口池 / 插座池 / 透明拾取池**；移动带灯的导轨器件或容器时，这些实例不会跟随父组重算，表现为灯滞留原位。
- 新增统一收尾 `refreshRuntimePools(runtime)`：依次执行 `group.updateWorldMatrix(true,true)` → 共享 detail → 文字图集 → 灯池 → 插座池 → LAN 池 → 占位池。`tryApplyRailDelta()` / `tryApplyProjectionDelta()` / `tryApplyCardSlotDelta()` 三条快速路径全部改调这一个函数，杜绝再次漏项。

### 2. 灯位实测（新增 `_diag_card_lamp_pos.mjs`）

- 对比板卡 anchor 与灯实例的世界坐标，覆盖 `swapContainerChildren` / `moveDeviceToSlot` / UI 编辑条 / 复制板卡 / 改父坞 U 位五类操作。
- 结果：五类操作灯 X / Y 位移与锚点完全一致（mismatch=0），灯池 parent 就是 `cardGroup`，走 cardSlot 快速路径或单柜重建都能正确跟随，无浏览器错误。
- `?noEcs=1` / 旧标签页缓存不在诊断范围；若用户现场仍见错位，优先硬刷新确认加载了最新代码。

### 3. 父组重绑兜底（第 43 轮追加）

- 按用户提示「用修空开的思路再查板卡」：`updatePooledLights()` 原来只用缓存的 `light.parent.matrixWorld × localMatrix`，父组引用一旦在换槽 / 跨坞移动中失效，灯就滞留旧位。
- 兜底：每次刷新时用 `deviceModelGroups.get(light.deviceId)` 取当前真实父组并重绑 `light.parent`，与修空开时重新取用 railGroup 同一口径。板卡（cardGroup）与导轨器件（railGroup）都登记在该 map 里，统一覆盖。
- 新增同坞大跨度 `slot-1 → slot-12`、跨坞移动两类诊断，灯位与锚点位移完全一致（mismatch=0）。

### 4. 回归

- `npm run check` 0/0；`_diag_rail_sync` / `_diag_rail_move` / `_diag_light_blink` / `_diag_rack_lifecycle` / `_diag_container_copy` / `ecs-lite.test.ts` 全部通过。

---

## 二十二、HD 第 44 轮：拖板卡到空槽的根因与修复

### 1. 症状与误判

- 用户反馈：12 槽板卡坞内，把已创建的板卡拖到空槽，100% 出现「3D 卡住 / 灯不闪 / 灯和除黑面板外的模型留在原位」。
- `_diag_card_drag.mjs` 用真实鼠标拖拽复现，确认 2D 这一步是 **删除旧设备 + 新建设备**（UUID 变化），因此 3D 走 `tryApplyRackScopedRebuild()`：`rackRebuildCount=1`、`cardSlotFastPathCount=0`、`cardSlotFastPathReject=stable-key@...`。
- 原诊断只间隔 900ms 采两次 `blinkOn`，2Hz 灯有约 60% 概率两端同号，得到 `blink.changed=false` 的**假阴性**。改为连续 9 帧、每帧查全部闪烁灯后确认：拖拽前后都有 16 盏灯在切换相位，新卡灯位与锚点偏移恒为 `-0.0147m`，没有滞留实例。

### 2. 根治：拖动保留 UUID

在 2D 拖拽落地处消除「新建 + 删除」：

- 新增命令 `createRelocateContainerChildCommand()`（`CommandType = "RELOCATE_CONTAINER_CHILD"`），`execute/undo` 只调用 `updateDeviceContainerLinkageRaw()` 改 `container_id / slot_id`。
- 新增动作 `relocateContainerChild(ctx, rackId, deviceId, containerId, slotId, position)`：用 `canPlaceInContainer(..., excludeDeviceId)` 校验目标槽位，排除被拖设备自身；历史记录可撤销。
- `layout.svelte.ts` 暴露 `relocateContainerChild()`；`rack-drop-handlers.ts` 的容器分支与导轨分支在同柜已有设备拖拽时优先走它，失败才回退旧的 place + remove；导轨分支随后照常 `setDeviceRailX()`。
- 结果：板卡 UUID 不变 → `layoutSignature` 里只有 `slot_id` 变化 → 命中 `tryApplyCardSlotDelta()` 实例快速路径，不重建 rack、不重建 GPU 对象，灯态 / simState / custom_fields 全部原样保留。

### 3. 证据与回归

- `_diag_card_drag.mjs` 断言 `ok=true`：拖拽后 ID 不变、`cardSlotFastPathCount +1`、`rackRebuildCount` 不变、灯位与锚点位移一致、无滞留灯 / detail 实例、闪烁灯数 16→16、无浏览器错误。
- `_diag_card_slot_move.mjs` 的 `move` 场景原先在 90ms debounce 之前采样，产生假的 `moveFastPath=false` / `moveSyncedIn3D=false`；等待条件改为统一等 `sceneSynced` 后 18 项断言全绿。
- `layout-device-actions.test.ts` 新增 2 个用例（保留 UUID 换槽 + 撤销、占用槽位拒绝），92/92 通过；`npm run check` 0/0；`_diag_card_lamp_pos` / `_diag_container_copy` / `_diag_light_blink` / `_diag_rack_lifecycle` 全绿。

### 4. 仍未完成

`releaseGpu=false` 的单柜 scoped rebuild 仍是设备**新增 / 删除**的过渡方案；本轮只把「同柜换槽 / 横移」彻底收敛到零 GPU 重建。设备级实例槽位预分配与 `buildDevice()` 仍需按第二十节剩余目标推进。

---

## 二十三、阶段 E2：设备增删零 GPU 重建

### 1. 先修掉一个结构性回归

E1 完成后 `_diag_rack_lifecycle.mjs` 仍显示 `deviceSlotDevices=0`。运行时快照显示 22 个 detail 批、367 灯、82 图集实例全部为空，根因不是池化逻辑，而是 `buildDevice()` 抽取时结束括号放错：`for (const device of rack.devices) buildDevice(device)` 被包进箭头函数体内，外部从未真正调用设备建模。修正括号层级后，槽位账本恢复（约 155 设备 / 1807 槽位），`pendingGpuReleases` 也能在冷却后排空。

### 2. 设备级增删快速路径

`setRacks()` 顺序更新为：

```text
reconcile → rail → cardSlot → projection → deviceDelta → rackScoped → full clearRacks
```

`tryApplyDeviceDelta()` 只接受「一台机柜、仅新增/删除设备，保留设备几何键不变」的 diff；新增设备按 slug / rail / 容器形态找同柜模板，`buildDeviceIncremental()` 克隆模板对象层级，复用同一 InstancedMesh / 几何 / 材质 / CanvasTexture，只写空闲槽位：

- detail / indicator 实例：从 `poolFreeSlots` 取 index，复制 matrix / instanceColor / batchAlpha。
- 灯 / LAN / 插座 / 占位池：按模板槽位复制并改 `deviceId` 与 `parent`。
- 文字图集：从 `freeCells` 取 cell，重画小格并更新 `atlasUv`，不新建纹理。
- 删除：按 `deviceSlots` 把各槽矩阵零缩放、alpha 归零并归还空闲栈；图集 cell 通过 `LabelAtlasInstance.cellKey` 回收复用。
- ECS 只 `getOrCreate` / `deactivate`，eid 与 generation 不随增删重建。

`buildDeviceIncremental()` 带事务快照：中途失败会回滚已分配槽位、`mesh.count`、空闲栈、clone/anchor、runtime maps 与图集 cell，再回退 scoped rebuild。探针新增 `deviceDeltaCount` / `deviceDeltaReject` / `buildDeviceReject`，拒绝原因包括 `rack-shape` / `no-template` / `pool-exhausted` / `atlas-full` / `slot-alloc-failed` 等。

### 3. 顺带修复空开拨杆被合批搬走

诊断发现空开 `railGroup` 只剩一个空的拨杆 pivot：顶点色合并把 pivot 下的摇臂零件合并后又被 detail 实例批搬走，开关动画转的是空 Group。修复：

- 拨杆零件 `userData.noInstancing = true`。
- `mergeDeviceDetailVertexColors()` 跳过 `simBreakerPivot` 祖先下的零件。
- 增量克隆用 `simBreakerPivot` 标记识别空开动画组，即使零件未带 deviceId 也能克隆。

`_diag_breaker_regress.mjs` 复验 `leverChanged=true` / `ownIndicatorChanged=true` / `otherIndicatorsUntouched=true`。

### 4. 资源回收策略

- `releaseGpu=false` 的 scoped rebuild 只把旧 runtime 移出场景，geometry/material 进 `pendingGpuReleases`，新场景出帧并冷却 1.5s 后释放。
- 纹理仍保留到 viewer 销毁时统一释放，避免 WebGPU 节点缓存按稳定 uuid 复用旧纹理触发 `Textures.get` WeakMap 异常。
- 设备级增删不 dispose 任何 GPU 对象；`_diag_rack_lifecycle.mjs` 断言 duplicate/delete 前后 `geometriesDelta=0`、`texturesDelta=0`。

### 5. 验收

- `npm run check` 0/0；相关 vitest 6 文件 140/140。
- `_diag_rack_lifecycle.mjs` 全绿：add/remove/duplicateRack 仍单次重建；duplicateDevice 与 deleteDevice 均 `setRacksDelta=0`、`rackRebuildDelta=0`、快速路径命中，`final.deviceDeltaCount=2`，GPU 对象数不增长，`pendingGpuReleases=0`，槽位账本非空。
- `_diag_container_copy.mjs` 旧断言「单设备复制必须重建」已改为接受 `deviceDeltaEngine=1` 的零重建路径，全绿。
- `_diag_breaker_regress` / `_diag_card_drag` / `_diag_card_slot_move` / `_diag_card_lamp_pos` / `_diag_light_blink` / `_diag_projection_lifecycle` 全绿，无浏览器错误。

### 6. 未覆盖项

尚未直接 hook `NodeBuilder.build` / `createBuffer` 计数器；当前用 GPU geometry/texture 数量与 scoped rebuild 计数作为等价验收。后续若要更严格，可在 `renderer._nodes` 与 WebGPU backend 上埋点，确认设备增删前后两者增量为 0。拔出态（`simRemoved=true`）新增设备仍需透明拾取盒，`tryApplyDeviceDelta()` 会主动拒绝并回退 scoped rebuild，避免克隆路径漏掉占位池。

---

## 二十四、整柜复制不再全量重建

### 1. 复现

用户截图为 2D 画布三柜场景，点击顶部复制整柜按钮后 3D 画面卡住。新增 `_diag_rack_copy_freeze.mjs`，用同样的三柜 × 80 设备布局复现：

- 修复前：`setRacks()` 一次 732ms，最长任务 1212ms，最大帧间隔 1321ms，整次操作约 1.7s。
- NodeBuilder 新增命中仅 5 次，说明主因不是 shader 编译，而是柜数变化直接走全量 `clearRacks()`，把所有旧柜和新柜一起重建。

### 2. 根治

`setRacks()` 在 projection 之后新增 `tryApplyRackDelta()`：

```text
reconcile → rail → cardSlot → projection → rackDelta → deviceDelta → rackScoped → full clearRacks
```

只接受柜数 ±1 且旧柜序列是新柜序列子序列的情况（避免复制时柜序重排导致位置错乱）：

- 新增整柜：只对新增 RackRuntime 调 `buildRack()`，登记 ECS 投影与共享池槽位，再 `splice` 到目标位置；旧柜的 Mesh / Material / InstancedMesh / 图集纹理全部保留。
- 删除整柜：只 `disposeRuntimes([removed], ..., releaseGpu=false)` 并摘除一个 runtime；几何/材质进延期释放队列，纹理仍只在 viewer 销毁时释放。
- 最后统一 `layoutRackRuntimes()`、更新 sceneWidth/Height、刷新主题/选中/门态；`rackDeltaCount` 成为新验收指标。

失败仍回退 scoped rebuild 或全量重建，探针 `rackDeltaReject` 记录 `no-count-change / rack-order-changed / duplicate-rack-id / added-rack-missing` 等原因。

### 3. 效果与回归

- 修复后：`setRacksDelta=0`、`rackRebuildDelta=0`、`rackDeltaDelta=1`；`setRacks()` 约 220ms（只建一个新柜），最长任务约 0.4–0.6s，最大帧间隔约 0.47s，整体稳定耗时约 0.85s。
- 逐段计时显示新增柜 `buildRack()` 约 200ms，后续共享池刷新、`layoutRackRuntimes()`、`applyTheme()`、`refreshSelection()` 合计不足 10ms。
- `_diag_rack_lifecycle.mjs` 的 addRack / deleteRack / duplicateRack 断言已改为整柜级零重建；设备增删仍保持 `deviceDeltaCount=2`、GPU 对象数不增长。
- `npm run check` 0/0；vitest 6 文件 140/140；`_diag_rack_copy_freeze` / `_diag_rack_lifecycle` / `_diag_container_copy` / `_diag_breaker_regress` / `_diag_card_drag` / `_diag_card_slot_move` / `_diag_light_blink` / `_diag_projection_lifecycle` 全绿。

---

## 二十五、多页签布局切换不再重建 3D 场景

### 1. 复现与诊断脚本修正

用户反馈：多页签布局切换后 3D 渲染卡死。新增 `_diag_tab_switch_freeze.mjs`，构造两个页签布局 `diag-tab-a` / `diag-tab-b`。

首版脚本误把 layoutId 当 tab.id 传给 `workspace.switchTo()`，没有真正切换；另外动态 import 的 workspace 模块与 App 使用的模块实例不同。现改为按页签文本定位真实 DOM 页签并点击，保证走 UI 的真实切换路径。

实测首次切到另一个布局：`setRacks()` 同步耗时约 220–260ms，`buildRack()` 一次，长任务约 190ms + 300–370ms，最大帧间隔约 0.35–0.39s。根因是切布局会让所有 rack/device UUID 变化，`layoutSignature` 整体失效，所有快速路径拒绝后走全量 `clearRacks()`。

### 2. 场景快照缓存

`RackSceneController` 新增按 layoutId 的 `sceneCache`（最多 4 套）：

- `beginLayoutSwitch(layoutId)`：切走时只把当前 `RackRuntime[]` 从 `root` 摘下，不 dispose；切回命中缓存则直接把原 GPU 对象挂回画面。
- 快照同时保存 `deviceMeshes / deviceModelGroups / deviceAnchors / rackAnchors / deviceFaces / boardLightStates / doorState / ecsSimEntities` 与 `lastSceneRacks / lastSceneDevices / sceneWidth / sceneHeight`。
- 恢复后重跑 `reconcileProjectionLifecycle()`、主题、渲染模式、选中态与门态，并 `markDirty()`；后续 debounce rebuild 走快速路径 no-op。
- 选中态属于当前页签，切走时清空，避免旧 id 在新场景误描边。
- 超出缓存上限时旧场景才进入 `pendingGpuReleases`；viewer 销毁时统一释放缓存场景。

`debugProbe().sceneCache` 暴露 `size/hits/misses/activeKey`。

### 3. 验收

- A→B 首次切换：仍是一次正常建场景（约 260ms），`warmDelta=0`，无重复预热，无浏览器错误。
- B→A 切回：`sceneCache.hits=1`、`rackRebuildDelta=0`、`setRacksDelta=0`，rebuild 记录只有一次 1.1ms fastPath，`renderCount` 继续增长；`_diag_tab_switch_freeze.mjs` 全绿。
- `npm run check` 0/0；`_diag_rack_copy_freeze` / `_diag_rack_lifecycle` / `_diag_container_copy` / `_diag_projection_lifecycle` 全绿。

---

## 二十六、动画卡顿：状态帧必须显式标脏

### 1. 根因

`animate()` 在 `stepTween()` / `stepSimAnimations()` / 门动画返回 `animatingNow=true` 时只调用 `markInteractive()`。默认 `gtaoAdaptiveEnabled=false`，`markInteractive()` 直接 return 且不写 `renderDirty`，因此：

- rAF 与 ECS motion 仍约 60fps 推进，实例矩阵 / `instanceColor` / opacity 每帧改写。
- `renderFrame()` 只能被灯闪烁相位翻转等噪声事件顺带触发，约 4–5fps。
- 用户看到的是动画跳帧，而不是 CPU 建模或 WebGPU 编译慢。

### 2. 修复

`animate()` 中对任何动画状态都显式标脏：

```ts
if (animatingNow) {
  this.markDirty();
  this.markInteractive();
}
```

同时修正上一节场景缓存的一个连带问题：切换页签时清空 `outlineSelectedObjects` 必须原地 `length = 0`，不能重新赋值数组，否则 `OutlineNode` 仍持有旧引用，导致选中设备没有轮廓。

### 3. 验收

`_diag_anim_stutter.mjs` 增加 `renderRatios` / `assertions` / `ok`：

- 板卡拔出 121/138 帧、插入 122/139 帧。
- 空开关 74/91 帧、开 74/91 帧。
- LAN 拔出 122/139 帧、插入 122/139 帧。
- 六个动画阶段 `renderFrame / rAF` 比值 0.818–0.884，`renderEveryAnimationFrame=true`，`stableFrameP95=true`，无浏览器错误。
- `renderFrame()` 平均约 4–5ms，帧间隔 P50 约 16.7ms，说明 60fps 推进没有引入新的 CPU/GPU 瓶颈。

回归：`npm run check` 0/0；`_diag_breaker_regress` / `_diag_card_lamp_pos` / `_diag_light_blink` / `_diag_tab_switch_freeze` / `_diag_card_slot_move` 全绿。

---

## 二十七、中键平移、板卡渐隐与正交聚焦距离

### 1. 中键拖拽 2D 画布不再误选中

`createCanvasPanzoom()` 只接管左键拖拽，中键事件原本会冒泡到 `RackDevice` / `Rack` / `Canvas` 的 `pointerdown` / `click` / `auxclick`，表现为「平移中改选中」。修复：

- 捕获阶段接管中键 `pointerdown`，用 pointer capture + document 级 `pointermove/up` 做视口平移。
- 捕获阶段吞掉中键 `mousedown/mouseup/click/auxclick`；`RackDevice` 只接受 `isPrimary && button===0`。
- 平移期间通过 `canvasStore.setPanning(true)` 复用左键 pan 的选中屏蔽口径，结束后 `commitViewport()` 落库。

`_diag_middle_pan.mjs` 断言：从一台设备上中键拖到另一处，选中的 UUID 不变，panzoom transform 从 `matrix(..., 284, 21)` 变为 `matrix(..., 914, 336)`，无浏览器错误。

### 2. 板卡拔插时模型主体不渐隐

现象：只有文字和灯渐隐，板卡主体保持实心。诊断发现 `cardFadeMaterials` 建模时确实设了 `transparent=true`，但随后 `applyRackOpacity()` 把设备 / detail / bezel 材质按「未选中机柜」状态重置为 `transparent=false, opacity=1`；动画只改 `opacity`，WebGPU 仍按不透明管线渲染，所以模型不淡出。LAN 池材质不进这些列表，因此 LAN 动画正常。

修复分为三处：

- `applyRackOpacity()` 内按 runtime 收集正在渐隐的板卡材质，`applyDeviceOpacity()` 用「机柜基础透明度 × 板卡 fade」统一写 `transparent / opacity / depthWrite`。
- `stepSimAnimations()` 不再直接写 `mat.opacity`，改为 `setMaterialOpacityState()`；只在 `transparent` / `depthWrite` 真变化时标脏材质，避免每帧重编译管线。
- 探针在每个 `sim` 项暴露 `opacityTransparent` 与按设备统计的 `sharedAlpha`（不再受共享池预分配空槽 alpha=0 干扰）。

`_diag_round34.mjs` 的 `cardModelFades` 现在要求：动画前 alpha≈1、动画中 alpha∈(0,0.95) 且材质透明、结束后 alpha≈0 且材质 opacity≈0。`_diag_card_alpha.mjs` 会同时导出动画前 / 中 / 后截图与逐材质 `transparent/depthWrite` 状态，便于视觉复核。

### 3. 正交模式板卡聚焦距离 4.3m

原先 `focusDevice()` 在正交模拟（8° 低 FOV）下会被 `ORTHO_MIN_DISTANCE_M=3m` 夹住，详情弹窗会挡住板卡。新增 `ORTHO_CARD_FOCUS_DISTANCE_M=4.3`，仅对 `hd-card-*` 设备抬高 `frameBox()` 的最近距离下限；透视模式和其他设备不变。

诊断 `_diag_card_alpha.mjs` 在 `focusDevice(cardId)` 后读到 `cameraStatus().distance=4.3`，`mode=ortho`，`fov=8`。

### 4. 验收

- `npx svelte-check --tsconfig ./tsconfig.json --output human`：0 errors / 0 warnings。
- `_diag_middle_pan.mjs` / `_diag_round34.mjs` / `_diag_anim_stutter.mjs` / `_diag_card_drag.mjs` / `_diag_breaker_regress.mjs` / `_diag_tab_switch_freeze.mjs` 全绿。
- 动画阶段 `renderFrame/rAF` 仍为 0.811–0.884，帧间隔 P95 ≤ 21.4ms，未因材质透明度切换引入卡顿。

---

## 二十八、中键平移速度在不同区域保持一致

### 1. 现象与根因

用户反馈：中键拖拽 2D 画布时，从机柜位置起手与从空白区域起手的移动速度不一致。诊断脚本对同一段 `140×70px` 中键拖拽采样三种起手点，结果空白区域位移 `630×315px`，机柜与设备区域位移 `140×70px`。

根因有两层：

- `panzoom.getTransform()` 返回内部 `transform` 对象引用，而不是副本。中键处理器保存 `start = instance.getTransform()` 后，每次 `moveTo()` 都原地改这个对象，`start.x + dx` 会持续累加，产生「越拖越快」。
- panzoom 把 `button===1` 也当作左键；事件 target 就是容器本身时，捕获阶段 `stopPropagation()` 无法阻止同一节点上的 panzoom `mousedown` 监听，panzoom 与自研中键平移会同时写 transform。

### 2. 修复

- `const start = { ...instance.getTransform() }` 做值快照，位移始终基于手势起点。
- 中键 `pointerdown` / `mousedown/mouseup/click/auxclick` 监听改挂 `window` 捕获段并加 `container.contains(target)` 守卫，任何机柜内部元素都不会先吞掉事件。
- 全部中键事件改用 `stopImmediatePropagation()`；手势期间额外在 document 捕获段吞掉 `mousemove`，彻底阻断 panzoom 的 `button===1` 回退路径。
- cleanup 同步移除 window 级监听和临时 `mousemove` 监听。

### 3. 验收

`_diag_middle_pan.mjs` 现在分别采样 `blank / rack / device` 三种起手点，断言：

```text
deltas = { blank: 140, rack: 140, device: 140 }
sameSpeedEverywhere = true
selectionUnchanged = true
```

`npx svelte-check --tsconfig ./tsconfig.json --output human`：0 errors / 0 warnings。

---

## 二十九、板卡全部件渐隐、跨柜文字保真与弹窗避让

### 1. 板卡非前面板部件不渐隐

**根因**：建模阶段收集的 `cardFadeMaterials` 指向 detail 顶点色合并 / 静态实例化之前的旧材质。绿色 PCB 薄板、芯片、D-sub 等被合批后从 `cardGroup` 摘除，逐卡改旧材质 opacity 对它们无效；只改 `opacity` 而不置 `transparent=true` 的私有材质在 WebGPU 仍走不透明管线。

**修复**：

- 合批之后按 `cardGroup` 中当前真实 Mesh 重建 `sim.fadeMaterials`；已进共享批的件不再改材质，继续走 `batchAlpha` 逐实例 alpha。
- 逐材质透明度统一由 `setMaterialOpacityState()` 同时写 `transparent / opacity / depthWrite`。
- 12U 板卡坞的绿色背板属于容器，不随单张板卡拔出渐隐，这是有意区分。

### 2. 动画期间其他机柜板卡文字变淡

**根因**：`applyRackOpacity()` 把 `labelMaterials` 按整柜透明度写 `opacity`，而 `updateLabelAtlasInstances()` 又读该 opacity 作为文字 alpha，导致别的柜在 xray / 降透明时文字被二次压暗；动画期间尤其明显。

**修复**：

- 文字材质固定 `opacity=1`、`transparent=true`、`depthWrite=false`，只作为标注层。
- 文字图集 alpha 只读 `sim.fadeOpacity`（本卡拔插动画），不再混入整柜透明度。
- 整柜 5% 降透明只作用于实体背景，文字保持原色亮度。

### 3. 聚焦时弹窗遮挡设备

**策略**：先移位，避不开才隐藏。

- `projectAnchor()` 生成 `above / below / left / right` 四个候选，选与设备屏幕投影重叠最小的一个；`getDeviceScreenBox()` 暴露设备投影矩形供诊断核对。
- 隐藏判据用「模型被遮住的面积占模型自身投影的比例」（阈值 45%），不用「重叠面积占弹窗面积」——后者在弹窗铺满视窗时比例反而变小，会让真正压住模型的弹窗漏过。
- 过度遮挡时只卸载弹窗 DOM，选中态、轮廓、相机聚焦全部保留。
- **反馈环修复**：锚点读 DOM 实测尺寸，可见性又由锚点 `occluded` 决定；隐藏后 DOM 卸载会让尺寸退回估算值，进而判定「不再遮挡」并重新显示，形成闪烁。Viewer 缓存最后一次实测尺寸，隐藏期间沿用，不再震荡。

### 4. 验收

- `_diag_card_alpha_cross.mjs`（7 项全绿）：目标板卡 `fadeOpacity / 私有材质 opacity / atlas alpha / 共享 detail alpha` 同步为 `1 → 0.331 → 0`，且 `transparent=true`；未选中机柜文字 alpha 恒为 1、图集材质 opacity 恒为 1，实体背景保持 0.05。
- `_diag_popup_avoid.mjs`（9 项全绿，宽窄两种视口）：常规弹窗在宽视口遮挡设备 9.3%、窄视口 40.5%，均可见；超大卡片遮挡 89.6% / 100% 时隐藏，连续 10 次采样稳定不闪烁。
- `_diag_round34` / `_diag_middle_pan` / `_diag_card_alpha` / `_diag_anim_stutter` 回归全绿。
- `npx svelte-check --tsconfig ./tsconfig.json --output human`：0 errors / 0 warnings。

---

## 三十、三个「反复卡死」根因（第 45–51 轮）

现象：放入板卡坞就整柜冻结，选中整个柜子又恢复。

### 根因 1：销毁了 three 全局共享的 Sprite 几何

`disposeRuntimes()` 按对象树收集几何并延迟释放，把 `THREE.Sprite` 的**模块级共享几何**一起 dispose 了，而新机柜的标签 Sprite 还在用它 → 每帧提交已销毁 buffer → `[Buffer] used in submit while destroyed` → 整条 command buffer 作废。

修复：新增 `collectLiveResources()` / `pruneReleasable()` —— **释放前反查场景里仍被引用的几何/材质/纹理，命中就跳过**；`disposeRuntimes` 显式排除 `isSprite` 的几何。`health()` 暴露 `releaseGuardHits`。

### 根因 2：稳定 uuid 让新网格复用了旧网格的缓存绑定

`stableInstancedUuid()` 让同机柜同桶的实例批跨重建复用同一个 uuid（为了命中 NodeBuilder 缓存）。但重建时新旧 InstancedMesh 同时存活，新网格按 uuid 复用了旧网格的**属性绑定** → `Instance range (first:0,count:216) requires a larger buffer (2592) than the bound buffer size (648)` → Invalid CommandBuffer。

修复：uuid 改为**全局唯一**（前四段仍由桶 key 决定便于识别，末段为单调序号）。

### 根因 3：实例越界钳制只看 instanceMatrix

新增 `instancedMeshes` 登记表 + `normalizeInstancedMesh()`（instanceColor 短则扩容、count 夹到所有实例属性容量的最小值），`guardInstancedMeshes()` 每帧出图前跑一遍。

### 聚焦正面朝向

新增 `faceViewDirection(face)`；`focusDevice` / `focusRack` / `focusRackGroup` 统一正面取景（背面设备走背面），避免侧板/门板遮挡。

### 教训

three/webgpu 下：**任何「跨重建复用 uuid / 缓存键」的优化都会把旧属性绑定带到新对象上**；**任何按对象树收集资源再 dispose 的逻辑都必须先反查活引用**。

---

## 三十一、增量克隆必须改写身份字段（第 52–53 轮）

三个 bug 同一个根因家族：**增量克隆没有把「设备身份」和「材质所有权」一起克隆**。

### bug A：克隆的灯条目沿用模板卡的 deviceId

`{ ...light, index, parent: clone }` 没改 `deviceId`。后果：灯被绑回模板卡（克隆卡一颗灯都没有）；模板卡拔出时所有克隆卡的灯一起消失；槽位账记到模板卡名下，删模板卡会连带置零克隆卡的灯。修复：克隆时显式 `deviceId: device.id`。

### bug B：克隆体与模板共用材质实例

`Object3D.clone(true)` 只复制引用，拔一张克隆卡会让所有共用材质的卡一起渐隐。修复：`cloneMaterialsForDevice(clone)`（跳过 `sharedBatchCache` / `sharedPoolMaterial`；`Material.clone()` 会 JSON 化 userData 把 `THREE.Color` 压坏，必须浅拷贝覆盖回去）+ `collectCardFadeMaterials(clone)` 重建渐隐列表。

### bug C：图集只搬模板的第一个实例

`atlas.instances.find(...)` → 模板有 2 个图集实例时克隆卡只拿到 1 个。修复：改 `filter()` 全量复制，`cellKey` 指向**新格子**。

### bug D：图集预留格子是 2×2 占位 canvas

`packLabelAtlas()` 现场建 2×2 `spareCanvas` 给预留格子打包，160×240 的汇总文字画进去 = 2×2 糊块。修复：`packLabelAtlas` 接收外部 spare canvas（传 `CARD_LABEL_W × CARD_LABEL_H`）；预留数量不再跟实例容量绑定，改为按汇总标注数量折算 `clamp(ceil(n*0.5), 8, 48)` 并逐级减半重试；克隆改成**按模板 cellKey 分组**（静态标签直接共享模板格子，只有 summary 独占新格子）；归还格子改**引用计数**；汇总组用 `templateLabel.cell?.key` 识别而不是 `summary:${templateId}`；新增 `createLegacyLabelPlane()` 兜底（图集打不下时旧代码什么都不做，整柜文字直接消失）。

### bug E：池模式网线头载体退化成整张卡组

`buildRack` 在 `lanPoolEnabled` 下建的 `cableGroup` **从来没有 `parent.add()`**，是游离 Object3D → 克隆时 `object: cable ?? clone` 把整张克隆卡当成网线头载体 → 板卡拔出动画改的 z 被 `updateLanPoolInstances()` 当成网线头位移 → 「拔卡误触发 LAN 拔出」。修复：克隆时按 buildRack 口径新建独立载体；状态按 `device.simLan` 而非模板。

### 教训

**增量克隆必须显式改写所有身份字段（deviceId / cellKey）并给克隆体独立材质实例**；**复用资源必须连尺寸一起复用**；**每个「载体对象」都要显式新建，不能 `??` 退化成父对象**。

---

## 三十二、阶段 0：从零增量建模 + 灯池溢出扩容（第 54–56 轮）

### 先测量再动手

给四条 reject 路径加计数器（`rejectStats` / `pathStats`），跑真实流程测分布：

| 拒绝原因                   | 次数  |
| -------------------------- | ----- |
| `deviceDelta:no-template`  | **7** |
| `deviceDelta:no-free-slot` | 1     |
| `buildDevice:atlas-full`   | 1     |

`no-template` 独占 7/9 的整柜重建，池扩容只值 1 次 —— 计划重心据此改为「从零增量建模」。

### A. 从零增量建模（`runtime.buildFromScratch`）

钩子早就存在（`buildRack` 末尾 `= buildDevice`）但**从来没人调用**；直接调用也不对 —— `buildDevice` 只往 `lampPoolDescriptors` 等收集器 push，收尾阶段已消费过，增量 push **不产生任何渲染实例**。

做法：记游标 → 调 `buildDevice` → 把新增描述符从共享收集器 splice 出来 → 为这一台设备建专属小池，标签走独立平面 → 收养进 `contentRoot` → 补 castShadow → 重建 `deviceSlots` / `poolFreeSlots` / `instancedMeshes` 登记。`tryApplyDeviceDelta` 的 `templates` 改为 `Map<string, RackSceneDevice | null>`。

连带修的三个 bug：增量路径在 `labelAtlas` 为 null 时整个图集块被跳过（克隆从零建模的卡一个文字都没有）；槽位预算按 7 类扣但克隆只复制 5 类（报假的 `no-free-slot`，抽出 `copyableSlotLists()` 共用口径）；`pool-exhausted` 加池名便于定位。

### B. 灯池溢出扩容 + 收敛到 1 个池

槽位用尽时**追加**一个同几何/同材质的溢出池，而不是替换现有 mesh（替换要迁移 6 处账本，漏一处就是悬空引用）。灯几何统一成单位盒（模块级共享 + `userData.sharedGlobal`），尺寸烘进实例矩阵 → 全柜所有灯共用一个几何一个材质，**灯池 15 → 1**（480/512）。

修掉两个真 bug：重定向只申请 `count - free` 个槽位（目标池只够一部分，克隆到一半 `slot-alloc-failed`）；溢出池 uuid 撞车（种子只有 `runtime.id|mesh.uuid`，实测 4 个池撞成同一个）。`allocatePoolSlot` 由 `pop()` 改 `shift()`（收尾按 `[count..capacity)` 重算空闲列表，只有从低往高分配时口径才对）。

### 量化

`scopedRebuild` 9 → 1，`deviceDelta` 6 → 14，`no-template` 7 → 0，`no-free-slot` 1 → 0。拖入 6 种型号从 24–88ms 降到 3–14ms。

### 教训

**先量化失败原因分布，再决定优化什么**（原以为池扩容是重点，实测方向完全错了）；**「钩子存在」不等于「路径可用」**。

---

## 三十三、阶段 1：消灭逐设备材质（第 57–60 轮）

### 第一步：增量路径也跑 detail 合批（第 57 轮）

`_probe-detailbatch` 实测**共享 detail 批数量 = 0** —— 增量路径压根没跑合批，不是规则拒绝。一张 16ch 卡 14 个 mesh 里 11 个本可合批。

抽出 `detailBatchEligibility()` 让整柜与增量共用准入规则；新增 `createDetailBatch()` / `ensureDetailBatchCapacity()` / `appendDeviceDetailBatches()`；增量预检支持溢出扩容 + `batchRedirect` 映射（实例记录必须写进**重定向后的批**）。修了一个矩阵刷新顺序 bug：`updateMatrixWorld` 只用父节点**当前**的 matrixWorld，必须先刷批父节点整条链再刷设备组。

**踩坑：设备组被合空 → 聚焦失效。** `focusDevice()` 用 `Box3.setFromObject()` 取到空盒，相机不动。修复：包围盒为空时用体积最大的已合批件建 `PROXY_IDLE_LAYER` 轮廓代理登记进 `deviceMeshes`；代理几何从 `toDispose` 摘出。附带 bug：`geometry.boundingBox` 平时是 null，必须显式 `computeBoundingBox()`。

结果：板卡 mesh/材质 14/10 → **3/3**，坞 mesh 97 → **0**（97 个 detail 槽位），共享批 0 → 21，整卡渐隐材质数 10 → 3。

### 第二步：deviceShell 进实例批（第 58 轮）

初版在 `body` 刚创建时就摘掉，**错的** —— 板卡会把它重新挂进 `cardGroup` 并换材质，HD 单元会挪进 `unitGroup`。最终方案：**buildDevice 全部跑完之后**再摘，原地留一个轮廓代理当变换载体（单位盒几何 + 全场景共享 `shellProxyMaterial` + `raycast = () => {}`），登记进 `deviceMeshes` / `deviceModelGroups`，所有快速路径照旧移动它。

`shellBatch` → `shellBatches[]`（槽位用尽追加溢出批，`shellBatchSeq` 保证 uuid 唯一）。逐实例属性：`instanceColor` / `shellAlpha` / `shellEmissive`。`instancedDeviceIds` 必须**按下标对齐**（拾取按 `instanceId` 反查）。主体批材质**始终** `transparent = true`。

顺手修掉一个既有崩溃：`cloneMaterialsForDevice()` 把标签平面（`MeshBasicMaterial`，没有 `emissive`）也塞进 `deviceMaterials`，`setDeviceStatuses()` 在 `material.emissive.set(...)` 上抛异常，遥测每 3s 打断一次整条状态染色链路。

### 第三步：增量标签进图集（第 59 轮）

`LabelAtlasRuntime` 加货架式装箱游标；`LABEL_ATLAS_MIN_CAPACITY = 256` / `LAZY_SIZE = 2048` / `MAX_SIZE = 4096`；新增 `tryAllocAtlasCell` / `growLabelAtlas` / `allocAtlasCell` / `appendAtlasLabel` / `ensureLabelAtlas`（空柜不建图集，第一张卡按需创建）。

同时修掉 3 个既有 tsc 报错（现在 tsc 0 error）。⚠️ 补 `RackRuntime.rackHeightM` 之后，`updateSharedDetailInstances` 的**越界守卫从死代码变成真的生效**，所以同时加了 `detailOutOfRackCount` 并在 `debugProbe` 暴露；用完整 HD 模板验证 357 个实例 guard 命中 0。

踩到的 5 个坑：局部变量 `texture` 遮蔽了 TSL 的 `texture()` 函数；`growLabelAtlas` 边排边改 cell 坐标留下半改状态（改成先试排到 `placement[]`，全放得下才提交）；`allocAtlasCell` 只扩容一次（1307px 高的灯标签在 512²/1024² 都放不下，误判图集满，改成最多 6 次逐级翻倍）；扩容后整批文字不可见（只换了 `colorNode`，`opacityNode` 还采样旧纹理的 `.a`）；按需分配的格子没有像素（`tryAllocAtlasCell` 成功后必须立刻 `paintLabelAtlasCell`）。

**「最左卡片文字重影」= 探针自己的 bug。** 3D 侧的列号来自 `slot.position.col`，而探针把所有卡都传 `slotId = "slot-1"` → 全部映射到 col 0 叠在一起。真实 UI 的 `slotId` 和 `position` 来自 `resolveDropAction` 的同一个槽位，**没有真实 bug**。修法：探针改成 `placeInContainer(rack, slug, dock, \`slot-${col+1}\`, col)`，并给 `_probe-labelatlas.mjs`加`overlaps` 回归守卫。

### 第四步：静态标签按内容签名共享格子（第 60 轮）

全新放置的卡不共享静态格子（key 是 `lights:${device.id}`），每张新卡独占一个 164×1307 的灯标签格子（≈214k px），一柜 36 张卡就能把 4096² 顶满。克隆路径早就会共享模板格子，只有新放的不共享。

改法：key 改成**内容签名** `lights|${canvas.width}x${canvas.height}|${rows}|${JSON.stringify(lightLabels)}` / `port|${canvas.width}x${canvas.height}|${portLabel}`；汇总标注保持 `summary:${device.id}`（随灯态重绘，必须独占）。`allocAtlasCell` 命中已有 key 直接复用并从 `freeCells` 摘出。新增 **`takeFreeAtlasCell(atlas, newKey)`**：取空闲格子时把格子从旧 key 摘掉改挂新 key 并同步 `cell.key` —— **这是本轮最关键的配套改动**，旧代码 `freeCells.pop()` 之后不删旧 key，以前 key 都是 device.id（不会重访）所以无害，改成内容签名后同内容的新卡会认领到已被汇总标注改写过的格子。`buildLabelAtlas` 打包前按 key 去重（`packed.cells.forEach` 的下标必须跟 `uniqueDescriptors` 对齐）。

实测：灯标签 **6 格 / 18 实例**、网口 **2 格 / 4 实例**；3 张网络卡只占 6 个格子（旧实现要 12 个）。`_probe-cardcopy` 整卡渐隐材质数降到 **0**。

### 阶段 1 账本结论

`cloneMaterialsForDevice` / `deviceMaterials` **仍不能删**：4096² 满了之后的独立平面回退路径（以及 `?noLabelAtlas=1`）还需要它。内容签名共享之后 4096² 基本不可达，但回退路径本身保留。

---

## 三十四、板卡插拔动画：部件不跟着淡出（第 61 轮）

### 四个真 bug

1. **共享 detail 批材质被复位成 `transparent = false`** —— `applyRackOpacity` 的 `applyDeviceOpacity` 在「未选中他柜 / 非 xray」时调 `setMaterialOpacityState(material, false, 1, true)`。**three/webgpu 下 `material.transparent = false` 会让 `opacityNode` 完全失效**，`batchAlpha`（PCB / 芯片 / 电容 / 连接器 / 螺丝）全部恒为不透明。修复：给共享 detail 批材质加「始终 `transparent = true`」守卫。
2. **网线头不跟随整卡渐隐** —— `updateLanPoolInstances` 的 alpha 只看网线自己的插拔进度。修复：`Math.min(Math.max(0, 1 - sim.progress), cardFade)`。
3. **灯池根本没有逐实例 alpha** —— `sharedLampInstancedMaterial` 是 `MeshBasicMaterial`，没有 `opacityNode`。换成 `MeshBasicNodeMaterial` + `opacityNode = attribute("lampAlpha")`；新增 `createLampPoolGeometry(capacity)`：**每个池克隆一份单位盒**并挂自己的 `lampAlpha`（实例属性只能挂 geometry，共用单位盒会让所有池绑到同一份 alpha 缓冲）；克隆体的 `userData` 必须换掉（`clone()` 只复制引用，沿用 `sharedGlobal` 会让这份几何永远不被 dispose）；`getLampPoolOverflow` 的池等价判断从比几何改成只比材质（否则永远匹配不上、池数量线性膨胀）。
4. **插座池（`?socketPool=1`）没有逐实例 alpha** —— 新增 `getSocketPoolMaterial` + `socketAlpha`，不再 push 进 `detailMaterials`（那里会被复位），改由「始终 transparent」守卫接管。

### 【重要】被证伪的结论：「动画中主体面板停止渲染」

前几轮一直怀疑「被拔出卡的主体实例（深色前面板）在动画中不渲染」，**这是假象**：

1. 旧截图全部拍在动画**最末尾**（`p.evaluate` + 截图不是原子的，dump 读到的 alpha 与截图时的 alpha 差 0.2~0.4），面板早已淡到看不见；
2. 面板正确淡出后露出了后面的**绿色 PCB**（33 层 detail 叠 alpha，`1-(1-a)^n` 累积），被误读成「面板消失」。

决定性实验 `_ab-shellfade.mjs`：把动画放慢 10 倍 → 轮询到目标 `fadeOpacity` → `stepSimAnimations = () => true` 冻结（不再推进但保持逐帧渲染）。结果：强制 `shellAlpha = 1` 面板立刻回来；品红 + alpha=0.5 清晰可见半透明面板。

**方法论：黑盒截图必须先冻结动画再 dump + 截图，否则结论不可信。**

---

## 三十五、第 61 轮的回归：LAN 网线头不显示（第 62 轮）

现象：第 61 轮修复后 RJ45 口只剩插座和金色针脚，网线水晶头消失。

### 根因：透明通道绘制顺序

- 网线头池材质是 `transparent: true` + **`depthWrite: false`**（拔线时要能透出后面的插座）。
- **所有实例化网格的世界位置都是 `[0,0,0]`** → 投影 z 完全相同 → three.js 的透明排序 `reversePainterSortStable` 退化成**按 `id` 升序**绘制。
- 网线头池建得早（id 358–360），增量路径后建的 detail 批（367–377）与主体批（378）**后画**；网线头没写深度 → 后画的插座/面板直接把它盖掉。

**第 61 轮是引信**：把 detail 批材质改成始终 `transparent = true` 之后，它们从 opaque 通道挪进了 transparent 通道。以前 detail 批走不透明通道一定先画完，网线头永远在最上面。

### 修法

新增 `LAN_POOL_RENDER_ORDER = 2`，两处建池点（全量 / 增量）都设 `mesh.renderOrder`。**没有**改用 `depthWrite: true` —— 那会让淡出中的网线头在后面挖出一个洞（后画的插座被深度测试拒掉）。排到最后画才能正常混合在已画好的插座/面板之上。文字图集是 1，网线头是 2。

### 新增常驻守卫 `tools/_ab-renderorder.mjs`

口径：任何 `transparent && !depthWrite` 的实例化网格，`renderOrder` 必须 >= 1；且网线头池的 renderOrder 必须 > 文字图集。默认与 `?socketPool=1` 两种模式都 **失败 0**。

### 教训（写进方法论）

「把材质从 opaque 改成 transparent」**不是局部改动** —— 它会把物体挪进另一个渲染通道，绘制顺序从「不透明物体先画」变成「按 renderOrder / z / id 排序」。凡是 `depthWrite: false` 的透明物体都必须显式给 `renderOrder`。排查这类问题的第一步应该是 dump `renderOrder / id / world position / transparent / depthWrite` 这张表。

### 顺带：消除 3 条 TSL normal 警告

新增 `ensureNormalAttribute(geometry)` 给无光照材质的几何补零法线 —— `EdgesGeometry` / `GridHelper` / Sprite 的几何只有 position（+uv / color），而 three/webgpu 的节点图在顶点阶段仍会引用 `normal`。实测正好 3 条：线框材质、机柜标签 Sprite、地面网格。

---

## 三十六、测试卫生收尾（A1–A3）

### A1：5 个确定性单测失败

- `starter-templates` ×3 —— `static/templates/` 新增 `hd-demo.rackula.yaml`，`TEMPLATE_FILES` 变 4 项而测试写死 3 项。改为从 `TEMPLATE_FILES` 派生（与该文件第二个 describe 块「Reuses the source-of-truth manifest」的既定意图一致）。
- `buildTime` ×1 —— `formatFullTimestamp` 走 `toLocaleString(undefined, …)`（本地时区），`new Date("2025-12-30T17:15:00Z")` 在 UTC+8 渲染成 12月31日。改用本地分量构造 `new Date(2025, 11, 30, 17, 15)`，任何时区下断言都稳定。
- `layout-rack-actions` ×1 —— `withCopySuffix()` 已按要求把「`… (Copy)`」改成紧凑数字后缀，测试没跟着改。
- 新建 `default-names.test.ts`：`withCopySuffix` / `copySuffix` 原本零覆盖。

### A2：4 个并行负载下的失败

- `verb-bar-overlay` ×1 —— **不是并行污染，是过期测试**。flip 动词是前一轮有意从 `DEVICE_VERB_IDS` 移除的（入口改到 2D 右键菜单 `Rack.svelte:705` 的 `ctxMenu.handleFlip`），`verb-bars.test.ts` 已有断言。改为「duplicate 动词接线」+「浮动条不再提供 flip 动词」两条用例。
- `palette-empty-search-actions` ×2 —— **10s `testTimeout` 超时**。根因不是测试写错：完整设备库挂载 **430 行 DOM / 44 个分区**，jsdom 下首次 render 3.7s、点 Clear 重渲染 3.0s，全量并行负载下越过 10s。按仓库既有惯例（`command-palette-focus.test.ts`）加 `PALETTE_RENDER_TIMEOUT = 60000`。

### A3：3 条 TSL normal 警告

见第三十五节末尾。

---

## 三十七、第 63 轮：标签黑块 / 网格错乱 / 板卡偏下

### ① 文字标签变黑块 + 地面网格样式错误（A3 引入的回归）

A3 为了消掉 3 条 TSL normal 警告，给无光照材质的几何（`EdgesGeometry` / `GridHelper` / Sprite）补了**全零**法线。这是错的：

- 主通道是 **MRT**：`scenePass.setMRT(mrt({ output, normal: normalView }))`，`normalView` 来自 `transformNormalToView(normalLocal).normalize()`。
- **`normalize(vec3(0))` = NaN**。NaN 写进法线缓冲 → GTAO 采样到 NaN → `sceneColour * gtao` 整片变黑。
- three 自己在缺 `normal` 属性时的回退值是 `vec3(0, 1, 0)`（`node_modules/three/src/nodes/accessors/Normal.js`）。

修法：`ensureNormalAttribute(geometry, fallback = [0, 1, 0])` 补**单位**法线，与 three 的回退值一致。三处调用点（`makeRackLabelSprite` / `this.grid` / `addWire` 的 `EdgesGeometry`）同步更新注释。

### ② 探针方法论：按需渲染下必须显式 `markDirty()`

第一版 A/B 探针三张截图**完全一样**，结论无效 —— 场景是**按需渲染**（`renderDirty` / `markDirty()`），改完属性不触发重绘，画布根本不重画。v3 探针确认：只 `markDirty()`（不改任何值）→ 画面完全正常。

### ③ 板卡在坞内整列铺满 + 垂直居中

用户口径：**「3D 渲染只是基于 2D 画布确定板卡坞位置，不需要继承他在高度上因为标签避让导致的高度偏移」**。

旧实现让板卡沿用通用设备的「`deviceHeight * 0.94` + 底部对齐」，于是板卡整体偏下、顶部留一条空。新实现：

```ts
const BAY_FRAME_T = 0.008; // HD 板卡坞 open frame 顶/底/侧板厚度
const boxHeight = isCard
  ? Math.max(0.02, deviceHeight - BAY_FRAME_T * 2)
  : deviceHeight * 0.94;
const yCenter = isCard ? yBottom + deviceHeight / 2 : yBottom + boxHeight / 2;
```

实测板卡 y 从 `[1.8135, 2.1489]`（底部对齐 + 顶部 6% 空隙）→ `[1.8215, 2.1623]`（上下各让出 8mm 框板厚度、垂直居中）。坞框构建里的 `const t = 0.008` 改成 `BAY_FRAME_T` 保持同源。

### ④ 【被证伪】12U 坞第 12 槽位放不进卡

上一轮 A4 判定为「产品缺陷」，用户直接纠正：**「板卡坞 12u 位置可以正常放入，没发现你说的问题」**。

根因：`canPlaceInContainer` 的 `targetPosition` 是**槽位内行号**（`ContainerDropTarget.position` 注释「Position within the slot (0-indexed from bottom)」），不是列号。板卡坞每列是整高槽位，UI 一律传 0。

验证 `tools/_probe-slot12.mjs`：传 `position = col` 时 slot-12 被拒；传 `position = 0`（UI 口径）时 **12 个槽位全部成功**。

### ⑤ 【未修】首帧全黑

现象：打开 3D 视图后不做任何交互，15 秒仍全黑，`renderDirty: false`（渲染器认为无需重绘）。已排除零法线 / 单位法线 / 无 normal 属性（三种状态都黑）与 dev server 状态（全新端口同样黑）。判据：任何一次 `markDirty()` 触发的重绘都完全正常 → **首帧被渲染成黑帧并被按需渲染缓存**。用户自己的截图里场景正常，实际使用中可能被交互/重绘掩盖。**根因未定位，未修。**

---

## 三十八、第 64 轮（阶段 B）：消灭逐设备材质

### 前置测量（`tools/_probe-ledger.mjs`）

| 模式 | 账本非空条目 | 其它 |
| --- | --- | --- |
| 默认 | 1（仅板卡坞的 0.0001 占位盒），板卡全为 0 | labelMaterials=1、图集 2048/9 格、独立标签平面 0 |
| `?noLabelAtlas=1` | 1（同上） | labelMaterials=8、独立标签平面 **10**、图集=null |
| `?noShellBatch=1` | **5/5 全非空**，克隆卡 8 个材质 | shellBatches=0 |

结论：默认路径每卡材质数已是 0；`?noShellBatch=1` 是每卡材质的**唯一来源**；图集回退路径的材质进的是 `labelMaterials`（柜级），不进 `deviceMaterials`。

### B1：删除 `?noShellBatch=1` 调试开关

`SHELL_BATCH_DISABLE_PARAM` 常量 + `shellBatchEnabled` 字段 + 5 处使用点全部删除：

- `appendShellInstances`：`if (!this.shellBatchEnabled || descriptors.length === 0) return;` → `if (descriptors.length === 0) return;`
- `detailBatchEligibility(mesh, this.instanceColorEnabled, true)`、`batchStaticDeviceDetails(..., true)`
- `if (this.shellBatchEnabled && !isBayFrame)` → `if (!isBayFrame)`
- `debugProbe` 去掉 `shellBatchEnabled` 字段

### B2：`deviceMaterials: Map<string, MeshStandardMaterial[]>` → `deviceIds: Set<string>`

账本里唯一非空的是板卡坞那个 **0.0001 占位盒**的材质 —— 主题重着色 / 状态染色 / 整柜降透明三条链路实际都在空转。删材质、只留 id（状态汇总 chips 仍需要「本柜有哪些设备」这份名单）。

17 处引用全部改完：

- 类型字段、buildRack 本地、ctx 参数（`buildRailObject`）、runtime 字段
- 5 处登记 → `.add(device.id)`（主路径 1 处 + 导轨路径 3 处 + 克隆路径 1 处）
- 事务回滚：`existed.material` → `existed.device`，`drop(runtime.deviceMaterials, …)` → `if (!existed.device) runtime.deviceIds.delete(device.id)`（`drop` 助手签名是 `Map<string, V>`，Set 要单独处理）
- `releaseDevice` → `runtime.deviceIds.delete(deviceId)`
- **删除**主题重着色循环（`for (const materials of runtime.deviceMaterials.values())`）
- **删除**整柜降透明循环（`applyDeviceOpacity`）
- 状态染色：`for (const [deviceId, materials] of …)` → `for (const deviceId of runtime.deviceIds)`，只保留 `deviceLeds`（主体自发光走 `shellBatches` 实例属性）
- chips：`[...runtime.deviceMaterials.keys()]` → `[...runtime.deviceIds]`

克隆路径的 `cloneMaterialsForDevice(clone)` 保留调用但**不再接返回值**（`noUnusedLocals` 会报错）：默认路径下它已经克隆不出任何材质，只剩 `?noLanPool=1` / `?noLabelAtlas=1` 两条回退路径还需要它。

### 验收

- `npx tsc --noEmit` 0 error
- 3D 探针 10/10 全绿：verify3d 14/14、rejectstats（灯池 480/512、越界 0）、dockclone、cardcopy（拔出隔离、渐隐材质数 0）、fromscratch、lan-atlas、shellbatch、ab-guard、labelatlas（灯标签 cells=6）、ab-renderorder
- 新增 `tools/_probe-deviceids.mjs`（8 项断言全绿）：`deviceMaterials` 字段已消失、`deviceIds` 与 store 设备一一对应、增量克隆 +1 / 删除 -1、状态染色仍能改到指示灯自发光

### 顺带：`device-palette-tab-order` 的 10s 超时

第一次全量回归有 1 例失败（`device-palette-tab-order.test.ts > collapsed brand accordion content is inert…`，`Test timed out in 10000ms`）。**与阶段 B 无关**（3D 引擎文件不被该测试引用）：单独跑 6/6 通过，但单条就要 4–6s（最慢 6111ms），全量并行负载下必然越过 10s 默认 `testTimeout`。与 A2 的 `palette-empty-search-actions` 同一根因（完整设备库挂载 ~430 行 DOM / 44 个分区），按同一惯例给 6 条用例加 `PALETTE_RENDER_TIMEOUT = 60000`。

复验：`npx vitest run` **269 文件 / 3968 用例全绿**（12 分 10 秒）。

---

## 三十九、第 65 轮：噪点透明 / 透明只对柜壳 / 聚焦层级 / 空开点击范围

### ① 板卡与网线的渐隐改成**噪点透明**（hashed alpha）

真透明的两个老问题：① 材质必须 `transparent = true`，整批进透明通道，绘制顺序从「不透明物体先画」变成「按 renderOrder / z / id 排序」—— 所有实例化网格世界位置都是 `[0,0,0]`，投影 z 完全相同，排序退化（第 62 轮网线头被盖掉就是这个）；② 混合有额外开销，33 层 detail 的 PCB 会累积。

改法：池 / 批材质统一 `transparent: false` + `alphaHash: true` + `depthWrite: true`，`opacityNode` 保持不变。three 的 `NodeMaterial` 在 `diffuseColor.a < getAlphaHashThreshold(positionLocal)` 时 `discard()`（`NodeMaterial.js:851`），于是：

- 全部回到不透明通道，**深度排序问题从根上消失**；
- 不再需要 `depthWrite: false` 这种「给后面挖洞」的妥协（网线头池原来是 `transparent + depthWrite:false`）；
- 不做混合，开销更低；alpha = 1 时阈值恒 ≤ 1，不会误丢像素。

覆盖：主体批 `shellAlpha`、共享 detail 批 `batchAlpha`、灯池 `lampAlpha`、网线头池 `poolAlpha`、插座池 `socketAlpha`，以及独立 Mesh 路径的 `cardFadeMaterials` / `collectCardFadeMaterials` / `collectLanFadeMaterials`（统一走新的 `setDitheredFade(material)`）。

**文字图集不参与** —— 它是带 alpha 通道的贴图，抖动会把字打碎，仍然走真透明（`renderOrder = 1` + `depthWrite = false`）。

### ② 透明模式只对柜子部件生效

`applyRackOpacity()` 从 5914 字符砍到 2293：只保留 `frameMaterials`（框架 / 立柱 / 顶底板）、`sideMaterials`（侧板）、`exteriorMaterials`（门板与门饰件）、线框可见性、柜顶名称标签。

删掉：`shellBatches`、`bezelMaterials`、`ledMaterials`、`detailMaterials`、共享批材质、插座池、`labelMaterials`、`deviceLeds` 的降透明循环，以及配套的 `fadingCardMaterials` + `applyDeviceOpacity` 兜底和「共享批材质必须始终 transparent」守卫。`DIM_DEVICE_OPACITY` / `DIM_LED_OPACITY` 随之删除。

### ③ 聚焦层级：板卡坞 / 导轨架聚焦自身，设备聚焦父级

`Rack3DViewer.svelte` 的聚焦 effect 新增 `resolveFocusTarget(deviceId)`：设备带 `container_id` → 聚焦父级容器（板卡 → 板卡坞；导轨器件 → 导轨架）；容器自身没有 `container_id` → 聚焦自身。

**跨柜移动**：新增 `lastFocusDeviceRack`（`设备 id | 机柜 id`）。同一台设备换了机柜 → `setSelectedRack(新柜)`（顺带开门）+ `focusRack(新柜)`，而不是聚焦设备。

### ④ 空开点击范围只覆盖拨杆 —— 四个叠加缺陷

用户症状：「只有拨杆能点，机身点不动」。拨杆是带 `userData.deviceId` 的独立 Mesh，机身走合批实例 —— 所以问题一定出在「实例 → 设备 id」这条链上。逐层挖出四个缺陷：

1. **`appendDeviceDetailBatches`**：`if (!deviceIds.includes(deviceId)) deviceIds.push(deviceId)` —— 追加到数组**末尾**，而 `instancedDeviceIds` 是**按实例下标索引**的。改为 `deviceIds[index] = deviceId`。
2. **`buildDeviceIncremental` 的 `copySlot`**：分配了槽位、写了矩阵 / 颜色 / alpha，**唯独没写 `instancedDeviceIds[index]`**。补上。
3. **`releaseDevice`**：只过滤 `batch.instances` 记录，**没归还槽位、没清 `instancedDeviceIds[index]`、矩阵也没隐藏** —— 槽位泄漏 + 残影 + 之后复用该槽位的新设备会被认成已删设备。补上 `releasePoolSlot` + 清 id。
4. **【真正的根因】`InstancedMesh.raycast()` 用缓存的 `boundingSphere` 做快速剔除**（`InstancedMesh.js:260-265`），实例矩阵改了它**不会自动重算**。池 / 批的实例矩阵一直在变（增量克隆、槽位复用、归还、插拔动画），新实例一旦落在旧包围球之外，**整个批被射线直接跳过**。修法：`hitTestRacks()` 每次拾取前把带 `instancedDeviceIds` 的实例化网格的 `boundingSphere` 置 `null`（这些批本来就 `frustumCulled = false`，包围球只服务射线）。

配套：`deviceIdFromHit()` 把空串当「没命中设备」（旧实现 `ids[i] ?? null` 会把空串当设备上报并**断掉命中链**）；`hitTestRacks()` 新增 `isUnownedPoolHit()`，未分配 / 已归还的槽位不构成遮挡。

**量化**（`tools/_probe-breaker-pick.mjs`，56×30 网格采样）：修复前克隆出来的空开只有 **1.5%** 可点（只剩拨杆），修复后 **36.4%**（与模板空开完全一致，整个 50×147 px 轮廓全覆盖）。

### ⑤ 试过但撤回的改动

`appendDeviceDetailBatches` 的轮廓代理选取试过「只要有合批件就无条件换成 `largest`」+「按最长边而不是体积挑」—— 实测**更差**：板卡坞代理从 `0.719×0.341` 退化成 `0.735×0.008` 的薄板，板卡代理从前面板退化成 PCB 背板（宽度只剩 2mm）。`deviceMeshes` 同时服务「选中描边轮廓」和「聚焦包围盒」，单个零件本来就两头不讨好；真正的解法是给聚焦单独维护一份**并集包围盒**（未做）。已撤回并把结论写进注释。

### 验收

- `npx tsc --noEmit` 0 error
- 新增 `tools/_probe-focus-level.mjs`（4/4）：板卡 → 坞、导轨器件 → 导轨架、坞 / 导轨架 → 自身
- 新增 `tools/_probe-breaker-pick.mjs`（focus / toggle / dup / oblique / default 五种场景）
- `_probe-shellbatch` 第 5 节断言按新口径重写（主体批恒为不透明 + alphaHash），失败 0

---

## 四十、第 66 轮：柜门百叶 / 散热孔与门面过近导致的远景闪烁

### 现象

用户报：柜门左上角的排气扇（百叶）区域在相机较远时**面闪烁**（噪点状）。

### 根因

`buildRackDoors()` 里贴在门扇外表面上的零件，离面距离只有 2~6mm，而且**内表面与门扇外表面完全共面**：

| 零件 | 旧几何 | 旧离面（外表面） | 问题 |
| --- | --- | --- | --- |
| 把手底板 | 厚 8mm，中心 `surfZ + out*0.004` | 8mm（内表面 **0mm 共面**） | 共面 |
| 百叶底板 | 厚 4mm，中心 `surfZ + out*0.002` | **4mm**（内表面 **0mm 共面**） | 共面 + 贴脸 |
| 百叶叶片 | 厚 6mm，中心 `surfZ + out*0.006` | 9mm（与底板只差 5mm） | 贴脸 |
| 散热孔 | 厚 4mm，中心 `surfZ + out*0.002` | **4mm**（内表面 **0mm 共面**） | 共面 + 贴脸 |

默认全景（4 台 HD 柜）相机距目标 **60.85m**，而 24 位深度缓冲在 `near = 0.05` 时该距离的分辨率约 **4.3mm** —— 零件与门面的深度差正好卡在量化临界点上。

### 修法（三处，全部在 `rack-scene.ts`）

1. **零件埋进门扇 + 抬高离面距离**：新增 `partZ(protrusion, thickness) = surfZ + out * (protrusion - thickness / 2)`，零件一律**埋进门扇 2mm**（消除共面），外表面离面距离抬到 **12mm**（底板 / 散热孔 / 把手底板）与 **22mm**（百叶叶片）。叶片内表面落在底板内部（10mm < 底板外表面 12mm），零件之间也不再共面。
2. **门扇材质加深度偏置**：`doorMaterial` 设 `polygonOffset: true / factor: 1 / units: 2`，把门扇整体**向远处**推。偏置只加在门扇上、**不加在零件上**，所以零件之间的前后关系完全不变，不会出现「底板盖住叶片」的反转。WebGPU 后端会映射成 `depthBias` / `depthBiasSlopeScale`（`WebGPUPipelineUtils.js:220-224`）。
3. **透视相机 `near` 从 0.01 抬到 0.05**：深度精度提高 5 倍。透视相机最近只能推到 `PERSPECTIVE_MIN_DISTANCE_M = 0.2m`，0.05 不会被裁到。

### 排查方法论（两条踩坑记录）

**① 隐藏零件做差分判据对 z-fighting 无效。** 零件在门扇**之后**绘制、深度函数是 `LessEqual`，两者深度落进同一个量化桶时**后画的零件恒赢**。实测把零件压进门扇 2mm（应当 100% 被遮挡）泄漏率仍只有 0.13% —— 判据完全测不到东西。

**② 隐藏门扇取轮廓会被 GTAO 光晕污染。** 门扇隐藏后零件会在柜内壁投下一圈环境光遮蔽光晕，这圈光晕混进「零件轮廓」，被误判成「零件被门面顶掉」（第一版探针 28% 泄漏全是它）。必须全程 `setGtaoEnabled(false)` + 关掉门扇 `castShadow`。

**③ 解析投影矩形在斜视角下有系统偏移**，会被「百叶本身很黑」骗过去（矩形整个落在背景上，100% 假泄漏）。定位屏幕区域一律用差分 / 命中链，不要手推投影。

### 验收

- `npx tsc --noEmit` 0 error
- 用户确认远景闪烁已消失
- 排查过程中用过的临时探针（差分轮廓 / 帧间闪烁 / 判据标定）**已全部删除** —— 帧间闪烁判据（相机沿视线 ±3mm 推拉、统计颜色翻转）测出来的像素 95% 以上落在模型轮廓边缘（亚像素抗锯齿抖动），信噪比不够，不适合作为常驻验收工具。

---

## 四十一、第 67 轮：空白场景「建柜 → 放导轨 → 放空开」首建卡顿分析

### 测量（`tools/_probe-firstbuild-perf.mjs`）

4 台 HD 柜设备库 + 0 机柜起步，走真实链路（命令面板建柜 → `placeDevice` → `placeInContainer`）。同时采 rAF 帧间隔、`PerformanceObserver('longtask')`、关键函数耗时、CDP CPU profile。

| 步骤 | 主线程长任务 | 最大帧间隔 | `setRacks` | 备注 |
| --- | --- | --- | --- | --- |
| ① 建柜 | 7 个 / 1231ms | 1433ms | 96ms（`buildRack` 57ms） | 另含 `warmPipelines` 619ms（异步） |
| ② 放 6U 导轨（新类型） | 1 个 / 322ms | 700ms | **21ms** | 3D 自身只占 6% |
| ③ 放空开（新类型） | 1 个 / 324ms | 733ms | **12.7ms** | 3D 自身只占 4% |
| ④ 再放一个空开（同类型） | **0 个** | 533ms | 8.3ms | 节点图 / 管线全部命中缓存 |

### 结论

**卡顿不在 3D 的场景构建里**（`setRacks` 只占 12~21ms），而在**每种新材质配置第一次被使用时** three 要现场建 TSL 节点图（同步）+ 建 WebGPU 管线。CPU profile 里 JS 自耗时最大项是 three 的 `build` / `addNode` / `getNodeChildren` / `addSequentialNode`（合计约 140ms），其余全是 `(program)` 原生时间。同类型放第二个长任务直接归零 —— 节点图与管线都进了 three 的缓存。

① 建柜的 1231ms 长任务另有一大半是 2D 首次挂载（`{#if hasRacks}` 首次渲染 `RackCanvasView`、panzoom 控制器、命令面板评分与 i18n `isSkipped` 81ms、`scrollIntoView` 141ms），这部分是一次性成本，且与 3D 无关。

### 试过但撤回：动作时异步预热

给「从零建模的新设备」补一次 `compileAsync`（`warmContentDirty` 账本）—— **实测无收益，已撤回**：

| 步骤     | 改前长任务 | 改后长任务 | 改前/改后最大帧间隔 |
| -------- | ---------- | ---------- | ------------------- |
| ② 放导轨 | 322ms      | 338ms      | 700ms / 700ms       |
| ③ 放空开 | 324ms      | **618ms**  | 733ms / 733ms       |

原因：TSL 节点图构建是**同步**的（`compileAsync` 同步段实测 85~~116ms），`compileAsync` 只能把 GPU 侧那 300~~400ms 挪走；而 `renderPaused` 又把 3D 视窗冻结了同样长的时间 —— 页面冻结没变短，3D 停顿也没变短，反而多编译了一遍。

### 唯一有效的方向：空闲期 / 预测式预热

动作时无论如何优化不掉（同步部分不可异步化），只有**把编译提前到用户操作之前**才行：

- **空闲期预热设备库**：场景静置后分片为设备库里每种类型建一个临时设备并 `compileAsync`，编完即销毁。代价约 `类型数 × 0.7s` 的后台时间（HD 库约 30 种 ≈ 20s，完整 84 种库 ≈ 60s）。
- **预测式预热**：用户在设备库**选中 / 悬停**某类型时就开始编译它，代价落在「选类型」这个更轻的动作上，而不是「放置」。

两者都需要 viewer 把 `device_types` 映射成 `RackSceneDevice` 模板交给场景，目前场景只认已放置的设备（`toSceneDevices(rack)`），所以要先加一条 `prewarmDeviceTypes()` 通道。 **未做** —— 代价与收益需要先和用户确认。

---

## 四十二、第 67 轮 B：首屏预编译实测零命中，真正的根因是实例矩阵的 uniform buffer

### 做了什么

按用户要求「3D 视窗初次加载时预编译 板卡坞 / 板卡 / 导轨架 / 导轨器件」实现了完整链路：

- `rack-scene.ts`：`prewarmRack` / `prewarmRuntime` / `prewarmDone` 字段 + `setPrewarmRack()` 公开方法；`warmPipelines()` 追加一批；编译完只 `visible = false`、**不 dispose** （`Pipelines` 按 `usedTimes` 引用计数，归零会 `_releasePipeline()` 把管线销毁）； `dispose()` 里回收。
- `Rack3DViewer.svelte`：`buildPrewarmRack()` 合成一台不进入布局的机柜，覆盖 14 种（板卡坞 1 / 板卡 6 / 导轨架 2 / 导轨器件 5）。类型表用 **starter 库 ∪ 布局库** ——内置 HD 类型是运行时常量，不在 `layout.device_types` 里（`createLayout()` 注释写明），空白场景下布局库是空的，只查布局一个都挑不出来。

### 结果：一条都没命中

实验组（预编译）与对照组（`?noPrewarm=1`）**每一步新建的管线数完全相同**：

| 步骤           | 实验组 | 对照组 |
| -------------- | ------ | ------ |
| ② 导轨架       | 4      | 4      |
| ③ 空开         | 8      | 8      |
| ⑤ 板卡坞       | 17     | 17     |
| ⑥ 板卡         | 12     | 12     |
| ⑦ 同型第二张卡 | 0      | 0      |

### 根因

three r180 的 `InstanceNode.setup()`（`nodes/accessors/InstanceNode.js`）有一条硬分叉：

```js
if (count <= 1000) {
  instanceMatrixNode = buffer(
    instanceMatrix.array,
    "mat4",
    Math.max(count, 1),
  ).element(instanceIndex);
} else {
  // 走 vertex attribute，名字固定
}
```

`count <= 1000` 时实例矩阵进 **uniform buffer**，WGSL 里写成 `struct NodeBuffer_<自增 id>Struct { value : array<mat4x4<f32>, N> }` —— buffer 的自增 id 和数组长度（= 批次容量）都烤进 code。而 `Pipelines` 的 `programs` 缓存按 **code 字符串**寻址：

```js
let stageVertex = this.programs.vertex.get(nodeBuilderState.vertexShader);
// 找不到就 new ProgrammableStage(...) → 新 id
const cacheKey =
  stageVertex.id +
  "," +
  stageFragment.id +
  "," +
  backend.getRenderCacheKey(renderObject);
```

于是**每个新建批次的 shader code 都独一无二** → stage id 不同 → 管线 cacheKey 永不相同。预编译批与真实放置批是两个不同的 builder 上下文，code 必然不同（实测差异包括 `nodeUniform7` vs `nodeUniform9`、`@binding(0)` vs `@binding(1)`），所以预编译白编译。

结论：**任何「另建一批再预编译」的做法在当前架构下都不可能命中**，只有复用同一个 `InstancedMesh` / `NodeBuffer` 实例才行（⑦ 同型第二张卡 0 新建，就是复用了同一批次）。

### 真正的修复：把批次容量抬过 1000

`rack-scene.ts` 新增 `INSTANCE_ATTR_MIN_CAPACITY = 1024`，`poolCapacity()` 取 `max(1024, 按需容量)`。实例矩阵改走 vertex attribute，code 里只剩固定的 attribute 布局。

| 步骤              | 改前新建管线 | 改后新建管线 |
| ----------------- | ------------ | ------------ |
| ② 导轨架          | 4            | **1**        |
| ③ 空开            | 8            | **1**        |
| ⑤ 板卡坞          | 17           | **1**        |
| ⑥ 板卡            | 12           | **5**        |
| 场景结束时 caches | 78           | **39**       |

代价：每批 64KB 实例矩阵缓冲（1024 × 16 × 4B）。实测 26 个批次共 1.63MB（旧路径 0.19MB），`mesh.count` 只覆盖在用槽位，不参与绘制。渲染结果与旧路径逐像素一致（`tools/_probe-attrshot.mjs` 两组截图对比），`detailOutOfRackCount = 0`，控制台无错误。

`?instUbo=1` 保留旧行为作对照。

### 预编译的处置

**默认关闭**，用 `?prewarm=1` 打开：它零命中，还让首屏多花约 750ms。代码与开关保留，等哪天预编译批能与真实批共用同一个 builder 上下文（例如全局批次池）再默认打开。

### 探针

- `tools/_probe-prewarm.mjs`：首屏预编译验收 + 首次放置卡顿（`PREWARM=0` 跑对照组， `QUERY=` 可覆盖 URL 参数）。
- `tools/_probe-attrshot.mjs`：容量改动后的渲染正确性截图（`TAG=` / `QUERY=`）。

---

## 四十三、第 68 轮：HD 机柜默认参数不一致 + 切换门类型 3D 无反应

### 问题 1：新建的 HD 机柜 ≠ 「切形态再切回 HD」

两处各写各的 HD 参数：

| 来源 | height | width_mm | height_mm | depth_mm | door_type |
| --- | --- | --- | --- | --- | --- |
| 新建机柜（`createDefaultRack`） | 74 | — | — | 753 | — |
| 编辑面板切到 HD（`handleFormFactorChange`） | 74 | 815 | 2200 | 753 | double |

新建的柜缺 `width_mm` / `height_mm` / 双开门，3D 里柜宽、U 单位高度（2200/74 ≈ 29.73mm）和门都不一样。

**修复**：`src/lib/types/constants.ts` 新增 `HD_RACK_DEFAULTS`（74 / 815 / 2200 / 753 / double）作为单一真相源， `createDefaultRack`（`form_factor === "hd"` 时展开）与 `EditPanelRack.handleFormFactorChange` 共用。 `createDefaultRack` 里 `height_mm` 只在 `height === 74` 时写 —— 它与 height 共同决定单位高度，调用方传别的 U 数时硬套 2200 会算错。

### 问题 2：切换单门 / 双门，3D 无反应

引擎侧 `deviceShapeKey()` 是认 `doorType` 的（变了就整柜重建），但 viewer 的 `layoutSignature` **没有把 `door_type` 放进签名** → 改门压根不触发 `rebuild()`。 `width_mm` / `height_mm` 同样缺失（它们决定柜宽与单位高度，却不在 `height` / `width` 里）。

**修复**：`layoutSignature` 补上 `width_mm` / `height_mm` / `door_type`。

实测（`tools/_probe-door-type.mjs`）：切单开门 → 3D 门数 4 → **0**；切双开门 → **4**。

### 补单开门建模（已实现）

`buildRackDoors()` 原来开头就是 `if (rack.doorType !== "double") return doors;` —— 引擎只实现了双开门建模，「单开门」在 3D 里表现为**没有门**。

现在 `single` / `double` 都建模，只有 `undefined`（老布局 / 未设置）不画门：

```ts
const single = rack.doorType === "single";
const signs: readonly (1 | -1)[] = single ? [1] : [-1, 1];
const leafW = single ? widthM : widthM / 2;
```

单开门 = 整幅一扇、铰链在右侧（+X）、把手落在对侧；其余零件（把手 / 百叶 / 散热孔）都按门扇自身尺寸比例摆放，两种门共用同一套建模代码。开门动画、拾取、`restoreDoors()`、 `openRackDoors()` / `closeRackDoors()` 全部是遍历 `runtime.doors`，与门扇数量无关，无需改动。

实测：单开门 3D 门数 2（前后各一扇）、双开门 4；关闭态门扇完整遮住柜体，把手在左、百叶居中、底部两排散热孔；打开态绕右铰链向外开、柜内可见。

### 顺带修：无门机柜的柜内被整组隐藏

`areRackDoorsClosed()` 只看 `doorState`，没有记录时直接当「关着」→ 柜内整组隐藏。 `door_type` 为 undefined 的机柜（老布局 / 手动清空）因此**永远看不到柜内**——之前「无门机柜截图里柜内是空的」就是这个原因，不是布局注入问题。

现在先判 `runtime.doors.length === 0`：没有门就没有东西挡着，柜内照常显示。

### 文案

`dict.zh-CN.ts` 补 4 条：`HD cabinet` → HD 机柜、`Door type` → 门类型、 `Single door` → 单开门、`Double door` → 双开门。（选项带显式 `value`，不会被 translator 的「无 value 的 option 不翻译」规则跳过。）

---

## 四十四、第 69 轮：复制已插板卡的板卡坞后，副本里的板卡点不聚焦

### 现象

3D 视窗**已打开**时复制一个已插板卡的板卡坞，点副本里的板卡：选中态正确（描边、弹窗都对），但**相机完全不动**。点源坞里的板卡正常。

### 复现与定位

`tools/_probe-dupdock-live.mjs`（live 场景：先开 3D → 放置 → 复制 → 真实鼠标点击）：

```
点击副本板卡后： selected = 副本板卡 ✓，camBefore [0,3.9,23.33] → camAfter [0,3.9,23.33]，moved=false
点击源板卡后：   cam2Before [0,3.9,23.33] → cam2After [0,1.69,12.65]，moved=true
手动 focusDevice(副本坞)：相机不动
deviceMeshes.get(副本坞) → 存在，但 Box3.setFromObject() 为「空盒」
```

引擎侧 `focusDevice()` 本身没问题（`tools/_probe-dupdock-focus.mjs` 里「先复制后开 3D」的场景三个目标相机都正确推近）。差别只在**走哪条构建路径**。

**根因**：`buildDeviceIncremental()` 里

```ts
const sourceGroup = this.deviceModelGroups.get(templateId);
clone = sourceGroup.clone(true);
this.deviceModelGroups.set(device.id, clone);
this.deviceMeshes.set(device.id, clone); // ← 登记的是「被合空的对象层级」
```

模板板卡坞的可见件早已全部合批进实例池，**轮廓代理挂在 `lodContent` 下、并不在模型组里**。克隆体因此拿到一个没有任何几何子节点的空层级 → `Box3.setFromObject()` 为空 → `focusDevice()` 里的 `frameBox()` 无从取景，相机不动。

`appendDeviceDetailBatches()` 末尾本来有「整组被合空就补轮廓代理」的兜底，但那段在 `if (batched > 0)` 里；克隆体继承的是模板**已经合空**的层级，`batched === 0` → 兜底不跑。

### 修复

1. **新增 `cloneTemplateOutlineProxy()`**（`buildDeviceIncremental()` 收尾处调用）：克隆体的 `deviceMeshes` 登记对象取不到几何时，把模板的独立轮廓代理按 `deltaX / deltaY` 克隆一份挂回同一父节点，并登记为新设备的 `deviceMeshes`。模板自己的登记对象就是模型组（`deviceMeshes === deviceModelGroups`）时不补。事务回滚里同步摘掉（`proxyClone`）。
2. **`focusDevice()` 兜底**：登记对象为空盒时退到 `deviceInstanceBox(deviceId)` ——按该设备占用的实例槽位（detail 批 + shell 批）算并集包围盒，再取景。空盒时相机完全不动是最容易被当成「聚焦坏了」的症状，加一层兜底保证「点得中就推得近」。
3. **`removeDevice()` 顺手修孤儿**：`deviceMeshes` 的登记对象是独立代理时，原来只删 map 条目、代理仍留在场景图里；现在显式 `parent.remove()`。

### 实测

```
点击副本板卡后： camBefore [0,3.9,23.33] → camAfter [0,2.05,12.65]，moved=true ✓
点击源板卡后：   cam2Before [0,2.05,12.65] → cam2After [0,1.69,12.65]，moved=true ✓
手动 focusDevice(副本坞)： [0,1.69,12.65] → [0,2.05,12.65] ✓（修复前不动）
副本坞包围盒： 空盒 → 0.719 × 0.341 × 0.008（与源坞同口径）
控制台无错误；「先复制后开 3D」场景无回归
```

> ⚠️ 已知局限（未改）：`deviceMeshes` 同时服务「选中描边」和「聚焦取景」，轮廓代理只是「体积最大的那个零件」，板卡坞取到的是一块 0.719 × 0.341 × 0.008 的薄板。第 65 轮试过无条件换 `largest` 反而更差；真正的解法是给聚焦单独维护一份**并集包围盒**（本轮只加了空盒时的兜底，不是常驻并集）。

---

## 四十五、第 70 轮：改首个空开位置，其他（复制出来的）空开跟着跑

### 现象

导轨上放 1 个空开后复制 6 个。**移动首个空开**时，3D 里另外 6 个空开**整体跟着平移**。

### 复现

`tools/_probe-rail-clone-move.mjs`（建 HD 柜 → 放 6U 导轨架 + 1 个空开 → **开 3D** → 复制 6 次走增量克隆 → 记录每个空开的 3D 世界 X 与模型组父节点 → 移动首个空开 → 再记录）。

修复前：

```
每个副本的 parentOwner = "6f58e574"（首个空开的模型组）   ← 克隆体挂在模板组里
移动首个空开 dx = +0.6811 m
❌ 其他空开被带着动了：6 个全部 delta = +0.681
```

### 根因

`buildDeviceIncremental()` 的导轨分支：

```ts
if (device.rail) {
  // 导轨上多台器件共用 railGroup，只克隆属于模板的那一部分。
  ...
  parent = sourceGroup;          // ← 克隆体挂成**模板的子节点**
}
```

注释按「多台器件共用一个 railGroup」写的，但 `buildRailObject()` 是**每台器件各建一个** `railGroup`（`const railGroup = new THREE.Group(); group.add(railGroup);`）并各自登记到 `deviceMeshes` / `deviceModelGroups`。于是复制出来的空开全部成了首个空开的子节点， `tryApplyRailDelta()` 平移首个空开的 railGroup 时，它们被整组带着走。

> 只有**导轨器件**中招：非导轨分支一直是 `parent = sourceGroup.parent`（平级）。

### 修复

```ts
parent = sourceGroup.parent ?? runtime.lodContent;
clone.position.copy(sourceGroup.position);
clone.quaternion.copy(sourceGroup.quaternion);
clone.scale.copy(sourceGroup.scale);
```

克隆体继承模板的局部变换后挂到**模板的父节点下**（与模板平级）。`belongsTo()` 过滤保留（模板组里若混有别的器件仍只克隆属于模板的那部分）。另外在 `parent.add(clone)` 之后补一次 `clone.updateWorldMatrix(true, true)` —— 换了父节点后父链的世界矩阵是旧的，下面的 `appendDeviceDetailBatches()` 按 `group.updateMatrixWorld(true)` 算实例矩阵会用到旧值。

### 实测

```
移动首个空开到 x = 300mm（空位）
  首个空开： groupPosX 0 → 0.291，模型组几何中心 -0.3406 → -0.0496（落到轨道中段）✓
  其余 6 个： 位置完全不变 ✓
✅ 其他空开位置未受影响；控制台无错误
```

截图确认：修复后首个空开单独出现在轨道中段，左侧剩 1 个、右侧 5 个原封不动。

### 探针注意点

- 目标坐标必须落在**空位**上：`layoutRailItems()` 会把越界坐标夹回轨道末端，夹到最后一个器件身上就看不出「移动是否正确」（`TARGET=300` 可用）。
- 一台设备在同一个实例批里可能占**多个**实例（每个零件一个），量包围盒必须遍历 `instancedDeviceIds` 的全部匹配下标，用 `indexOf` 只取第一个零件会得到有噪声的坐标。
- 复制必须发生在**开 3D 之后**，否则走整柜重建、复现不了。

---

## 四十六、第 71 轮：导轨上复制空开的落点顺序（右侧优先、且就近）

### 现象

导轨架上放 1 个空开后反复复制：第 1 个副本落到右侧紧邻，**第 2 个起直接跳到导轨最右端** （690.1 → 654.2 → 618.3 …）；源器件右侧紧邻被占、左侧有空位时则直接落到最左边。副本离源器件老远，再拖动源器件时非常容易摆乱。

### 复现

`tools/_probe-rail-dup-order.mjs`（`first` / `last` 两种模式）。修复前每次复制**首个**空开：

```
第 0 次后：[null]
第 1 次后：[null, 44.9]
第 2 次后：[null, 44.9, 690.1]      ← 跳到最右端
第 3 次后：[null, 44.9, 690.1, 654.2]
```

### 根因

`duplicateContainerChild()` 的导轨分支是「紧邻右 → 紧邻左 → 整条导轨从最右往左扫」：

```ts
const candidates = [
  clampRailStartMM(current.xEndMM + gap, ...),          // 紧邻右
  clampRailStartMM(current.xStartMM - spec.wMM - gap, ...), // 紧邻左
];
const targetX =
  candidates.find((x) => railPlacementFits(laid, spec, x, railSpec)) ??
  railFindFreeStartMM(laid, spec, railSpec);            // 最右优先
```

- 紧邻右被占 → 紧邻左有空位就直接落左（源器件在最左时就是「最左侧」）；
- 两侧都被占 → `railFindFreeStartMM()` 起点**从大到小**扫，落点恒为**最右**的空位。

### 修复

新增 `railFindFreeStartNearMM(items, candidate, spec, anchor)`（`utils/hd-rail.ts`）：

1. 源器件**右侧**有空间 → 沿右侧创建，取离源器件**最近**的空位（紧邻右放不下就往右找空档，不再跳到导轨最右端）；
2. 右侧整条导轨都放不下 → 才退到**左侧**，同样取最近；
3. 都放不下返回 `undefined`。

`duplicateContainerChild()` 改用这个函数。`railFindFreeStartMM()` 原样保留（仍有测试与注释说明它是「最右优先」口径）。**不碰** `railSnapStartMM()` / `resolveRailDrop()` —— 拖拽吸附对齐那套交互辅助完全不受影响。

### 实测

```
每次复制首个 / 最后一个空开，结果一致：
[null, 44.9, 80.8, 116.7, 152.6, 188.5, 224.4]   ← 全部沿源器件右侧依次排开
```

新增 5 条单元测试（`src/tests/hd-rail.test.ts`）：两侧都空取右、源在中间两侧都空仍取右、右侧紧邻被占取右侧**最近**空位（并断言旧口径会丢到更右）、右侧放不下才退左侧、左侧也放不下返回 `undefined`。`hd-rail.test.ts` 23 passed。

3D 端到端回归（`tools/_probe-rail-clone-move.mjs`）：副本现在紧贴源器件排开，移动首个空开后其余 6 个位置完全不变。

---

## 四十七、第 72 轮：3D 单击空白不应复位，且 2D / 3D 选中必须对齐

### 现象

1. 3D 视窗点机柜以外的地面 / 背景 → **触发复位**（关门 + 相机回默认视角）；
2. 复位后 3D 已经清选中，**2D 画布仍保持一个机柜被选中** —— 两侧不对齐；
3. 这时再点 2D 画布里那个「仍被选中」的机柜，**既选不中也不聚焦** （`selection` 的 key 没变，聚焦 effect 直接判重返回）。

### 根因

`Rack3DViewer.svelte` 里 3D 空白单击是**刻意不写 selection** 的（旧注释：只复位 3D 视图，否则等价于触发了 2D 画布的空白单击）：

```ts
instance.onSelectRack = (rackId) => {
  pickedRack = rackId;
  if (rackId) { layoutStore.setActiveRack(rackId); selection.selectRack(rackId); }
  // rackId === null：什么都不写 ← 2D 选中态留着
};
instance.onSelectDevice = (payload) => {
  ...
  } else if (!pickedRack) {
    instance?.closeAllDoors();
    if (view3D.autoFocus) instance?.resetView();   // ← 单击也复位
  }
};
```

于是「单击 = 3D 复位 + 2D 选中不动」，双击才是「同步清 2D 选中 + 复位」。

### 修复

- **单击空白**：`onSelectRack(null)` 里同步 `selection.clearSelection()`（2D / 3D 对齐）， `onSelectDevice(null)` **不再**关门 / 复位相机 —— 复位是**双击**的语义。
- **双击空白**：`onDoubleClickBlank` 里显式 `closeAllDoors()` + `resetView()`。（双击前的两次单击已经把 selection 清掉了，同步 effect 的「无选中」分支不会再跑，相机复位必须在这里显式做。）
- 新增 `blankClickSuppressReset` 标记：3D 单击空白触发的「无选中」同步 effect 只清选中、跳过关门 / 相机复位。**只在这次点击真的会改变 selection 时才置位**，避免「没东西可清」时残留标记、误吞掉下一次 2D 画布空白单击的复位。

### 实测

`tools/_probe-blank-click.mjs`（建 HD 柜 → 开 3D → 3D 点机柜 → 3D 单击空白 → 2D 点机柜 → 3D 双击空白）：

```
② 3D 点机柜后：     engineRack = 该柜，2D selected = true
③ 3D 单击空白后：   engineRack = null，2D selected = false，cam 不变
④ 2D 画布点机柜后： engineRack = 该柜，2D selected = true，cam 移动（聚焦）
⑤ 3D 双击空白后：   cam 回到 iso 预设（复位）
✅ 全部 7 项断言通过；控制台无错误
```

### 探针注意点

- 相机补间（`c.tween`）没结束时投影算出来的屏幕点会落在半路上 → 先等 `c.tween == null`。
- 投影点仍可能拾取不到（投影与射线口径不一致）→ 探针里加了「扫描画布找一个确实命中的点」兜底。
- 机柜处于选中态时，3D 视窗里会盖着机柜弹窗 DOM，`document.elementFromPoint` 可能不是画布。

---

## 四十八、第 73 轮

### 任务 1：2D 画布 HD 机柜宽高比对齐 3D

#### 根因

`rackWidthPx()` 用「19 英寸参考」折算宽度：

```ts
Math.round((BASE_RACK_WIDTH * rackWidthMm(rack)) / REFERENCE_WIDTH_MM);
```

HD 柜（815×2200mm / 74U）横向 `220×815/482.6 = 372px`，纵向却是 `74×22 = 1628px`。横向 px/mm = 0.4565，纵向 px/mm = `22 / (2200/74)` = 0.74 —— **2D 柜被画窄了约 1.62 倍**，与 3D 的物理比例 815/2200 = 0.3705 完全对不上。

#### 方案（Option A：只改宽度，不动 `U_HEIGHT_PX`）

`U_HEIGHT_PX` 是 Rack / RackDevice / canvas / AnnotationColumn / BayedRackView / dragdrop / export 共用的**纵向**常量，改它会波及所有纵向偏移，风险远高于收益。因此只让**同时声明了 `width_mm` 与 `height_mm`** 的机柜按物理宽高比折算宽度：

```ts
export function rackWidthPx(rack: DimensionedRack): number {
  const physicalWidth = rack.width_mm;
  const physicalHeight = rack.height_mm;
  if (physicalWidth > 0 && physicalHeight > 0 && rack.height > 0) {
    const rackHeightPx = rack.height * U_HEIGHT_PX;
    return Math.round((rackHeightPx * physicalWidth) / physicalHeight);
  }
  return Math.round((BASE_RACK_WIDTH * rackWidthMm(rack)) / REFERENCE_WIDTH_MM);
}
```

HD → `round(74×22×815/2200)` = **603px**；旧机柜（无 `height_mm`）像素口径**完全不变**。只声明一个物理尺寸（`width_mm` 或 `height_mm` 之一）时仍走旧口径，避免半吊子数据被误折算。

顺带修 `stores/canvas.svelte.ts` 的 `zoomToDevice()`：`dualViewWidth` 原来硬编码 `BASE_RACK_WIDTH * 2 + DUAL_VIEW_GAP`，改为 `rackWidthPx(rack) * 2 + DUAL_VIEW_GAP` （旧机柜取值相同，行为不变）。

#### 实测（`tools/_probe-rack-aspect.mjs`）

```
2D：HD 603×1666（比例 0.3704）  旧 19" 柜 220×962
3D：HD 柜外壳 0.821m × 2.224m（比例 0.3692）
✅ 旧 19 寸机柜 2D 宽度仍是 220px
✅ HD 机柜 2D 宽度 = 603px
✅ HD 2D 宽高比 ≈ 物理宽高比（0.3704 vs 0.3705）
✅ 横纵 px/mm 各向同性（0.7399 / 0.7400）
✅ 2D 柜体宽高比 ≈ 3D 柜外壳宽高比（0.3619 vs 0.3692）
```

导轨器件的宽高都由同一个 `mmToPx` 换算（`wMM*mmToPx` / `hMM*mmToPx`），板卡用 `hdCardWidthPx(列宽, pxPerMm)`，宽度变化后依然自洽。

### 任务 2：导出 PNG/SVG 支持板卡坞与导轨架

`src/lib/utils/export/svg.ts` 原来有三处缺口：

1. `const RACK_WIDTH = BASE_RACK_WIDTH;` —— 导出永远按 19" 柜宽画，HD 柜被压窄；
2. **容器子设备被当成机柜级设备整宽绘制**（`filterDevicesByFace` 没有过滤 `container_id`，而 `Rack.svelte` 的 `visibleDevices` 过滤了）；
3. 没有板卡坞 / 导轨架的任何版式（标题带、槽位编号、DIN 轨道、按毫米排布的器件）。

#### 改动

- 宽度改为逐机柜 `rackWidthPx(rack)`（独立机柜、bayed 组、viewBox、图例/二维码列位全部跟着走）。
- 机柜级设备过滤掉 `container_id`；子设备按父容器分组后画在容器内部。
- 新增容器版式（镜像 `RackDevice.svelte`）：
  - 板卡坞：标题带 + 下沉卡槽井 + 12 列槽位编号 + 固定物理宽度（49mm）的板卡；
  - 导轨架：蓝色安装板 + 标题带 + DIN 轨道 + 按 `railXStartMM` 毫米坐标排布的器件；
  - 通用容器：按 `slotGeometry`（列 / `width_fraction`）摆放子设备。
- HD 机柜补画 2U 横梁（`computeBeamRanges` + `isBeamUnitFromFrames`）。
- 图例：导轨器件改标实际毫米尺寸（`空开 (36×98mm)`），U 数对导轨排布没有意义。

#### 实测（`tools/_probe-export-hd.mjs`）

```
导出 SVG：1486×1741，机柜 1 台，设备 16 个（容器子设备 12 个）
结构统计：{"bayWellCells":24,"railPlates":2,"dinRails":2,"slotNumbers":18}
控制台无错误
```

截图 `tools/_export-hd.png`：HD 柜按新宽度绘制，板卡坞有标题带 + 01..12 编号 + 板卡，导轨架有蓝色安装板 + DIN 轨道 + 空开，图例列出 `空开 (36×98mm)`。

---

## 四十九、第 74 轮

### 需求

> 去掉 3D 渲染窗口单击非机柜空白区域的 2D 画布选中移除功能；鼠标单击 3D 视窗的空白区域不触发任何事件。

### 改动

第 72 轮把「单击空白」做成「同步清 2D 选中、不复位相机」，本轮按用户要求**整体撤销**，并且要的是真正的**无事件**（连 3D 自己的选中都不动），所以必须在引擎层提前返回 ——只在 viewer 里把回调改空是不够的：`pick()` 已经先跑过 `setSelectedRack(null)`，3D 轮廓照样会消失。

`rack-scene.ts` 的 `pick()`：

```ts
const { rackId, device } = this.hitTestRacks();

// 第 74 轮：单击**空白区域**（既没命中机柜也没命中设备）不触发任何事件 ——
// 不清 3D 选中、不改活动机柜、不回调 viewer、不动相机 / 门。
if (rackId === null && device === null) return;
```

必须放在 `setSelectedRack` / 任何回调**之前**，否则就不是「什么都不发生」。

`Rack3DViewer.svelte` 侧只需更新注释：`onSelectRack(null)` / `onSelectDevice(null)` 现在**只**由「xray 模式下点到机柜外壳」触发（外壳在 xray 下不参与选中，仍按点空白处理）， `blankClickSuppressReset` 保留为这条路径服务。双击空白（`onDoubleClickBlank`）不变，它本来就显式做 `clearSelection + closeAllDoors + resetView`。

### 实测（`tools/_probe-blank-click.mjs`，断言已按新契约改写）

```
① 初始：            engineRack = 该柜，2D selected = true，cam [0,3.9,23.33]
② 3D 点机柜后：     同上（本来就选中）
③ 3D 单击空白后：   engineRack / 2D selected / cam **全部不变**
④ 2D 画布点机柜后： 仍然选中
⑤ 3D 双击空白后：   engineRack = null，2D selected = false，cam [13.96,11.25,18.53]
✅ 8 项断言全通过；控制台无错误
```

注意：⑤ 用的是与 ③ **同一个屏幕点**，说明该点确实是空白（双击能复位、单击无反应）。

---

## 五十、第 75 轮

### 需求

> 2D 画布的单击空白等价于 3D 渲染里的双击空白。

### 现状（先实测再改）

`tools/_probe-canvas-blank-click.mjs` 实测发现 2D 画布空白单击**并没有**等价于 3D 双击空白：

| 动作                     | 3D 双击空白 | 2D 画布单击空白（改前）  |
| ------------------------ | ----------- | ------------------------ |
| 清 2D / 3D 选中          | ✅          | ✅                       |
| 清 `activeRackId`        | ✅          | ❌ **没清**              |
| 关所有柜门               | ✅          | ✅（靠「无选中」effect） |
| 相机回全景               | ✅          | ✅（靠「无选中」effect） |
| **什么都没选中时也复位** | ✅          | ❌ **什么都不做**        |

根因：`Canvas.svelte` 的 `handleCanvasClick` 只调 `selectionStore.clearSelection()`，而 `selection.clearSelection()` **不会**清 `activeRackId`（见 Rack3DViewer 里那条「判断依据只能取 selection store」的注释）；3D 侧的关门 / 复位完全依赖「无选中」同步 effect —— selection 早已是空时点空白不会触发任何 effect。

### 改动

1. `three/view.svelte.ts`：新增「点空白复位」请求计数 `resetRequests` + `requestFullReset()`。2D 组件不该直接碰 3D 控制器，只 +1，由 `Rack3DViewer` 的 `$effect` 消费；3D 面板没开时没人消费，2D 侧不受影响。
2. `Rack3DViewer.svelte`：抽出 `resetFromBlank()`（清选中 + 清 activeRackId + 清 picked/anchor + `controller.clearSelection()` + `closeAllDoors()` + `autoFocus` 时 `resetView()`）， `onDoubleClickBlank` 与新的 `resetRequests` effect **共用**它 —— 两条路径不可能再跑偏。
3. `Canvas.svelte` 的 `handleCanvasClick`：`clearSelection()` 之外补 `layoutStore.setActiveRack(null)` + `view3D.requestFullReset()`。

### 实测

`tools/_probe-canvas-blank-click.mjs`（8 项断言全通过）：

```
① 3D 点机柜后：        engineRack = 该柜，activeRackId = 该柜，cam [0,3.9,23.33]
② 2D 空白单击后：      engineRack = null，activeRackId = null，2D 取消选中，cam [13.96,11.25,18.53]
③ 拖拽旋转后（无选中）：cam [-8.96,19.38,15.05]，选中仍为空
④ 再点 2D 空白：       cam [12.79,10.4,16.98] —— **无选中时也复位**
```

④ 的机位与 ② 不完全相同是预期的：`resetView()` 按 `sceneBox()` 取景，门开合会改变包围盒（② 时门还开着，④ 时门已关），所以只断言「相机动了 + 回到预设机位附近」。

回归：`tools/_probe-blank-click.mjs`（第 74 轮）8 项仍全通过 —— 3D 单击空白依旧无事件。

---

## 五十一、第 76 轮

### 需求

> 做一次设备库类别优化：本项目只考虑电源中的大/小电源、层板中的 12U 板卡坞和 6U 导轨架，
> 以及能放入板卡坞/导轨架的设备；其余设备隐藏；分类下内容为 0 时隐藏；
> “其他”混杂多种类型，要按设备类型分组。

### 改动

1. `hd-card.ts`：新增 `isBayFrameType()` / `isBayCardDeviceType()`。
   板卡判据沿用全项目稳定口径 `hd-card-*` 前缀，并补 `hdLightCount` 以支持自定义板卡。
2. `deviceFilters.ts`：新增项目设备库口径 `isProjectPaletteDevice()` /
   `filterProjectPaletteDevices()` / `groupProjectDevicesByType()`：
   - 容器：只保留 `hd-frame-12u-bay` + `hd-frame-6u-rail`；
     数据里已有的 12U 导轨架 / 6U 空板一并隐藏。
   - 板卡：可插入板卡坞的 `hd-card-*`。
   - 导轨器件：`railDeviceSpec(device) !== null`，覆盖空开、大/小电源、首尾模块。
   - 其他 starter / 品牌 / 自定义设备全部隐藏。
   - 子分组：板卡坞 / 导轨架 / 板卡 / 导轨器件，空分组直接省略。
3. `DevicePalette.svelte`：在 `allPaletteDevices` 之前统一应用项目过滤，
   品牌、类别、A-Z、搜索、Pin 共用同一池；类别模式渲染类型子分组；
   默认展开类别从已隐藏的 `server` 改为 `power`。
4. `starterLibrary.ts`：`hd-psu` 显示名由「电源」改为「小电源」，与「大电源」对齐。

### 实测

针对性 vitest 17 项全通过，`svelte-check` 0 error / 0 warning。浏览器实测：

```
类别模式：电源(2) / 层板(2) / 其他(9)
其他子分组：板卡(6) / 导轨器件(5)
品牌模式：通用(13)，旧品牌分区全部消失
A-Z 模式：全部设备(13)
搜索 server：无结果；搜索 板卡：6 项
控制台无错误
```

截图：`tools/_palette-category-optimized.png`。
