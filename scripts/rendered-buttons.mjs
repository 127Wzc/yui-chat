// 按可见文字查找 Vue SSR 按钮，忽略插槽注释和图标标签。
export function buttonsWithText(html, label) {
  return (html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) || [])
    .filter(button => button.replace(/<[^>]*>/g, "").trim() === label)
}
