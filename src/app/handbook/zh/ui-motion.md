## 动效规范

组件页直接展示当前示例的动效。按钮、开关和页签可直接操作，入场、提示和进度可用 **Play** 播放。预览、复制和插入共用编辑器里的源码，**Reset** 恢复本例。需要比较参数和静态结果时，打开 **Motion** 分类中的专项示例。

在 **UI Kit** 搜索下表中的示例名或组件名。**Play** 从头播放当前示例，支持局部更新的示例还可点 **Update component**。时长和缓动见 **Design Tokens → Motion**。

| 使用场景 | 组件与触发条件 | UI Kit 示例 |
| --- | --- | --- |
| 弹框 | `Dialog` 默认从中心展开淡入，关闭时立即归还焦点，弹框和遮罩一起淡出。 | **Dialog entry** |
| 锚点浮层、抽屉 | `Popover` 默认在触发点附近淡入淡出，`Drawer` 从右侧滑入、滑出。 | **Popover reveal**、**Drawer slide** |
| 短消息 | `Toast` 默认在内容区上移淡入，手动关闭时淡出。临时反馈可选 `placement: "floating"`。 | **Toast message**、**Toast queue** |
| 数值更新 | `KeyValue` 设 `motion: "roll"`，前后两次 `value` 都是数字时，增加向上滚动，减少向下滚动。 | **Number roll** |
| 行增删、排序 | `List` 或 `Table` 设 `motion: "auto"`，使用对象数组 `dataSource` 和稳定唯一的 `rowKey`。更新前后任一页超过 80 行时直接显示新结果。 | **List changes**、**Table sort** |
| 展开详情 | `Disclosure` 默认平滑展开和收起。 | **Expand details** |
| 树与文件树 | `Tree` 和 `FileTree` 展开或收起分支时过渡高度。 | **Tree**、**FileTree** |
| 下拉与提示 | `Select`、`MultiSelect`、选项式 `Menu` 和 `Tooltip` 打开时淡入。选择、关闭和键盘聚焦立即生效。 | **Select**、**MultiSelect**、**Tooltip** |
| 表单校验 | 字段或表单错误首次出现时短暂淡入。文字、错误标识和焦点立即可用。 | **Input** |
| 分页 | `Pagination` 切到新页时淡入内容。按需加载时，在新页数据到达后播放。 | **Pagination** |
| 等待处理 | 行内用 `Spinner`，整块内容等待用 `Loading`，总量未知用省略 `value` 的 `Progress`。同一区域只用一种循环提示。 | **Spin**、**Sweep** |
| 进度和阶段 | `Progress` 在总量不变且数值增加时平滑前进，回退时直接定位。`Steps` 的当前进行中步骤显示呼吸光环，推进时连线横向向右、纵向向下填充。更新完整的 `items`，保持标题和顺序稳定。 | **Fade up & highlight**、**Step transition** |
| 强调当前任务 | `Text` 可设 `motion: "shimmer"`。`Badge` 设 `motion: "pulse"` 后仅在 `status: "in_progress"` 时循环。 | **Shimmer**、**Pulse** |
| 卡片 | `Card.motion` 可分别设置 `enter: "fadeUp"` 和 `update: "highlight"`。更新带 `id` 的子项时，最近的启用高亮的卡片短暂亮起。 | **Fade up & highlight** |

**提示的生命周期**　悬浮 Toast 在当前 Webview 右上角排队，同时最多显示三条。弹框有独立队列。排队期间不计时，显示后默认保留 5 秒。鼠标停留、键盘聚焦、窗口失焦或页面隐藏时暂停计时。`durationMs` 接受 0 到 60000 的整数，0 表示手动关闭。面板关闭时清理提示，历史保留行内文字。需要用户处理的错误用常驻 `Alert`。

**关闭动效**　`Dialog`、`Popover`、`Drawer`、`Toast`、`Spinner`、`Loading`、`Progress`、`Steps`、`Button`、`Tabs` 和 `Skeleton` 默认使用 `motion: "auto"`。给 `Form` 或 `Dialog` 设置 `motion: "none"` 会同时关闭内部预设动效，Toast 计时仍生效。`Card` 通过省略对应预设关闭动效。

**更新和回放**　给组件指定稳定的 `id`，数据变化时用 `updateComponent` 提交新值。初次渲染没有旧数值或旧行可供过渡。状态始终用文字表达，暂停、失败或完成时停止循环提示。历史回放、折叠的表单和减少动态效果模式保持静态。脚本只传经校验的配置和业务数据。

```ts
import { ui } from "dext";

const view = await ui.render(ui.Card({
  title: "审查", motion: { enter: "fadeUp", update: "highlight" },
  children: [ui.Progress({ id: "review", label: "已审查批次", value: 3, max: 10 })]
}));
const result = await ui.confirm({ message: "展示下一次进度更新？", onCancel: "return" });
if (result.confirmed) await view.updateComponent("review", { value: 8 });
```

### 默认交互

普通动作按钮按下时立即改变状态色，点击后从按下位置扩散轻量涟漪。键盘激活从中心扩散，焦点框、文字和图标保持稳定。主操作、普通操作和危险操作共享反馈节奏，使用不同强度。纯图标、幽灵按钮使用状态色，导航和选择控件保留选中标识。禁用或加载中的按钮跳过按压反馈。

在 **Button feedback** 对比默认反馈、自定义按压和静态按钮。更新某个阶段只覆盖该阶段的默认行为。短反馈、选中变化、涟漪分别使用 80、120、180 毫秒的主题令牌。减少动态效果和高对比度下通过状态色和焦点辨认操作。出现双重反馈时，检查业务是否对同一操作添加了额外播放或重复的事件监听。

### 编排与交互

| 场景 | 写法和操作 | UI Kit 示例 |
| --- | --- | --- |
| 分组入场 | `Stack`、`Grid` 的 `motion.enter` 选 `fade`、`fadeUp` 或 `scaleIn`。`order` 选 `stagger`（默认交错）、`sequence`（依次）或 `parallel`（同时）。`from` 选 `first`、`last` 或 `center`。 | **Stagger in**、**Timeline**、**Parallel entry** |
| 按钮 | `Button` 默认保留悬停、焦点和按压反馈，`motion: "ripple"` 从点击处扩散，键盘激活时从中心扩散。 | **Ripple button** |
| 操作结果 | 用 `Alert` 搭配 `tone: "success", motion: "check"` 或 `tone: "error", motion: "shake"`。只强调一次，文字说明结果和修复方法。 | **Success check**、**Error shake** |
| 加载占位 | `Skeleton` 默认扫光。完成加载后用真实内容替换占位。 | **Skeleton sweep** |
| 页签 | `Tabs` 切换时默认淡入新面板。设 `motion: "shared"`，并在两个面板为对应的 `Card` 设置相同的 `motion.shared`。每个面板内同一标识只用一次。 | **Tab switch**、**Shared card** |
| 拖动抽屉 | `Drawer` 设 `motion: "drag"` 后，向右拖动标题超过抽屉宽度的三分之一松手关闭，短拖回弹。也可点关闭按钮或按 Esc。 | **Drag drawer** |

以下示例让三张卡片依次出现。编排只影响直接子项的入场，数据一次提交，无需脚本等待。默认交错间隔 45 毫秒，依次入场的间隔等于单项时长。首尾启动间隔最多 360 毫秒，较长序列会重叠，超过 80 个直接子项时立即显示。键盘焦点进入时直接显示最终状态。

```ts
import { ui } from "dext";

await ui.render(ui.Stack({
  motion: { enter: "fadeUp", order: "sequence", from: "first" },
  children: ["源码检查", "单元测试", "构建检查"].map(title =>
    ui.Card({ title, children: [ui.Text({ text: "通过" })] }))
}));
```

### 快速开始与迁移

省略 `motion` 使用组件默认值。将面板设为 `motion: "none"` 可以关闭其中的动效。UI Kit 的 **Static** 只改变当前预览。已有脚本可继续用 `"roll"`、`"pulse"`、`"ripple"` 和 `{ enter: "fadeUp" }`。要调整时长，把 `"roll"` 换成 `{ update: { effect: "roll", durationMs: 260 } }`，把 `enter: "fadeUp"` 换成 `enter: { effect: "fadeUp", distance: 12 }`。

### 动效类与复用

`ui.motion("Card", config)` 在调用端保存独立配置。`.with({ enter: { effect: "fadeUp", durationMs: 300 } })` 继承同效果的其他参数，切换效果时清除旧参数。`.build()` 返回可传给组件的普通对象。参见[完整示例](./ui-examples.md#动效示例)。局部更新省略 `motion` 会保留原配置，传入新配置会整体替换。

### 组件能力与参数

下表列出可显式配置的阶段。单次反馈默认使用主题令牌，通常为 120–240 毫秒。`durationMs` 设为 0 直接显示终态。表中的 `cycleMs` 表示 `active.durationMs` 的非零范围。`delayMs`、`repeat` 默认 0，活动效果省略重复次数时持续到状态改变。`ease: "spring"` 的 `bounce` 默认 0.25。`distance`、`x`、`y` 以像素计，旋转以度计，缩放和位移阈值使用比例。

{{motionGuide}}

默认令牌为快速反馈 80 ms、普通反馈 120 ms、切换 180 ms、入场 240 ms、旋转 900 ms、呼吸 1600 ms、扫光文字 2200 ms。方向位移默认 8 px，悬停抬升 2 px，错误摇动 3 px。拖动用方向、关闭比例和回弹曲线。超过 80 个直接子项或可见数据行时跳过编排或行过渡。

`order: "grid"` 根据实际行列位置扩散。`timeline` 数组为每个直接子项设置唯一 `id`、相对起点 `atMs` 和 `enter`，包含延迟与重复在内总长不超过 3000 毫秒。`frames` 和 `timeline` 的范围表示数组长度。`keyframes` 的各帧使用相同属性，`offset` 从 0 递增到 1，最后一帧透明度和缩放恢复 1，位移与旋转恢复 0。禁止 CSS、选择器和脚本回调。

### 排查动效

没有播放时检查父级禁用、系统减少动态效果、强制颜色、折叠和历史状态。刚完成的报告只保留有限入场和浏览过渡。数字需要前后两次不同的数值，列表需要稳定唯一的行键。反复播放时检查是否重建节点。持续扫光应在完成、取消或失败时改为 `"none"`。配置报错时按属性路径核对阶段与效果。引擎加载失败时可直接操作静态内容。

在 UI Kit 的 **Motion** 中搜索以下名称。

{{motionIndex}}

### 规范与实现依据

- 按钮的涟漪由浏览器在独立伪元素上播放，首次点击即可显示。UI Kit 按需加载本地 Anime.js，用于[时间轴](https://animejs.com/documentation/timeline/)、[交错](https://animejs.com/documentation/utilities/stagger/)、[拖拽](https://animejs.com/documentation/draggable/) 和[布局转场](https://animejs.com/documentation/layout/)。Code 只传组件属性。
- 顺序与节奏参考 [Fluent 2 Motion](https://fluent2.microsoft.design/motion)。减少动态效果、拖拽替代操作和页签键盘行为分别参考 [WCAG 2.3.3](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html)、[WCAG 2.5.7](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html) 和 [WAI-ARIA Tabs](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)。
- 提示的堆叠和暂停参考 [Fluent 2 Toast](https://fluent2.microsoft.design/components/web/react/core/toast/usage) 与 [Radix Toast](https://www.radix-ui.com/primitives/docs/components/toast)。列表和数字参考 [AutoAnimate](https://auto-animate.formkit.com/) 与 [NumberFlow](https://number-flow.barvian.me/vanilla)。这些是设计参考。时长、队列容量、行数和拖动阈值由 Dext 设定。
