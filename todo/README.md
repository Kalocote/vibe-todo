# 待办清单（todo）

这里放待办清单专属、以后可以整体搬走的代码。

## 现在放在这里

- `logic.js`：读档整理、重复日期、排序、智能视图等纯逻辑，浏览器和 Node 测试共用。
- `app.js`：页面交互脚本，从 `todo.html` 拆出，负责渲染、筛选、拖拽、导入导出与撤销。

## 暂时还留在根目录

- `todo.html`：页面入口暂时不动，避免破坏 GitHub Pages 地址和已有链接。
- `style.css`：目前和首页、报告页共用同一套设计系统。

## 以后独立时可以这样搬

1. 把 `todo.html` 迁到 `todo/index.html`，需要的话在根目录保留跳转。
2. 把 todo 专属样式拆成 `todo/todo.css`，公共部分继续留在 `style.css`。
3. 测试继续放在 `tests/todo/`，跟着 todo 一起走。
