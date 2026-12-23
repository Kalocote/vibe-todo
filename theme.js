/* 本文件与 vibe-todo / vibe-portfolio 同源部署、存储键互通，修改需考虑另一个站 */
/* 深浅色切换：选择记在本地，所有页面统一生效 */
(function () {
    const KEY = "vibe-theme";

    function apply(dark) {
        // 主题类同时挂到 <html> 和 <body>：<html> 负责首屏就正确，<body> 兼容现有样式和测试
        document.documentElement.classList.toggle("dark", dark);
        if (document.body) document.body.classList.toggle("dark", dark);

        const btn = document.querySelector("#themeBtn");
        if (btn) btn.textContent = dark ? "浅色" : "深色";
    }

    function readTheme() {
        if (window.VibeStore) return window.VibeStore.getState().theme || null;
        try {
            return window.localStorage.getItem(KEY);
        } catch (error) {
            return null;
        }
    }

    function writeTheme(value) {
        if (window.VibeStore) {
            window.VibeStore.setState({ theme: value });
            return;
        }
        try {
            window.localStorage.setItem(KEY, value);
        } catch (error) {
            // 存储不可用时只切换当前页面，不打断用户
        }
    }

    function isDark() {
        return document.documentElement.classList.contains("dark");
    }

    function setDark(dark) {
        writeTheme(dark ? "dark" : "light");
        apply(dark);
    }

    window.VibeTheme = {
        key: KEY,
        apply: apply,
        set: setDark,
        isDark: isDark,
    };

    // 先定主题再让样式生效，深色用户不会看到一闪而过的浅色
    apply(readTheme() === "dark");

    function bindControls() {
        // 页面结构就绪后，把首屏定好的主题同步到 <body> 和按钮文案
        apply(isDark());

        const btn = document.querySelector("#themeBtn");
        if (btn) {
            btn.addEventListener("click", function () {
                setDark(!isDark());
            });
        }

        // 其他标签页切换主题时跟着变
        window.addEventListener("storage", function (event) {
            if (event.key === KEY) {
                if (window.VibeStore) window.VibeStore.overrideFromLegacy(KEY, event.newValue);
                apply(event.newValue === "dark");
            } else if (window.VibeStore && event.key === window.VibeStore.stateKey) {
                window.VibeStore.reloadState();
                apply(window.VibeStore.getState().theme === "dark");
            } else if (event.key === null) {
                if (window.VibeStore) window.VibeStore.reloadState();
                apply(readTheme() === "dark");
            }
        });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", bindControls);
    } else {
        bindControls();
    }
})();
