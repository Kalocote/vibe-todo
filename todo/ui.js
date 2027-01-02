/* 弹窗与提示条：与 todo/app.js 共享顶层 undoState / toastTimer，
   并调用 app.js 提供的 isComposing / syncAddPanelHeight / clearUndoState。
   加载顺序：todo/ui.js 在 todo/app.js 之前。 */
const toast = document.querySelector("#toast");
const toastText = document.querySelector("#toastText");
const toastAction = document.querySelector("#toastAction");
const modal = document.querySelector("#modal");
const modalCard = modal.querySelector(".modal-card");
const modalTitle = document.querySelector("#modalTitle");
const modalMessage = document.querySelector("#modalMessage");
const modalChoices = document.querySelector("#modalChoices");
const modalInput = document.querySelector("#modalInput");
const modalSettings = document.querySelector("#modalSettings");
const settingDark = document.querySelector("#settingDark");
const settingDataDesc = document.querySelector("#settingDataDesc");
const modalError = document.querySelector("#modalError");
const modalCancel = document.querySelector("#modalCancel");
const modalOk = document.querySelector("#modalOk");

let undoState = null;
let toastTimer = null;

const TOAST_MS = 8000;

function scheduleToastHide(delay) {
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, typeof delay === "number" ? delay : TOAST_MS);
}

function pauseToast() {
    clearTimeout(toastTimer);
    toastTimer = null;
    if (undoState && undoState.timer) {
        clearTimeout(undoState.timer);
        undoState.timer = null;
        undoState.remaining = Math.max(0, undoState.deadline - Date.now());
    }
}

function resumeToast() {
    if (toast.hidden) return;
    if (undoState) {
        const delay = typeof undoState.remaining === "number" ? undoState.remaining : 3000;
        undoState.deadline = Date.now() + delay;
        undoState.timer = setTimeout(function () {
            undoState = null;
            hideToast();
        }, delay);
        return;
    }
    scheduleToastHide(3000);
}

toast.addEventListener("mouseenter", pauseToast);
toast.addEventListener("mouseleave", resumeToast);
toast.addEventListener("focusin", pauseToast);
toast.addEventListener("focusout", function (event) {
    if (!toast.contains(event.relatedTarget)) resumeToast();
});

function showToast(text, actionLabel, action) {
    // 新提示接管时先取消上一条普通提示的隐藏定时器
    // 否则它会在撤销提示刚出现后跑掉，把还能用的撤销按钮提前摘掉
    if (toastTimer !== null) {
        clearTimeout(toastTimer);
        toastTimer = null;
    }
    toastText.textContent = text;

    if (actionLabel) {
        toastAction.hidden = false;
        toastAction.textContent = actionLabel;
        toastAction.onclick = action;
    } else {
        // 普通提示不应继承上一次的撤销状态
        clearUndoState();
        toastAction.hidden = true;
        toastAction.onclick = null;
    }

    toast.hidden = false;
    // 提示出现前再量一次添加区，避免内容变长/变短后位置不准
    syncAddPanelHeight();
    if (!undoState) scheduleToastHide();
}

function hideToast() {
    // 提示条一旦隐藏就不能再保留不可见的撤销状态：否则残留 timer 会在后台跑，
    // 且 pumpDeferredToast 会一直因为 undoState 非空而卡住排队的提示
    clearUndoState();
    toast.hidden = true;
    toastAction.hidden = true;
    toastAction.onclick = null;
    clearTimeout(toastTimer);
    toastTimer = null;
    pumpDeferredToast();
}

// PWA 新版本提醒在撤销倒计时未结束时先排队，不清撤销也不抢「撤销」按钮；撤销结束后自动补上
const deferredToasts = [];
let pumpingDeferredToast = false;

function pumpDeferredToast() {
    if (pumpingDeferredToast || undoState || deferredToasts.length === 0) return;
    pumpingDeferredToast = true;
    try {
        const next = deferredToasts.shift();
        next.run();
    } finally {
        pumpingDeferredToast = false;
    }
}

function showToastWhenIdle(key, fn) {
    const index = deferredToasts.findIndex(item => item.key === key);
    if (index !== -1) deferredToasts.splice(index, 1);
    deferredToasts.push({ key: key, run: fn });
    pumpDeferredToast();
}

let modalResolve = null;
let modalFocusBack = null;
const modalStack = [];

function fillModalChoices(choices, selected) {
    modalChoices.replaceChildren();
    for (const item of choices || []) {
        const label = document.createElement("label");
        label.className = "setting-row choice-row";
        const copy = document.createElement("span");
        copy.className = "setting-copy";
        const name = document.createElement("span");
        name.className = "setting-name";
        name.textContent = item.name;
        const desc = document.createElement("span");
        desc.className = item.warning ? "setting-desc setting-desc-warning" : "setting-desc";
        desc.textContent = item.desc || "";
        copy.append(name, desc);

        const input = document.createElement("input");
        input.type = "radio";
        input.name = "modalChoice";
        input.value = item.value;
        input.checked = item.value === selected;
        label.append(copy, input);
        modalChoices.appendChild(label);
    }
    modalChoices.hidden = !(choices && choices.length > 0);
}

function selectedModalChoice() {
    const checked = modalChoices.querySelector('input[type="radio"]:checked');
    return checked ? checked.value : null;
}

function captureModalState() {
    return {
        resolve: modalResolve,
        focusBack: modalFocusBack,
        focusInside: document.activeElement,
        title: modalTitle.textContent,
        message: modalMessage.textContent,
        messageHidden: modalMessage.hidden,
        choicesHidden: modalChoices.hidden,
        // 直接保存真实 DOM 节点而不是 innerHTML 字符串：innerHTML 不会序列化 input.checked 属性，
        // 重新解析还会丢掉用户改选的值、焦点目标和事件状态，曾导致默认「合并」退回第一项「替换」
        choiceNodes: [...modalChoices.childNodes],
        choicesLabel: modalChoices.getAttribute("aria-label"),
        inputHidden: modalInput.hidden,
        inputValue: modalInput.value,
        inputSelectionStart: typeof modalInput.selectionStart === "number" ? modalInput.selectionStart : null,
        inputSelectionEnd: typeof modalInput.selectionEnd === "number" ? modalInput.selectionEnd : null,
        inputPlaceholder: modalInput.placeholder,
        inputMaxLength: modalInput.maxLength,
        settingsHidden: modalSettings.hidden,
        errorHidden: modalError.hidden,
        errorText: modalError.textContent,
        cancelHidden: modalCancel.hidden,
        okText: modalOk.textContent,
    };
}

function focusModalDefault() {
    if (!modalInput.hidden) {
        modalInput.focus();
    } else if (!modalSettings.hidden) {
        settingDark.focus();
    } else if (!modalChoices.hidden) {
        const radio = modalChoices.querySelector('input[type="radio"]:checked') ||
            modalChoices.querySelector('input[type="radio"]');
        if (radio) radio.focus(); else modalOk.focus();
    } else {
        modalOk.focus();
    }
}

function restoreModalState(state) {
    modalResolve = state.resolve;
    modalFocusBack = state.focusBack;

    modalTitle.textContent = state.title;
    modalMessage.textContent = state.message;
    modalMessage.hidden = state.messageHidden;
    modalChoices.replaceChildren(...(state.choiceNodes || []));
    modalChoices.hidden = state.choicesHidden;
    modalChoices.setAttribute("aria-label", state.choicesLabel || "选项");
    modalInput.hidden = state.inputHidden;
    modalInput.value = state.inputValue;
    modalInput.placeholder = state.inputPlaceholder;
    modalInput.maxLength = state.inputMaxLength;
    modalSettings.hidden = state.settingsHidden;
    modalError.hidden = state.errorHidden;
    modalError.textContent = state.errorText;
    modalCancel.hidden = state.cancelHidden;
    modalOk.textContent = state.okText;
    modal.hidden = false;
    syncModalDescribedBy();
    syncModalInputAria();

    const target = state.focusInside;
    if (target && target.isConnected && typeof target.focus === "function") {
        target.focus();
        if (document.activeElement === target) {
            if (target === modalInput && typeof state.inputSelectionStart === "number" &&
                typeof modalInput.setSelectionRange === "function") {
                const len = modalInput.value.length;
                const start = Math.min(state.inputSelectionStart, len);
                const end = Math.min(state.inputSelectionEnd == null ? start : state.inputSelectionEnd, len);
                try { modalInput.setSelectionRange(start, end); } catch (e) {}
            }
            return;
        }
    }
    focusModalDefault();
}

function closeModal(value) {
    if (modal.hidden) return;

    const resolve = modalResolve;
    const focusBack = modalFocusBack;
    modalResolve = null;
    modalFocusBack = null;
    modal.hidden = true;

    if (modalStack.length > 0) {
        // 先回到上一层的弹窗，例如"设置 → 导入确认 → 回到设置"
        restoreModalState(modalStack.pop());
    } else if (focusBack && typeof focusBack.focus === "function" && focusBack.isConnected) {
        focusBack.focus();
    }

    if (resolve) resolve(value);
}

function syncModalDescribedBy() {
    const ids = [];
    if (!modalMessage.hidden && modalMessage.textContent.trim()) ids.push("modalMessage");
    if (!modalError.hidden && modalError.textContent.trim()) ids.push("modalError");
    if (ids.length > 0) modalCard.setAttribute("aria-describedby", ids.join(" "));
    else modalCard.removeAttribute("aria-describedby");
}

function syncModalInputAria() {
    // 没有输入框时清掉状态，避免下次打开别的弹窗残留 aria-invalid / 错误关联
    if (modalInput.hidden) {
        modalInput.removeAttribute("aria-invalid");
        modalInput.removeAttribute("aria-describedby");
        return;
    }

    const hasError = !modalError.hidden && modalError.textContent.trim() !== "";
    modalInput.setAttribute("aria-invalid", hasError ? "true" : "false");
    if (hasError) modalInput.setAttribute("aria-describedby", "modalError");
    else modalInput.removeAttribute("aria-describedby");
}

function setModalError(text) {
    modalError.textContent = text || "";
    modalError.hidden = !text;
    syncModalDescribedBy();
    syncModalInputAria();
}

function openModal(options) {
    return new Promise(function (resolve) {
        // 打开新弹窗前把当前弹窗压栈，关掉新弹窗时会原样回来
        const opener = document.activeElement;
        if (!modal.hidden) {
            modalStack.push(captureModalState());
            modal.hidden = true;
        }

        modalResolve = resolve;
        modalFocusBack = opener;
        modalTitle.textContent = options.title || "";
        modalMessage.textContent = options.message || "";
        modalMessage.hidden = !options.message;
        modalError.textContent = "";
        modalError.hidden = true;

        const choices = options.choices || [];
        const selectedValue = choices.some(c => c.value === options.value)
            ? options.value
            : (choices[0] && choices[0].value);
        fillModalChoices(choices, selectedValue);
        // 单选组复用在导入与清除等不同场景，标签随场景更新，避免读屏误报成「导入方式」
        modalChoices.setAttribute("aria-label",
            options.choiceLabel || (options.title ? `${options.title}的选项` : "选项"));

        const hasInput = Boolean(options.input);
        const hasSettings = Boolean(options.settings);
        modalInput.hidden = !hasInput;
        modalInput.value = options.value || "";
        modalInput.placeholder = options.placeholder || "";
        modalInput.maxLength = options.maxLength || 24;

        modalSettings.hidden = !hasSettings;
        settingDark.checked = window.VibeTheme.isDark();

        modalCancel.hidden = Boolean(options.alert);
        modalOk.textContent = options.okText || "确定";

        modal.hidden = false;
        refreshSettingsSummary();
        syncModalDescribedBy();
        syncModalInputAria();
        if (hasInput) {
            modalInput.focus();
            modalInput.select();
        } else {
            focusModalDefault();
        }
    });
}

function submitModal() {
    if (!modalChoices.hidden) {
        const fallback = modalChoices.querySelector('input[type="radio"]');
        closeModal(selectedModalChoice() || (fallback && fallback.value) || true);
        return;
    }
    if (!modalInput.hidden && modalInput.value.trim() === "") {
        setModalError("请输入内容");
        modalInput.focus();
        return;
    }
    closeModal(modalInput.hidden ? true : modalInput.value);
}

modalInput.addEventListener("input", function () {
    // 用户已经开始改正，就别把旧错误继续读给读屏软件
    if (!modalError.hidden) setModalError("");
});

modalOk.addEventListener("click", submitModal);
modalCancel.addEventListener("click", function () {
    closeModal(modalInput.hidden ? false : null);
});
modal.addEventListener("click", function (event) {
    if (event.target === modal) {
        closeModal(modalInput.hidden ? false : null);
    }
});
modalInput.addEventListener("keydown", function (event) {
    if (isComposing(event)) return;
    if (event.key === "Enter") submitModal();
    if (event.key === "Escape") closeModal(null);
});
document.addEventListener("keydown", function (event) {
    if (modal.hidden) return;
    if (event.key === "Escape") {
        event.preventDefault();
        closeModal(modalInput.hidden ? false : null);
    }
});

// 弹窗打开时把 Tab 限制在弹窗里，焦点不要跑到背后的页面
document.addEventListener("keydown", function (event) {
    if (modal.hidden || event.key !== "Tab") return;

    const focusables = [...modal.querySelectorAll("button, input, select, textarea, a[href]")]
        .filter(el => !el.hidden && !el.disabled && el.tabIndex !== -1 && el.offsetParent !== null);
    if (focusables.length === 0) {
        event.preventDefault();
        return;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;

    if (!modal.contains(active)) {
        event.preventDefault();
        first.focus();
    } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
    } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
    }
});

function askText(title, value, placeholder) {
    return openModal({
        title: title,
        input: true,
        value: value || "",
        placeholder: placeholder || "",
    });
}

function askConfirm(title, message, okText) {
    return openModal({
        title: title,
        message: message,
        okText: okText || "确定",
    });
}

function askChoice(title, message, choices, okText, value, choiceLabel) {
    return openModal({
        title: title,
        message: message,
        choices: choices,
        okText: okText || "确定",
        value: value,
        choiceLabel: choiceLabel,
    });
}

function showAlert(title, message) {
    return openModal({
        title: title,
        message: message,
        alert: true,
    });
}

// 设置弹窗的数据说明由 app.js 提供实时摘要；同步或存储异常时也能就地刷新
function refreshSettingsSummary() {
    if (modal.hidden || modalSettings.hidden || typeof window.TodoDataSummary !== "function") return;
    const info = window.TodoDataSummary();
    settingDataDesc.textContent = info.text;
    settingDataDesc.classList.toggle("setting-desc-warning", Boolean(info.warning));
}

// 左栏底部：用户信息与设置入口
const profileBtn = document.querySelector("#profileBtn");
const settingsBtn = document.querySelector("#settingsBtn");

profileBtn.addEventListener("click", function () {
    showAlert(
        "本地用户",
        "这个待办清单不联网。任务和设置只保存在当前浏览器里，清理浏览器数据会一起删除。"
    );
});

settingsBtn.addEventListener("click", function () {
    openModal({
        title: "设置",
        settings: true,
        alert: true,
        okText: "完成",
    });
});

settingDark.addEventListener("change", function () {
    window.VibeTheme.set(settingDark.checked);
});

// 对外暴露入口：todo/app.js 与回归测试直接按页面全局调用这些函数
window.TodoUI = {
    showToast: showToast,
    showToastWhenIdle: showToastWhenIdle,
    hideToast: hideToast,
    pauseToast: pauseToast,
    resumeToast: resumeToast,
    openModal: openModal,
    closeModal: closeModal,
    askText: askText,
    askConfirm: askConfirm,
    askChoice: askChoice,
    showAlert: showAlert,
    refreshSettingsSummary: refreshSettingsSummary,
};

