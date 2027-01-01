export function actionMenu(layer, id, items) {
  const label = {work: '作品', edition: '版本', volume: '冊', copy: '副本'}[layer];
  return `<details class="action-menu" data-action-menu data-menu-layer="${layer}">
    <summary aria-label="${label}操作" title="${label}操作">⋯</summary>
    <div class="action-menu-popover">
      ${items.map((item) => `<button type="button"
        class="${item.danger ? 'danger-item' : ''}"
        data-layer-action="${item.action}" data-layer="${item.layer ?? layer}" data-layer-id="${item.id ?? id}">${item.label}</button>`).join('')}
    </div>
  </details>`;
}

function hasValue(control) {
  if (control.closest('.relation-search-grid')) return false;
  if (control.disabled || control.type === 'hidden' || control.type === 'radio') return false;
  const relation = control.closest('.edition-work-link-row');
  if (relation) {
    if (!control.matches('[data-relation-type]')) return false;
    return relation.dataset.fixed !== 'true' || control.value === 'volume';
  }
  if (control.matches('[data-work-edition-volume]')) return false;
  if (control.type === 'checkbox') return control.checked;
  if (control.multiple) return Array.from(control.selectedOptions).some((option) => option.value);
  return String(control.value || '').trim() !== '';
}

export function updateDisclosureCounts(root = document) {
  root.querySelectorAll('[data-disclosure]').forEach((details) => {
    const label = details.querySelector('[data-disclosure-label]');
    if (!label) return;
    const count = Array.from(details.querySelectorAll('input, select, textarea'))
      .filter(hasValue).length;
    const base = label.dataset.label || label.textContent.split(' · ')[0];
    label.textContent = count ? `${base} · ${count} 項` : base;
    details.classList.toggle('has-values', count > 0);
  });
}


export function closeActionMenus(except = null) {
  document.querySelectorAll('[data-action-menu][open]').forEach((menu) => {
    if (menu !== except) menu.open = false;
  });
}
