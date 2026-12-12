/* 深浅色切换：选择记在本地，所有页面统一生效 */
(function () {
    const KEY = "vibe-theme";
    const btn = document.querySelector("#themeBtn");

    function apply(dark) {
        document.body.classList.toggle("dark", dark);
        if (btn) btn.textContent = dark ? "浅色" : "深色";
    }

    function readTheme() {
        if (window.VibeStore) return window.VibeStore.get(KEY);
        try {
            return window.localStorage.getItem(KEY);
        } catch (error) {
            return null;
        }
    }

    function writeTheme(value) {
        if (window.VibeStore) {
            window.VibeStore.set(KEY, value);
            return;
        }
        try {
            window.localStorage.setItem(KEY, value);
        } catch (error) {
            // 存储不可用时只切换当前页面，不打断用户
        }
    }

    // 先读取上次保存的选择，没有就默认浅色
    apply(readTheme() === "dark");

    if (btn) {
        btn.addEventListener("click", function () {
            const dark = !document.body.classList.contains("dark");
            writeTheme(dark ? "dark" : "light");
            apply(dark);
        });
    }

    // 其他标签页切换主题时跟着变
    window.addEventListener("storage", function (event) {
        if (event.key === KEY) apply(event.newValue === "dark");
    });
})();
