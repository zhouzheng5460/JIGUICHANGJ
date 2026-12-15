<p align="center">
  <a href="https://github.com/zhouzheng5460/JIGUICHANGJ">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/Rackula-lockup-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="assets/Rackula-lockup-light.svg">
      <img src="assets/Rackula-lockup-dark.svg" alt="Rackula" width="420">
    </picture>
  </a>
</p>

<p align="center">
  <strong>机柜 3D 配置器</strong><br>
  拖拽式机柜布局设计与三维可视化：把机柜、设备和板卡放进同一个可交互的场景里。
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-%E4%B8%93%E6%9C%89-ef4444?style=for-the-badge&labelColor=44475a" alt="许可证：专有，非 MIT"></a>
  <img src="https://img.shields.io/github/v/release/zhouzheng5460/JIGUICHANGJ?style=for-the-badge&labelColor=44475a&color=ff79c6" alt="最新版本">
  <a href="docs/deployment/SELF-HOSTING.md"><img src="https://img.shields.io/badge/self--host-Docker-50fa7b?style=for-the-badge&labelColor=44475a&logo=docker&logoColor=white" alt="自托管"></a>
  <img src="https://img.shields.io/badge/versioning-CalVer-ff79c6?style=for-the-badge&labelColor=44475a" alt="版本规则">
  <a href="https://github.com/zhouzheng5460/JIGUICHANGJ/actions/workflows/test.yml"><img src="https://img.shields.io/github/actions/workflow/status/zhouzheng5460/JIGUICHANGJ/test.yml?style=for-the-badge&labelColor=44475a" alt="CI"></a>
</p>

<p align="center">
  <img src="assets/Rackula-hero-drac.gif" alt="Rackula 演示" width="500">
</p>

<p align="center">
  <img src="assets/screenshot-dracs-rack.png" alt="Rackula 机柜布局示例" width="500">
</p>

---

## 功能特性

- 从真实硬件库拖拽设备到机柜中
- 使用 NetBox devicetype-library 的真实设备图片，而不是灰色方块
- 导出 PNG、PDF 或 SVG 布局图，用于文档和变更申请
- 通过 URL 或二维码分享布局，无需附加文件
- 移动端友好的界面，适合现场使用
- 支持并柜分组，适用于 AV 安装和多机柜部署
- 可选持久化存储与 API 布局同步
- 可通过 Docker、Proxmox LXC 或裸机自托管
- 可选本地账号或 OIDC 认证，适用于多人协作部署

## 适用人群

| 人群 | 使用场景 |
| --- | --- |
| **家庭实验室玩家** | 上架前先规划好服务器机柜，移动的是像素，不是 4U 服务器。 |
| **AV 技术员** | 使用并柜支持规划音频安装、功放机柜、配线架和处理器链路。 |
| **网络工程师** | 记录并规划交换机/路由器拓扑，导出到运维手册和变更申请。 |
| **数据中心团队** | 规划托管机柜和企业机柜布局，通过 URL 与团队共享。 |
| **师生** | 用可视化、可动手的方式讲解网络与基础设施概念，无需授权码。 |

## 为什么做这个？

你可能会问，为什么要画一个假机柜，搞得像 IT cosplay？我会说：那别画啊，走开！不过话说回来：

- **先规划再施工**。移动鼠标总比搬运那台装满硬盘的 4U 服务器轻松，你的肩膀会感谢你。
- **记录现有布局**，清楚知道什么设备在哪里。
- **因为可以**。

## 机柜单位说明

机柜以 U（rack unit）为单位衡量。1U 等于 1.75 英寸的垂直空间，常见的全高机柜为 42U。Rackula 按整 U 建模：设备占据整数个 U，并在整 U 边界安装，与 EIA-310 标准中导轨固定设备的方式一致。如果某设备位于 U5，它就是真的在 U5，而不是悬浮在上方半个单位处。

小于 1U 的设备（例如半高支架或并排的半宽设备）不会直接固定到导轨上，而是安装在占用 1U 的承载架（支架、托盘或搁板）里。承载架固定到导轨，小设备再固定到承载架。

## 快速开始

### 在线体验

**[count.racku.la](https://count.racku.la)** 是上游 Rackula 社区演示站点，无需注册即可使用。本项目为闭源专有分支，正式部署请使用下方自托管方式。

### 使用 Docker 自托管

以下为仅前端的运行方式（浏览器会话之间不持久化）：

```bash
docker run -d -p 8080:8080 <你的私有镜像>:latest
```

或使用 Docker Compose：

```bash
curl -fsSL https://raw.githubusercontent.com/zhouzheng5460/JIGUICHANGJ/main/deploy/docker-compose.persist.yml -o docker-compose.yml
mkdir -p data && sudo chown 1001:1001 data
docker compose up -d
```

打开 `http://localhost:8080` 即可开始使用。

### 从源码构建

```bash
git clone https://github.com/zhouzheng5460/JIGUICHANGJ.git
cd JIGUICHANGJ && npm install && npm run build
```

`dist/` 目录就是纯静态文件，按任意方式托管即可。

### 在 Proxmox 上部署（LXC）

> **注意：** LXC 目前处于预发布阶段。详见[自托管指南](docs/deployment/SELF-HOSTING.md)与其中的手动安装说明。

### 安全与认证

生产环境部署请配置 API 安全与认证：

```bash
# 生成密钥
openssl rand -hex 32  # API 写入令牌
openssl rand -hex 32  # 会话密钥（启用认证时）
```

在 `.env` 文件中设置 `CORS_ORIGIN`、`RACKULA_API_WRITE_TOKEN`，以及可选的 `RACKULA_AUTH_MODE`（`none`、`local` 或 `oidc`）。

完整配置（认证模式、环境变量与 TLS 设置）见[自托管指南](docs/deployment/SELF-HOSTING.md)。

## 关于 AI 辅助开发

本项目在开发中大量使用 Claude 进行 AI 辅助。我负责告诉它要做什么，然后不停地说“不，不是这样”。AI 负责敲键盘。对 AI 贡献较大的提交会标注 `Co-authored-by`，我们不会假装看不见。

## 文档

- [架构概览](docs/ARCHITECTURE.md)
- [技术规格](docs/reference/SPEC.md)
- [自托管指南](docs/deployment/SELF-HOSTING.md)
- [变更日志](CHANGELOG.md)
- [开发记录](RACK3D.md)
- [问题反馈](https://github.com/zhouzheng5460/JIGUICHANGJ/issues)

## 致谢

本项目面向 [r/homelab](https://reddit.com/r/homelab) 和 [r/selfhosted](https://reddit.com/r/selfhosted) 社区，配色来自 [Dracula Theme](https://draculatheme.com/)，设备数据来自 [NetBox devicetype-library](https://github.com/netbox-community/devicetype-library)。完整署名见 [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md)。

## 许可证

本项目为**闭源专有软件**，采用“保留所有权利”许可：**非 MIT**，且不授予任何第三方使用、复制、修改或分发本项目的权利。详见 [LICENSE](LICENSE)。

第三方组件仍按其各自许可证执行，详见 [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md)。
