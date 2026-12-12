// 这里只组合工具设置的布局。权限值、保存和回滚仍由各面板处理。
export const CapabilitySection = {
  name: "CapabilitySection",
  props: { icon: String, title: String, hint: String },
  template: `
    <div class="capability-settings-section">
      <div class="capability-settings-section-head"><Icon :name="icon" :size="15" /><strong>{{ title }}</strong><span>{{ hint }}</span></div>
      <slot />
    </div>
  `,
}

export const PermissionRow = {
  name: "PermissionRow",
  props: { title: String, subtitle: String },
  template: `
    <div class="permission-edit-item">
      <div><strong>{{ title }}</strong><small>{{ subtitle }}</small><slot name="details" /></div>
      <slot />
    </div>
  `,
}
