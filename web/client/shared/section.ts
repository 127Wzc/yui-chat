import { ref, watch } from "vue"

// 只记住当前标签页的导航选项。菜单变更或浏览器禁用存储时回到首项。
export function useSection(name: string, options: readonly string[]) {
  const key = `yui-chat:${globalThis.location?.pathname || ""}:section:${name}`
  const selected = ref(options[0])
  try {
    const saved = globalThis.sessionStorage?.getItem(key)
    if (saved && options.includes(saved)) selected.value = saved
  } catch { /* 禁用存储时仍可在页面内切换 */ }
  watch(selected, value => {
    if (!options.includes(value)) return
    try { globalThis.sessionStorage?.setItem(key, value) } catch { /* 存储不可用 */ }
  }, { flush: "sync" })
  return selected
}
