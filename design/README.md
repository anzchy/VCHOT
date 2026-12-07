# design/

创投线索的设计资料：**如实记录网站现在的设计**（继承自 AIHOT 的样式），用来保证以后改页面时风格一致。从 [DESIGN.md](DESIGN.md) 开始。

| 内容 | 入口 | 用途 |
|---|---|---|
| 设计规范 | [DESIGN.md](DESIGN.md) | 布局、token、组件、键盘与焦点、品牌、改页面必须遵守的规则、已知不一致 |
| 用户旅程 | [mockup/journeys.html](mockup/journeys.html) | 读者、订阅者与 Agent、管理员三个角色的路径；每步标明线上状态，嵌入对应的单页稿 |
| 单页稿 | [mockup/](mockup/manifest.json) | 12 张静态 HTML 示意稿，用 `tokens.css` 和 `mockup.css` 搭出；`manifest.json` 登记每张稿对应的路由、角色和台账行 |
| 功能台账 | [../docs/feature-ledger.md](../docs/feature-ledger.md) | 每个功能现在是否可用、怎么确认；改页面前先查这里 |

## 怎么用

- **改页面之前**：在台账里找到这个功能现在的状态；在旅程里看改动影响哪个角色的哪一步；按 DESIGN.md 第 4 节的 token 和第 9 节的规则写样式。
- **改页面之后，同一次提交里**：更新台账对应行；更新旅程和对应的单页稿（并检查 `manifest.json`）；设计规则变了，更新 DESIGN.md。
- 单页稿是**静态快照**，数据是示例，不代表线上功能存在；打开方式：用浏览器直接打开 `mockup/journeys.html`，或单张 `mockup/*.html`。
- `mockup/tokens.css` 的数值取自 `apps/web/app/app.css`；改了 `app.css` 的 token，同一次提交里改它。

## 验证边界

- 设计规范和单页稿来自读代码和渲染截图，没有做过对比度计算，不能声称达到 WCAG。
- 单页稿没有覆盖：条目页的全部状态、报告（日报周报月报）页面、事件页、关于页、反馈页、主题页。需要时按同样的做法补，并在 `manifest.json` 登记。
