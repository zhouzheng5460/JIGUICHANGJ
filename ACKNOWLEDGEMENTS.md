# Acknowledgements

本项目自身为闭源专有软件（见 `LICENSE`），非 MIT 授权。以下仅记录上游与第三方组件的许可证及署名义务，相关组件仍按其各自许可证条款执行。

本项目受益于众多开源项目、社区与贡献者。本文用于记录这些让项目成为可能的工作。

---

## Attribution

These projects are credited as required or strongly encouraged by their licenses:

### NetBox Device Type Library

**Project:** [netbox-community/devicetype-library](https://github.com/netbox-community/devicetype-library) **License:** [Creative Commons Zero v1.0 Universal (CC0)](https://creativecommons.org/publicdomain/zero/1.0/)

NetBox devicetype-library 提供了本配置器设备库所使用的设备类型定义。这个社区维护的库包含来自全球厂商的数百种设备定义。

While CC0 requires no attribution, we credit the NetBox community for their extensive work maintaining this invaluable resource.

### Dracula Theme

**Project:** [Dracula Theme](https://draculatheme.com/) **License:** [MIT](https://github.com/dracula/dracula-theme/blob/main/LICENSE)

本项目的视觉设计大量借鉴 Dracula 配色。标志性的紫、粉、青色来自 Dracula 精心设计的配色方案。

---

## Thanks

These projects and communities don't require attribution, but we're grateful for their contributions:

### Device Images

**Project:** [vastoholic/draw-io](https://github.com/vastoholic/draw-io)

本项目中的许多设备图片来自 vastoholic 的 Draw.io 图形库。 This collection of rack device SVGs saved countless hours of image work. Per the repository README, these files are "freely shareable to anyone who wishes to use them in any project" with no attribution required—but we appreciate the contribution nonetheless.

### Core Dependencies

以下开源库支撑了本项目的运行：

| Package | Purpose | License |
| --- | --- | --- |
| [Svelte](https://svelte.dev/) | UI framework | MIT |
| [panzoom](https://github.com/anvaka/panzoom) | Pan and zoom interactions | MIT |
| [Fuse.js](https://www.fusejs.io/) | Fuzzy search | Apache-2.0 |
| [jsPDF](https://github.com/parallax/jsPDF) | PDF export | MIT |
| [JSZip](https://stuk.github.io/jszip/) | ZIP file creation | MIT |
| [Zod](https://zod.dev/) | Schema validation | MIT |
| [qrcode](https://github.com/soldair/node-qrcode) | QR code generation | MIT |
| [js-yaml](https://github.com/nodeca/js-yaml) | YAML parsing | MIT |
| [pako](https://github.com/nodeca/pako) | Compression | MIT |

### UI Components

| Package                         | Purpose             | License |
| ------------------------------- | ------------------- | ------- |
| [Lucide](https://lucide.dev/)   | Icons               | ISC     |
| [Bits UI](https://bits-ui.com/) | Headless components | MIT     |

### Development Tools

| Package | Purpose | License |
| --- | --- | --- |
| [Vite](https://vitejs.dev/) | Build tool | MIT |
| [Vitest](https://vitest.dev/) | Testing framework | MIT |
| [Playwright](https://playwright.dev/) | E2E testing | Apache-2.0 |
| [TypeScript](https://www.typescriptlang.org/) | Type safety | Apache-2.0 |
| [ESLint](https://eslint.org/) | Linting | MIT |
| [Prettier](https://prettier.io/) | Formatting | MIT |

### Communities

- **[r/homelab](https://reddit.com/r/homelab)** — The homelab community that inspired this project
- **[r/selfhosted](https://reddit.com/r/selfhosted)** — Fellow self-hosters sharing knowledge and enthusiasm

---

## Contributors

<!-- ALL-CONTRIBUTORS-LIST:START -->

| Avatar | Contributor | Contributions |
| --- | --- | --- |
| <img src="https://github.com/ggfevans.png" width="50" alt="ggfevans"> | [@ggfevans](https://github.com/ggfevans) | Creator, maintainer |
| <img src="https://github.com/Daishi1938.png" width="50" alt="Daishi1938"> | [@Daishi1938](https://github.com/Daishi1938) | Bug reports |
| <img src="https://github.com/mondychan.png" width="50" alt="mondychan"> | [@mondychan](https://github.com/mondychan) | Code contributions |
| <img src="https://github.com/troyfontaine.png" width="50" alt="troyfontaine"> | [@troyfontaine](https://github.com/troyfontaine) | Code contributions |

<!-- ALL-CONTRIBUTORS-LIST:END -->

To add yourself to this list, see [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Contributions by Release

Contributors who made merged pull requests in each release. For the full contributors table, see above.

### v26.9.0

- No external contributors in this release

### v26.8.0

- @githappens: feat: derive connector gender for display (compute-only) (#3121, #3120, #3087)

### v26.7.0

- No external contributors in this release

### v26.6.6

- No external contributors in this release

### v26.6.5

- No external contributors in this release

### v26.6.4

- No external contributors in this release

### v26.6.2

- @ilanKushnir: feat(kws): fix module widths/depths, drop U from names, add magnetic patch panels (#1912)

---

## AI Development

本项目在开发中使用 Anthropic 的 [Claude](https://claude.ai/) 进行 AI 辅助。 Commits with substantial AI contributions are marked with `Co-authored-by` tags.

We recognize the nuanced nature of AI development tools—they're trained on the collective work of developers worldwide, including many in the communities acknowledged above. We're grateful both for the tool and for the broader ecosystem of shared knowledge that makes it possible.

---

_This document follows the spirit of the [all-contributors](https://allcontributors.org/) specification._
