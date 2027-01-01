import {batchVolumeData, entryError, generateVolumes, volumeItem} from "./volume-entry.js";
import {request, requestJson} from "./api.js";
import {getBooleanPreference, getPreference, setPreference} from "./state.js";
import {
  actionMenu, closeActionMenus, updateDisclosureCounts
} from "./components.js";
import {escapeHtml, splitTerms} from "./formatters.js";
import {editionRelations, groupCopies, groupedVolumes} from "./catalog-model.js";
import {
  initializeSpecialTextRenderer, renderText
} from "./special-text.js";
import {identifierWarnings, renderIdentifiers} from "./identifier-validation.js";

function interfaceText(value) {
  return renderText(value, {family: "sans"});
}

function bibliographicText(value, script = "") {
  return renderText(value, {family: "serif", script});
}

function bibliographicTitle(value, script = "") {
  return renderText(value, {family: "bold", script});
}

const list = document.querySelector('#book-list');
const count = document.querySelector('#book-count');
const notice = document.querySelector('#notice');
const searchForm = document.querySelector('#search-form');
const searchInput = document.querySelector('#search-input');
const bookDialog = document.querySelector('#book-dialog');
const detailDialog = document.querySelector('#detail-dialog');
const copyDialog = document.querySelector('#copy-dialog');
const tagsDialog = document.querySelector('#tags-dialog');
const publishersDialog = document.querySelector('#publishers-dialog');
const importDialog = document.querySelector('#import-dialog');
const csvFileInput = document.querySelector('#csv-file-input');
const viewSelect = document.querySelector('#view-select');
const topModeSelect = document.querySelector('#top-mode-select');
const groupIndex = document.querySelector('#group-index');
const collectionLayout = document.querySelector('.collection-layout');
const workEditDialog = document.querySelector('#work-edit-dialog');
const editionEditDialog = document.querySelector('#edition-edit-dialog');
const copyEditDialog = document.querySelector('#copy-edit-dialog');
const volumeEditDialog = document.querySelector('#volume-edit-dialog');
const form = document.querySelector('#book-form');
const saveButton = document.querySelector('#save-button');
let works = [];
let books = [];
let editionEntries = [];
let editionOptions = [];
let editingWorkId = null;
let smartWorkExclusions = new Map();
let workOptions = [];
let activeWork = null;
let activeCopy = null;
let activeVolume = null;
let editingCopyId = null;
let editingCopyVolumeId = null;
let activeEdition = null;
let activeTopEditionId = null;
let tags = [];
let tagViolations = [];
let publishers = [];
let publisherNames = [];
let selectedTagId = null;
let selectedBrowseTagId = null;
const browseTagExpandedIds = new Set();
let browseTagTreeInitialized = false;
let importRows = [];

const shown = (value) => value === null || value === undefined || value === '' ? '' : escapeHtml(value);

function shownLines(value) {
  const parts = splitTerms(value);
  return parts.length
    ? `<span class="multiline-value">${parts.map(escapeHtml).join('<br>')}</span>`
    : '';
}

function flash(message, type = 'success') {
  notice.textContent = message;
  notice.dataset.type = type;
  notice.hidden = false;
  setTimeout(() => { notice.hidden = true; }, 5000);
}

async function loadWorks(query = '') {
  list.innerHTML = '<div class="empty">正在整理書架……</div>';
  try {
    [works, books, editionOptions] = await Promise.all([
      request(`/api/works?q=${encodeURIComponent(query)}`),
      request(`/api/books?q=${encodeURIComponent(query)}`),
      request('/api/editions')
    ]);
    workOptions = query ? await request('/api/works') : works;
    editionEntries = buildEditionEntries(books);
    renderWorks(query);
  } catch (error) {
    list.innerHTML = `<div class="empty"><strong>暫時無法讀取藏書</strong>${escapeHtml(error.message)}</div>`;
  }
}

async function loadTags() {
  [tags, tagViolations] = await Promise.all([
    request('/api/tags'), request('/api/tags/violations')
  ]);
  renderTagControls();
}

async function loadPublishers() {
  [publishers, publisherNames] = await Promise.all([
    request('/api/publishers'), request('/api/publishers/names')
  ]);
  renderPublisherControls();
}

function tagAncestors(tag) {
  const parts = tag.path.split(' → ');
  return parts.slice(0, -1).join(' · ');
}

function tagOptionLabel(tag) {
  const ancestors = tagAncestors(tag);
  return tag.name + (ancestors ? ' — ' + ancestors : '');
}

function tagOptionMarkup(selectedIds = []) {
  const selected = new Set(selectedIds.map(Number));
  return tags.filter((tag) => !tag.has_children || selected.has(tag.id)).map((tag) =>
    '<option value="' + tag.id + '" ' + (selected.has(tag.id) ? 'selected' : '') + '>' + escapeHtml(tag.name) + '</option>'
  ).join('');
}

function tagPickerValues(picker) {
  return {
    ids: selectedValues(picker.querySelector('.tag-id-store')),
    names: splitTerms(picker.querySelector('.tag-name-store').value)
  };
}

function renderTagPicker(picker) {
  const stores = tagPickerValues(picker);
  const selectedTags = stores.ids.map((id) => tags.find((tag) => tag.id === id)).filter(Boolean);
  picker.querySelector('.tag-picker-chips').innerHTML = [
    ...selectedTags.map((tag) =>
      '<button class="tag-picker-chip" type="button" data-remove-tag-id="' + tag.id + '" title="' + escapeHtml(tag.path) + '">' + interfaceText(tag.name) + '<span>×</span></button>'
    ),
    ...stores.names.map((name, index) =>
      '<button class="tag-picker-chip pending" type="button" data-remove-tag-name="' + index + '">' + interfaceText(name) + '<span>×</span></button>'
    )
  ].join('');
}

function setTagPickerValues(picker, ids = [], names = []) {
  const select = picker.querySelector('.tag-id-store');
  const input = picker.querySelector('.tag-picker-input');
  select.innerHTML = tagOptionMarkup(ids);
  picker.querySelector('.tag-name-store').value = names.join('; ');
  input.value = '';
  picker.querySelector('.tag-picker-suggestions').hidden = true;
  input.setCustomValidity('');
  renderTagPicker(picker);
}

function renderTagSuggestions(picker) {
  const input = picker.querySelector('.tag-picker-input');
  const suggestions = picker.querySelector('.tag-picker-suggestions');
  const query = input.value.trim().toLocaleLowerCase();
  const selected = new Set(tagPickerValues(picker).ids);
  const candidates = tags.filter((tag) => !tag.has_children && !selected.has(tag.id))
    .filter((tag) => !query || tag.name.toLocaleLowerCase().includes(query) || tag.path.toLocaleLowerCase().includes(query))
    .slice(0, 12);
  suggestions.innerHTML = candidates.map((tag) => {
    const ancestors = tagAncestors(tag);
    return '<button class="tag-picker-suggestion" type="button" data-pick-tag-id="' + tag.id + '"><strong>' + interfaceText(tag.name) + '</strong>'
      + (ancestors ? '<small>' + interfaceText(ancestors) + '</small>' : '') + '</button>';
  }).join('') || '<span class="tag-picker-empty">按 Enter 建立新標籤</span>';
  suggestions.hidden = false;
}

function commitTagPickerInput(picker) {
  const input = picker.querySelector('.tag-picker-input');
  const values = splitTerms(input.value);
  if (!values.length) return true;
  const state = tagPickerValues(picker);
  for (const value of values) {
    const matches = tags.filter((tag) => !tag.has_children && tag.name.localeCompare(value, undefined, {sensitivity: 'accent'}) === 0);
    if (matches.length > 1) {
      input.setCustomValidity('存在多個同名標籤，請從候選中選擇。');
      input.reportValidity();
      return false;
    }
    if (matches.length === 1) {
      if (!state.ids.includes(matches[0].id)) state.ids.push(matches[0].id);
    } else if (!state.names.some((name) => name.toLocaleLowerCase() === value.toLocaleLowerCase())) {
      state.names.push(value);
    }
  }
  input.setCustomValidity('');
  setTagPickerValues(picker, state.ids, state.names);
  return true;
}

function renderTagTree(parentId = null) {
  const children = tags.filter((tag) => tag.parent_id === parentId);
  if (!children.length) return '';
  const collapsed = getBooleanPreference('tags-collapsed', false);
  return '<ul class="tag-tree-children">' + children.map((tag) => {
    const descendants = renderTagTree(tag.id);
    const toggle = descendants
      ? '<button class="tag-tree-toggle" type="button" data-tag-toggle aria-expanded="' + String(!collapsed) + '" aria-label="切換下級">▾</button>'
      : '<span class="tag-tree-leaf" aria-hidden="true"></span>';
    return '<li class="tag-tree-node' + (descendants && collapsed ? ' is-collapsed' : '') + '"><div class="tag-tree-row">' + toggle
      + '<span class="tag-tree-label"><strong>' + interfaceText(tag.name) + '</strong><small>'
      + (tag.has_children ? '分類' : tag.assigned_work_count + ' 部作品') + '</small></span>'
      + '<button class="quiet-button danger-item" type="button" data-delete-tag="' + tag.id + '">刪除</button></div>'
      + descendants + '</li>';
  }).join('') + '</ul>';
}

function renderTagControls() {
  document.querySelectorAll('[data-tag-picker]').forEach((picker) => {
    const state = tagPickerValues(picker);
    const input = picker.querySelector('.tag-picker-input');
    const pending = input.value;
    setTagPickerValues(picker, state.ids, state.names);
    input.value = pending;
  });
  document.querySelector('#tag-parent').innerHTML = tagParentOptions();
  document.querySelector('#tag-tree').innerHTML = tags.length
    ? renderTagTree()
    : '<div class="empty">尚未建立任何標籤。</div>';
  const violationBox = document.querySelector('#tag-violations');
  violationBox.hidden = tagViolations.length === 0;
  violationBox.innerHTML = tagViolations.length
    ? '<strong>需要人工重新分類</strong><p>以下作品仍直接掛在非葉節點；系統未自動搬移：</p><ul>' + tagViolations.map((item) =>
      '<li>' + escapeHtml(item.work_title) + ' → ' + escapeHtml(item.tag_path) + '</li>'
    ).join('') + '</ul>' : '';
  const editSelect = document.querySelector('#tag-edit-id');
  editSelect.innerHTML = tags.map((tag) => '<option value="' + tag.id + '">' + escapeHtml(tagOptionLabel(tag)) + '</option>').join('');
  if (selectedTagId && tags.some((tag) => tag.id === selectedTagId)) editSelect.value = String(selectedTagId);
  fillTagEditForm();
}

function formMessageRegion(formElement) {
  let region = formElement.querySelector(':scope > .form-message');
  if (region) return region;
  region = document.createElement('div');
  region.className = 'form-message';
  region.setAttribute('role', 'alert');
  region.hidden = true;
  const actions = formElement.querySelector(':scope > .dialog-actions');
  if (actions) formElement.insertBefore(region, actions);
  else formElement.append(region);
  return region;
}

function clearFormError(formElement) {
  const region = formElement.querySelector(':scope > .form-message');
  if (region) {
    region.hidden = true;
    region.textContent = '';
  }
  formElement.querySelectorAll('.field-error').forEach((item) => item.remove());
  formElement.querySelectorAll('[aria-invalid="true"]').forEach((item) => {
    item.removeAttribute('aria-invalid');
  });
}

function validationControl(formElement, location, index = 0) {
  const parts = (location || []).filter(part => part !== 'body').map(String);
  if (parts[0] === 'items') {
    index = Number(parts[1]);
    parts.splice(0, 2);
    if (!parts.length) parts.push('volume.volume_number');
  }
  if (formElement === form) {
    const row = volumeRows.children[index];
    const input = row?.querySelector('[data-row-field="' + CSS.escape(parts.join('.')) + '"]');
    if (input?.value.trim()) return input;
  }
  for (const name of [parts.join('.'), parts.at(-1)].filter(Boolean)) {
    const control = formElement.elements.namedItem(name);
    if (control instanceof RadioNodeList) return control[index];
    if (control instanceof HTMLElement) {
      if (control.hidden || control.type === 'hidden') return control.closest('[data-tag-picker]')?.querySelector('input');
      return control;
    }
  }
  return null;
}

function revealControl(control) {
  const extra = control.closest('[data-row-extra]');
  if (extra?.hidden) toggleRowExtra(extra.parentElement);
  for (let parent = control.parentElement; parent; parent = parent.parentElement) {
    if (parent.matches('details')) parent.open = true;
  }
  control.focus({preventScroll: true});
  control.scrollIntoView({block: 'center', behavior: 'instant'});
}

function showFormError(formElement, error) {
  clearFormError(formElement);
  const region = formMessageRegion(formElement);
  region.textContent = error.message || '保存失敗，請檢查表單內容。';
  region.hidden = false;
  const errors = error.validationErrors?.length ? error.validationErrors : [
    {loc: [error.field], msg: error.message, control: error.control}
  ];
  let first;
  for (const item of errors) {
    const control = item.control || validationControl(formElement, item.loc, error.index);
    if (!control) continue;
    if (control.closest('[data-translation-fields][hidden]')) {
      formElement.querySelector('[data-translation-toggle]').checked = true;
      updateTranslationFields(formElement);
    }
    first ||= control;
    control.setAttribute('aria-invalid', 'true');
    const host = control.closest('label, .repeatable-field') || control.parentElement;
    if (!host || host.querySelector(':scope > .field-error')) continue;
    const fieldError = document.createElement('small');
    fieldError.className = 'field-error';
    fieldError.textContent = item.msg;
    host.append(fieldError);
  }
  if (first) revealControl(first);
  else region.scrollIntoView({block: 'center'});
}

function installFormErrorHandling() {
  document.querySelectorAll('dialog form').forEach((formElement) => {
    formMessageRegion(formElement);
    formElement.addEventListener('invalid', event => revealControl(event.target), true);
    formElement.addEventListener('input', () => clearFormError(formElement));
    formElement.addEventListener('change', () => clearFormError(formElement), true);
  });
}

function identifierFieldValue(formElement, name) {
  return repeatableContainer(formElement, name)
    ? repeatableValue(formElement, name)
    : (formElement.elements.namedItem(name)?.value || '');
}

function updateIdentifierWarning(formElement, name) {
  const repeated = repeatableContainer(formElement, name);
  const control = repeated || formElement.elements.namedItem(name);
  if (!(control instanceof HTMLElement)) return;
  const host = control.closest('label, .repeatable-field') || control.parentElement;
  if (!host) return;
  renderIdentifierWarning(host, identifierFieldValue(formElement, name));
}

function renderIdentifierWarning(host, value) {
  let warning = host.querySelector(':scope > .identifier-form-warning');
  if (!warning) {
    warning = document.createElement('small');
    warning.className = 'identifier-form-warning';
    host.append(warning);
  }
  const messages = identifierWarnings(value);
  warning.textContent = messages.length ? '⚠ ' + messages.join(' ') : '';
  warning.hidden = messages.length === 0;
}

function installIdentifierWarnings() {
  const fields = [
    [form, 'edition.identifier'],
    [form, 'volume.identifier'],
    [document.querySelector('#edition-edit-form'), 'identifier'],
    [document.querySelector('#volume-edit-form'), 'identifier']
  ];
  for (const [formElement, name] of fields) {
    if (!formElement) continue;
    formElement.addEventListener('input', () => updateIdentifierWarning(formElement, name));
    formElement.addEventListener('change', () => updateIdentifierWarning(formElement, name));
    formElement.addEventListener('click', (event) => {
      if (!event.target.closest('.repeatable-add, .repeatable-remove')) return;
      clearFormError(formElement);
      queueMicrotask(() => updateIdentifierWarning(formElement, name));
    });
    updateIdentifierWarning(formElement, name);
  }
}

function setupTagPickers() {
  document.querySelectorAll('[data-tag-picker]').forEach((picker) => {
    const input = picker.querySelector('.tag-picker-input');
    input.addEventListener('focus', () => renderTagSuggestions(picker));
    input.addEventListener('input', () => {
      input.setCustomValidity('');
      renderTagSuggestions(picker);
    });
    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Tab') {
        picker.querySelector('.tag-picker-suggestions').hidden = true;
        return;
      }
      if (!['Enter', ';', '；'].includes(event.key)) return;
      event.preventDefault();
      if (commitTagPickerInput(picker)) picker.querySelector('.tag-picker-suggestions').hidden = true;
    });
    picker.addEventListener('click', (event) => {
      const suggestion = event.target.closest('[data-pick-tag-id]');
      if (suggestion) {
        const state = tagPickerValues(picker);
        const id = Number(suggestion.dataset.pickTagId);
        if (!state.ids.includes(id)) state.ids.push(id);
        input.setCustomValidity('');
        setTagPickerValues(picker, state.ids, state.names);
        input.focus();
        renderTagSuggestions(picker);
        return;
      }
      const removeId = event.target.closest('[data-remove-tag-id]');
      if (removeId) {
        const state = tagPickerValues(picker);
        setTagPickerValues(picker, state.ids.filter((id) => id !== Number(removeId.dataset.removeTagId)), state.names);
        return;
      }
      const removeName = event.target.closest('[data-remove-tag-name]');
      if (removeName) {
        const state = tagPickerValues(picker);
        state.names.splice(Number(removeName.dataset.removeTagName), 1);
        setTagPickerValues(picker, state.ids, state.names);
      }
    });
  });
  document.addEventListener('click', (event) => {
    document.querySelectorAll('[data-tag-picker]').forEach((picker) => {
      if (!picker.contains(event.target)) picker.querySelector('.tag-picker-suggestions').hidden = true;
    });
  });
}

function fillTagEditForm() {
  const id = Number(document.querySelector('#tag-edit-id').value);
  const tag = tags.find((item) => item.id === id);
  if (!tag) return;
  document.querySelector('#tag-edit-name').value = tag.name;
  const parentSelect = document.querySelector('#tag-edit-parent');
  parentSelect.innerHTML = tagParentOptions(tag.id);
  parentSelect.value = tag.parent_id ?? '';
}

function tagDescendantIds(tagId) {
  const descendants = new Set();
  const pending = [Number(tagId)];
  while (pending.length) {
    const parentId = pending.pop();
    for (const tag of tags.filter((item) => item.parent_id === parentId)) {
      if (descendants.has(tag.id)) continue;
      descendants.add(tag.id);
      pending.push(tag.id);
    }
  }
  return descendants;
}

function legalTagParents(editingId = null) {
  const excluded = editingId === null ? new Set() : tagDescendantIds(editingId);
  if (editingId !== null) excluded.add(Number(editingId));
  return tags.filter((tag) =>
    !excluded.has(tag.id) && Number(
      tag.direct_work_count ?? tag.assigned_work_count ?? 0
    ) === 0
  );
}

function tagParentOptions(editingId = null) {
  return '<option value="">無（頂級分類）</option>' + legalTagParents(editingId)
    .map((tag) => '<option value="' + tag.id + '">' + escapeHtml(tagOptionLabel(tag)) + '</option>')
    .join('');
}

function renderPublisherControls() {
  document.querySelector('#publisher-existing-names').innerHTML = publisherNames
    .map((name) => `<label class="publisher-name-option">
      <input type="checkbox" value="${escapeHtml(name)}">
      <span>${interfaceText(name)}</span>
    </label>`).join('') || '<span class="tag-empty">尚無可歸併的出版社名稱</span>';
  document.querySelector('#publisher-suggestions').innerHTML = publishers.flatMap((publisher) =>
    publisher.aliases.map((alias) => `<option value="${escapeHtml(alias)}">${escapeHtml(publisher.canonical_name)}</option>`)
  ).join('');
  const collapsed = getBooleanPreference('publishers-collapsed', true);
  document.querySelector('#publisher-list').innerHTML = publishers.length
    ? publishers.map((publisher) => `
      <div class="publisher-row${collapsed ? ' is-collapsed' : ''}" data-publisher-row>
        <button class="publisher-summary" type="button" data-publisher-toggle aria-expanded="${String(!collapsed)}">
          <strong>${interfaceText(publisher.canonical_name)}</strong>
          <span>${publisher.aliases.length} 個名稱</span><b aria-hidden="true">›</b>
        </button>
        <div class="publisher-aliases">${publisher.aliases.map((alias) =>
          `<span class="tag-chip">${interfaceText(alias)}</span>`).join('')}</div>
        <button class="quiet-button danger-item publisher-delete" type="button"
          data-delete-publisher="${publisher.id}">刪除正規型</button>
      </div>`).join('')
    : '<div class="empty">尚未建立出版社正規型。</div>';
}

function tagChips(items) {
  return items?.length ? '<span class="tag-chips">' + items.map((tag) => '<span class="tag-chip">' + interfaceText(tag.name) + '</span>').join('') + '</span>' : '';
}

function groupAnchor(index) {
  return 'collection-group-' + (index + 1);
}

function editionTopDisplay(entry) {
  const metadata = entry.effective_metadata || {};
  return {
    title: metadata.title?.value || '',
    subtitle: metadata.subtitle?.value || ''
  };
}

function buildEditionEntries(records) {
  const byId = new Map();
  for (const record of records) {
    const editionId = Number(record.edition_id || 0);
    if (!byId.has(editionId)) {
      byId.set(editionId, {
        kind: 'edition',
        id: editionId,
        edition: record.edition,
        effective_metadata: record.edition_effective_metadata || {},
        volumesById: new Map(),
        copies: [],
        copyIds: new Set()
      });
    }
    const entry = byId.get(editionId);
    const volumeId = Number(record.volume_id);
    if (!entry.volumesById.has(volumeId)) {
      entry.volumesById.set(volumeId, {...record.volume, copies: []});
    }
    if (!entry.copyIds.has(record.id)) {
      entry.copyIds.add(record.id);
      const copy = {id: record.id, volume_id: volumeId, ...record.copy};
      entry.copies.push(copy);
      entry.volumesById.get(volumeId).copies.push(copy);
    }
  }
  return [...byId.values()].map((entry) => {
    const relations = editionRelations(entry.edition);
    const relatedWorks = relations.map((relation) =>
      workOptions.find((work) => work.id === relation.work_id)
    ).filter(Boolean);
    const tagsById = new Map();
    for (const work of relatedWorks) {
      for (const tag of work.tags || []) tagsById.set(tag.id, tag);
    }
    const display = editionTopDisplay(entry);
    const scripts = splitTerms(entry.effective_metadata.scripts?.value);
    const volumes = [...entry.volumesById.values()];
    delete entry.volumesById;
    return {
      ...entry,
      volumes,
      relations,
      related_works: relatedWorks,
      title: display.title,
      subtitle: display.subtitle,
      authors: [...new Set(relatedWorks.map((work) => work.authors).filter(Boolean))].join('; '),
      tags: [...tagsById.values()],
      effective_scripts: scripts,
      publishers: [entry.edition.publisher_canonical || entry.edition.publisher].filter(Boolean),
      locations: [...new Set(entry.copies.map((copy) => copy.location).filter(Boolean))],
      years: entry.edition.publication_year ? [entry.edition.publication_year] : [],
      copy_count: entry.copies.length
    };
  }).sort((left, right) => left.title.localeCompare(right.title, 'zh-Hant', {numeric: true}));
}


function smartTopEntries() {
  const collapsedEditions = editionEntries.filter((entry) =>
    entry.relations.length > 1
      && entry.relations.every((relation) => relation.relation_type === 'contained')
  );
  const collapsedIds = new Set(collapsedEditions.map((entry) => entry.id));
  smartWorkExclusions = new Map();
  const workEntries = [];
  for (const work of works) {
    const linked = editionEntries.filter((entry) =>
      entry.relations.some((relation) => relation.work_id === work.id)
    );
    const excluded = linked.filter((entry) => collapsedIds.has(entry.id));
    const remaining = linked.filter((entry) => !collapsedIds.has(entry.id));
    if (excluded.length) {
      smartWorkExclusions.set(work.id, new Set(excluded.map((entry) => entry.id)));
    }
    if (!remaining.length && linked.length) continue;
    const copyIds = new Set(remaining.flatMap((entry) => entry.copies.map((copy) => copy.id)));
    workEntries.push({
      ...work,
      kind: 'work',
      edition_count: remaining.length || work.edition_count,
      copy_count: remaining.length ? copyIds.size : work.copy_count
    });
  }
  return [...workEntries, ...collapsedEditions]
    .sort((left, right) => left.title.localeCompare(right.title, 'zh-Hant', {numeric: true}));
}

function topEntries() {
  if (topModeSelect.value === 'edition') {
    smartWorkExclusions = new Map();
    return editionEntries;
  }
  if (topModeSelect.value === 'work') {
    smartWorkExclusions = new Map();
    return works.map((work) => ({...work, kind: 'work'}));
  }
  return smartTopEntries();
}

function entryGroupingValues(entry, dimension) {
  if (dimension === 'scripts') {
    if (topModeSelect.value === 'work' && entry.kind === 'work') {
      return splitTerms(entry.scripts);
    }
    return entry.effective_scripts ?? [];
  }
  if (dimension === 'tags') return (entry.tags || []).map((tag) => tag.name);
  if (dimension === 'publishers') return entry.publishers || [];
  if (dimension === 'locations') return entry.locations || [];
  if (dimension === 'years') return (entry.years || []).map(String);
  return [];
}

function subtreeWorkIds(tagId, directWorkIds, memo) {
  if (memo.has(tagId)) return memo.get(tagId);
  const result = new Set(directWorkIds.get(tagId) || []);
  for (const child of tags.filter((tag) => tag.parent_id === tagId)) {
    for (const workId of subtreeWorkIds(child.id, directWorkIds, memo)) {
      result.add(workId);
    }
  }
  memo.set(tagId, result);
  return result;
}

function browseTagTree(parentId, counts) {
  const children = tags.filter((tag) =>
    tag.parent_id === parentId && (counts.get(tag.id)?.size || 0) > 0
  );
  if (!children.length) return '';
  return '<ul class="browse-tag-children">' + children.map((tag) => {
    const descendants = browseTagTree(tag.id, counts);
    const expanded = browseTagExpandedIds.has(tag.id);
    const toggle = descendants
      ? '<button type="button" class="browse-tag-toggle" data-browse-tag-toggle="' + tag.id
        + '" aria-expanded="' + String(expanded) + '" aria-label="展開或收起下級">›</button>'
      : '<span class="browse-tag-leaf" aria-hidden="true"></span>';
    return '<li class="browse-tag-node' + (expanded ? ' is-expanded' : '') + '">'
      + '<div class="browse-tag-row">' + toggle
      + '<button type="button" class="browse-tag-select'
      + (selectedBrowseTagId === tag.id ? ' is-selected' : '')
      + '" data-browse-tag-select="' + tag.id + '"><span>' + interfaceText(tag.name)
      + '</span><small>' + counts.get(tag.id).size + '</small></button></div>'
      + (descendants ? '<div class="browse-tag-branch">' + descendants + '</div>' : '')
      + '</li>';
  }).join('') + '</ul>';
}

function renderTagBrowse(items) {
  const directWorkIds = new Map(tags.map((tag) => [tag.id, new Set()]));
  for (const work of works) {
    for (const tag of work.tags || []) directWorkIds.get(tag.id)?.add(work.id);
  }
  const counts = new Map();
  for (const tag of tags) subtreeWorkIds(tag.id, directWorkIds, counts);
  const visibleIds = new Set(
    tags.filter((tag) => (counts.get(tag.id)?.size || 0) > 0).map((tag) => tag.id)
  );
  if (selectedBrowseTagId !== null && !visibleIds.has(selectedBrowseTagId)) {
    selectedBrowseTagId = null;
  }
  if (!browseTagTreeInitialized) {
    tags.filter((tag) => tag.parent_id === null && visibleIds.has(tag.id))
      .forEach((tag) => browseTagExpandedIds.add(tag.id));
    browseTagTreeInitialized = true;
  }
  const selectedTag = tags.find((tag) => tag.id === selectedBrowseTagId);
  const selectedIds = selectedTag
    ? new Set([selectedTag.id, ...tagDescendantIds(selectedTag.id)]) : visibleIds;
  const filtered = items.filter((entry) =>
    (entry.tags || []).some((tag) => selectedIds.has(tag.id))
  );
  groupIndex.hidden = false;
  groupIndex.classList.add('tag-browse-index');
  groupIndex.innerHTML = '<button type="button" class="browse-tag-all'
    + (selectedBrowseTagId === null ? ' is-selected' : '')
    + '" data-browse-tag-all>全部標籤</button>'
    + browseTagTree(null, counts);
  const heading = selectedTag ? selectedTag.name : '全部標籤';
  const workCount = selectedTag
    ? counts.get(selectedTag.id).size
    : new Set([...visibleIds].flatMap((id) => [...(directWorkIds.get(id) || [])])).size;
  list.innerHTML = '<section class="tag-browse-results"><header><strong>'
    + escapeHtml(heading) + '</strong><span>' + workCount + ' 部作品</span></header>'
    + (filtered.length ? renderTopRows(filtered)
      : '<div class="empty">此分類目前沒有符合條件的藏書。</div>')
    + '</section>';
}

function renderWorks(query) {
  const dimension = viewSelect.value;
  const items = topEntries();
  const collapseControls = document.querySelector('#group-collapse-controls');
  collectionLayout.classList.toggle('has-index', dimension !== 'all' && items.length > 0);
  const modeName = topModeSelect.value === 'smart'
    ? '智能條目' : (topModeSelect.value === 'edition' ? '版本' : '作品');
  count.textContent = query
    ? items.length + ' 個' + modeName + '符合搜尋'
    : '共 ' + items.length + ' 個' + modeName + ' · ' + books.length + '  份實物副本';
  if (!items.length) {
    groupIndex.hidden = true;
    collapseControls.hidden = true;
    list.innerHTML = query
      ? '<div class="empty"><strong>沒有找到相符藏書</strong><span>可以改用題名、責任人、識別號或位置搜尋。</span></div>'
      : '<div class="empty"><strong>書架目前是空的</strong><span>從右上角「新增藏書」建立第一筆館藏。</span></div>';
    return;
  }
  if (dimension === 'all') {
    groupIndex.hidden = true;
    groupIndex.classList.remove('tag-browse-index');
    collapseControls.hidden = true;
    list.innerHTML = renderTopRows(items);
    return;
  }
  if (dimension === 'tags') {
    collapseControls.hidden = true;
    renderTagBrowse(items);
    return;
  }
  groupIndex.classList.remove('tag-browse-index');
  const groups = new Map();
  for (const entry of items) {
    let values = entryGroupingValues(entry, dimension);
    if (!values.length) values = ['未標'];
    for (const value of new Set(values)) {
      if (!groups.has(value)) groups.set(value, []);
      groups.get(value).push(entry);
    }
  }
  const entries = [...groups.entries()].sort(([a], [b]) =>
    a.localeCompare(b, 'zh-Hant', {numeric: true})
  );
  const collapsed = getBooleanPreference('groups-collapsed', false);
  groupIndex.hidden = false;
  collapseControls.hidden = false;
  groupIndex.innerHTML = entries.map(([label], index) =>
    '<a href="#' + groupAnchor(index) + '">' + escapeHtml(label) + '</a>'
  ).join('');
  list.innerHTML = entries.map(([label, groupedItems], index) =>
    '<section class="view-group' + (collapsed ? ' is-collapsed' : '') + '" id="' + groupAnchor(index) + '">'
      + '<button class="group-heading" type="button" data-group-toggle aria-expanded="' + String(!collapsed) + '">'
      + '<strong>' + escapeHtml(label) + '</strong><span>' + groupedItems.length + ' 項</span></button>'
      + '<div class="group-contents">' + renderTopRows(groupedItems) + '</div></section>'
  ).join('');
}

function renderTopRows(items) {
  return items.map((entry) =>
    entry.kind === 'edition' ? renderEditionTopRow(entry) : renderWorkRow(entry)
  ).join('');
}

function renderWorkRow(work) {
  return `
    <button class="work-row" type="button" data-work-id="${work.id}">
      <span class="work-title"><strong>${bibliographicTitle(work.title, work.scripts)}</strong>${work.subtitle ? `<small>${bibliographicText(work.subtitle, work.scripts)}</small>` : ''}${tagChips(work.tags)}</span>
      <span class="cell"><span class="cell-label">作者或相關責任人</span>${work.authors ? bibliographicText(work.authors, work.scripts) : '—'}</span>
      <span class="cell stat"><b>${work.edition_count}</b><small>版本</small></span>
      <span class="cell stat"><b>${work.copy_count}</b><small>實物副本</small></span>
      <span class="arrow">›</span>
    </button>`;
}

function editionStructureLabel(entry) {
  const volumes = entry.volumes.length;
  const contained = entry.relations.filter((relation) => relation.relation_type === 'contained').length;
  if (contained > 1 && volumes === 1) return '內含 ' + contained + ' 部';
  if (volumes > 1) return volumes + ' 冊' + (contained > 1 ? ' · 內含 ' + contained + ' 部' : '');
  if (entry.relations.some(relation => relation.relation_type === 'volume')) return '分冊關聯';
  return '單一作品';
}

function renderEditionTopRow(entry) {
  const scripts = entry.effective_scripts.join('; ');
  const relatedTitles = entry.related_works
    .map((work) => bibliographicText(work.title, work.scripts))
    .join(' · ');
  return `
    <button class="work-row edition-top-row" type="button" data-edition-top-id="${entry.id}">
      <span class="work-title"><small class="top-kind">版本</small><strong>${bibliographicTitle(entry.title, scripts)}</strong>${entry.subtitle ? `<small>${bibliographicText(entry.subtitle, scripts)}</small>` : ''}${tagChips(entry.tags)}</span>
      <span class="cell"><span class="cell-label">關聯作品</span>${relatedTitles || '—'}</span>
      <span class="cell stat structure-stat"><b>${escapeHtml(editionStructureLabel(entry))}</b><small>結構</small></span>
      <span class="cell stat"><b>${entry.copy_count}</b><small>實物副本</small></span>
      <span class="arrow">›</span>
    </button>`;
}

function rowButton(label, add, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = add ? 'repeatable-remove inline-add' : 'repeatable-remove';
  button.textContent = add ? '＋' : '−';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', onClick);
  return button;
}

function appendRowActions(row, container, label, create) {
  const remove = rowButton('移除' + label, false, () => {
    const neighbor = row.previousElementSibling || row.nextElementSibling;
    row.remove();
    container.dispatchEvent(new Event('input', {bubbles: true}));
    neighbor?.querySelector('input').focus();
  });
  const add = rowButton('新增' + label, true, () => {
    const input = create();
    row.after(container.lastElementChild);
    input.focus();
  });
  row.append(remove, add);
}

function createRepeatableRow(container, value = '') {
  const row = document.createElement('span');
  row.className = 'repeatable-row';
  const input = document.createElement('input');
  input.name = container.dataset.repeatableName;
  input.maxLength = Number(container.dataset.maxLength);
  input.placeholder = container.dataset.placeholder;
  input.setAttribute('aria-label', container.dataset.label);
  input.value = value;
  appendRowActions(row, container, container.dataset.label, () => createRepeatableRow(container));
  row.prepend(input);
  container.append(row);
  return input;
}

function enhanceRepeatable(root, name) {
  const original = root.elements.namedItem(name);
  const field = document.createElement('div');
  field.className = original.parentElement.className + ' repeatable-field';
  const label = document.createElement('span');
  label.className = 'field-label';
  label.textContent = original.parentElement.textContent;
  const container = document.createElement('span');
  container.className = 'repeatable-inputs';
  container.dataset.repeatableName = name;
  container.dataset.maxLength = original.maxLength;
  container.dataset.placeholder = original.placeholder;
  container.dataset.label = label.textContent;
  field.append(label, container);
  original.parentElement.replaceWith(field);
  createRepeatableRow(container);
}

function repeatableContainer(root, name) {
  return Array.from(root.querySelectorAll('[data-repeatable-name]'))
    .find((item) => item.dataset.repeatableName === name);
}

function setRepeatable(root, name, value) {
  const container = repeatableContainer(root, name);
  if (!container) return;
  container.replaceChildren();
  const parts = splitTerms(value);
  for (const part of parts.length ? parts : ['']) createRepeatableRow(container, part);
}

function repeatableValue(root, name, normalizeVersion = false) {
  const container = repeatableContainer(root, name);
  const parts = Array.from(container?.querySelectorAll('input') ?? [])
    .map((input) => input.value.trim()).filter(Boolean)
    .map((value) => normalizeVersion && /^\d+$/.test(value) ? `第${value}版` : value);
  return parts.join('; ');
}

function splitPairedTerms(value) {
  return String(value ?? '').split(';').map((item) => item.trim());
}

function createTitlePair(editor, title = '', subtitle = '') {
  const row = document.createElement('div');
  row.className = 'paired-title-row';
  const titleLabel = document.createElement('label');
  titleLabel.textContent = '其他題名';
  const titleInput = document.createElement('input');
  titleInput.name = editor.dataset.titleName;
  titleInput.maxLength = 500;
  titleInput.value = title;
  titleLabel.appendChild(titleInput);
  const subtitleLabel = document.createElement('label');
  subtitleLabel.textContent = '其他副題名';
  const subtitleInput = document.createElement('input');
  subtitleInput.name = editor.dataset.subtitleName;
  subtitleInput.maxLength = 500;
  subtitleInput.value = subtitle;
  subtitleLabel.appendChild(subtitleInput);
  const rows = editor.querySelector('.paired-title-rows');
  row.append(titleLabel, subtitleLabel);
  appendRowActions(row, rows, '其他題名', () => createTitlePair(editor));
  rows.append(row);
  return titleInput;
}

function setTitlePairs(editor, titles = '', subtitles = '') {
  const titleParts = splitPairedTerms(titles);
  const subtitleParts = splitPairedTerms(subtitles);
  const size = Math.max(titleParts.length, subtitleParts.length, 1);
  const rows = editor.querySelector('.paired-title-rows');
  rows.replaceChildren();
  for (let index = 0; index < size; index += 1) {
    createTitlePair(editor, titleParts[index] ?? '', subtitleParts[index] ?? '');
  }
}

function titlePairValues(editor) {
  const pairs = Array.from(editor.querySelectorAll('.paired-title-row')).map((row) => ({
    title: row.querySelector(`[name="${editor.dataset.titleName}"]`).value.trim(),
    subtitle: row.querySelector(`[name="${editor.dataset.subtitleName}"]`).value.trim()
  }));
  while (pairs.length > 1 && !pairs.at(-1).title && !pairs.at(-1).subtitle) pairs.pop();
  return {
    other_title: pairs.map((pair) => pair.title).join('; '),
    other_subtitle: pairs.map((pair) => pair.subtitle).join('; ')
  };
}

function titlePairsText(titles, subtitles) {
  const titleParts = splitPairedTerms(titles);
  const subtitleParts = splitPairedTerms(subtitles);
  const size = Math.max(titleParts.length, subtitleParts.length);
  return Array.from({length: size}, (_, index) => {
    const title = titleParts[index] || '';
    const subtitle = subtitleParts[index] || '';
    return [title, subtitle].filter(Boolean).join('：');
  }).filter(Boolean).join('\n');
}

function pairedTitleItems(titles, subtitles) {
  const titleParts = splitPairedTerms(titles);
  const subtitleParts = splitPairedTerms(subtitles);
  const size = Math.max(titleParts.length, subtitleParts.length);
  return Array.from({length: size}, (_, index) => ({
    title: titleParts[index] || '',
    subtitle: subtitleParts[index] || ''
  })).filter((pair) => pair.title || pair.subtitle);
}

function editionDisplayData(effectiveMetadata = {}) {
  return {
    title: effectiveMetadata.title?.value || '',
    subtitle: effectiveMetadata.subtitle?.value || ''
  };
}

function effectiveEditionScripts(effectiveMetadata = {}) {
  return effectiveMetadata.scripts?.value || '';
}



function editionHoldingLabel(group) {
  return groupedVolumes(group).length + ' 冊 · ' + groupCopies(group).length + ' 份副本';
}

function editionSummaryData(group, options = {}) {
  const edition = group.edition;
  const display = options.display || editionDisplayData(group.effective_metadata);
  const scripts = effectiveEditionScripts(group.effective_metadata);
  const usedFields = new Set();
  for (const field of ['title', 'subtitle']) {
    for (const key of [field, 'translated_' + field]) {
      if (edition[key] === display[field] || edition[key] === activeWork.work[field]) usedFields.add(key);
    }
  }
  const parent = options.display || activeWork.work;
  return {
    title: display.title !== parent.title ? display.title : '',
    subtitle: display.subtitle !== parent.subtitle ? display.subtitle : '',
    language: !options.display && scripts !== parent.scripts ? splitTerms(scripts).join(' · ') : '',
    scripts, usedFields
  };
}

function editionHeader(group, options = {}) {
  const edition = group.edition;
  const {title, subtitle, language, scripts} = editionSummaryData(group, options);
  const publication = [publisherDisplay(edition), edition.publication_year ?? '']
    .filter(value => value !== '').join(' · ');
  const credits = [
    edition.translator ? '譯者 ' + bibliographicText(edition.translator, scripts) : '',
    edition.responsibility ? bibliographicText(edition.responsibility, edition.edition_scripts || activeWork.work.scripts) : ''
  ].filter(Boolean).join(' · ');
  const identity = [
    title ? '<strong>' + bibliographicTitle(title, scripts) + '</strong>' : '',
    language ? '<span class="edition-script">[' + escapeHtml(language) + ']</span>' : '',
    edition.version ? '<b>' + escapeHtml(edition.version) + '</b>' : ''
  ].filter(Boolean).join(' ');
  const main = (identity ? '<span class="edition-title-line">' + identity + '</span>' : '')
    + (subtitle ? '<span class="edition-subtitle">' + bibliographicText(subtitle, scripts) + '</span>' : '')
    + (publication ? '<span class="edition-bibliography">' + publication + '</span>' : '')
    + (credits ? '<span class="edition-responsibility">' + credits + '</span>' : '');
  return `<span class="edition-summary">
    <span class="edition-summary-main">${main || (edition.identifier ? '' : '版本 ' + (options.index + 1))}</span>
    <span class="edition-identifiers">${renderIdentifiers(edition.identifier)}</span>
    <span class="edition-count">${editionHoldingLabel(group)}</span>
    ${options.disclosure ? '<span class="disclosure">⌄</span>' : ''}
  </span>`;
}

function publisherDisplay(edition) {
  if (edition.publisher && edition.publisher_canonical && edition.publisher !== edition.publisher_canonical) {
    return interfaceText(edition.publisher)
      + '（' + interfaceText(edition.publisher_canonical) + '）';
  }
  const value = edition.publisher_canonical || edition.publisher;
  return value ? interfaceText(value) : '';
}



function volumePlainName(volume, fallback = '單冊') {
  return [volume.volume_number, volume.volume_title].filter(Boolean).join(' · ') || fallback;
}

function volumeName(volume, fallback = '單冊', script = '') {
  const parts = [];
  if (volume.volume_number) parts.push(escapeHtml(volume.volume_number));
  if (volume.volume_title) parts.push(bibliographicTitle(volume.volume_title, script));
  return parts.length ? parts.join(' · ') : fallback;
}

function workMenu(workId) {
  return actionMenu('work', workId, [
    {action: 'edit-work', label: '修改作品'},
    {action: 'delete-work', label: '刪除作品', danger: true}
  ]);
}

function editionMenu(group) {
  return actionMenu('edition', group.id, [
    {action: 'edit-edition', label: '修改版本'},
    {action: 'delete-edition', label: '刪除版本', danger: true}
  ]);
}

function copyActions(copy) {
  return [
    {action: 'edit-copy', label: '修改館藏資料'},
    {action: 'delete-copy', label: '刪除副本', danger: true}
  ].map(item => ({...item, layer: 'copy', id: copy.id}));
}

function volumeMenu(volume, singleCopy) {
  return actionMenu('volume', volume.id, [
    {action: 'edit-volume', label: '修改冊資料'},
    ...(singleCopy ? copyActions(singleCopy) : []),
    {action: 'delete-volume', label: '刪除冊', danger: true}
  ]);
}

function copyMenu(copy) {
  return actionMenu('copy', copy.id, copyActions(copy));
}

function copyRows(copies) {
  return copies.map((copy) => {
    const values = [
      copy.location
        ? '<span><small>藏書位置</small>' + interfaceText(copy.location) + '</span>' : '',
      copy.acquisition_date
        ? '<span><small>取得日期</small>' + escapeHtml(copy.acquisition_date) + '</span>' : '',
      copy.reading_record
        ? '<span class="copy-reading"><small>閱讀記錄</small>' + escapeHtml(copy.reading_record) + '</span>' : ''
    ].filter(Boolean).join('');
    return `
    <div class="copy-item">
      <button class="copy-open" type="button" data-copy-id="${copy.id}">
        ${values || '<span class="copy-empty-label">實物副本</span>'}
      </button>
      ${copyMenu(copy)}
    </div>`;
  }).join('');
}

function layerAddButton(layer, id, action, label) {
  return '<button class="layer-add-button" type="button" data-layer="' + layer
    + '" data-layer-id="' + id + '" data-layer-action="' + action + '">＋ '
    + label + '</button>';
}

function isImplicitVolume(volume, volumeCount) {
  return volumeCount === 1
    && !volume.volume_number && !volume.volume_title
    && !volume.identifier && !volume.version
    && volume.publication_year == null && !volume.responsibility;
}

function volumeOverrideSummary(volume) {
  const script = volume.effective_metadata?.scripts?.value || '';
  const metadata = [
    escapeHtml(volume.version), escapeHtml(volume.publication_year),
    volume.responsibility ? bibliographicText(volume.responsibility, script) : ''
  ].filter(Boolean);
  return metadata.join(' · ');
}

function renderVolumeContent(group, volumes) {
  if (!volumes.length) return '<div class="empty compact-empty">此版本尚未建立冊。</div>';
  return volumes.map(volume => {
    const copies = volume.copies || [];
    if (isImplicitVolume(volume, volumes.length)) {
      return `<div class="implicit-volume" data-volume-id="${volume.id}">${copyRows(copies)}</div>`;
    }
    const addCopy = layerAddButton('volume', volume.id, 'add-copy', '新增副本');
    const name = volumeName(volume, volumes.length === 1 ? '單冊' : '未標冊號',
      volume.effective_metadata?.scripts?.value || effectiveEditionScripts(group.effective_metadata));
    const details = volumeOverrideSummary(volume);
    const expandable = copies.length > 1 || copies[0]?.reading_record || copies[0]?.acquisition_date;
    const location = copies[0]?.location;
    const summary = `<span class="volume-summary">
      <span><strong>${name}</strong>${details ? '<span class="volume-meta">' + details + '</span>' : ''}</span>
      <span class="volume-identifiers">${renderIdentifiers(volume.identifier)}</span>
      <span class="volume-location">${copies.length === 1 && location ? interfaceText(location) : copies.length + ' 份副本'}</span>
      ${expandable ? '<span class="disclosure">⌄</span>' : ''}
    </span>`;
    const content = expandable
      ? `<button class="layer-summary-toggle" type="button" data-layer-toggle="volume" aria-expanded="false">${summary}</button>`
      : copies.length
        ? `<button class="layer-summary-toggle" type="button" data-copy-id="${copies[0].id}">${summary}</button>`
        : summary;
    return `<section class="volume-card layer-disclosure" data-volume-id="${volume.id}" data-layer-disclosure>
      <div class="layer-summary-row">
        ${content}
        <div class="volume-actions">${addCopy}${volumeMenu(volume, expandable ? null : copies[0])}</div>
      </div>
      ${expandable ? '<div class="volume-content" data-layer-content hidden>' + copyRows(copies) + '</div>' : ''}
    </section>`;
  }).join('');
}

function renderPairedTitleDetail(label, pairs, script = '') {
  if (!pairs.length) return '';
  return '<div class="edition-detail-item title-pair-detail"><small>' + label + '</small>'
    + '<div class="edition-title-pairs">' + pairs.map((pair) =>
      '<div class="edition-title-pair">' + (pair.title ? '<strong>' + bibliographicTitle(pair.title, script) + '</strong>' : '')
      + (pair.subtitle ? '<span>' + bibliographicText(pair.subtitle, script) + '</span>' : '') + '</div>'
    ).join('') + '</div></div>';
}

function renderEditionBody(group, options = {}) {
  const edition = group.edition;
  const scripts = effectiveEditionScripts(group.effective_metadata);
  const usedFields = editionSummaryData(group, options).usedFields;
  const details = [];
  const relations = editionRelations(edition).map((relation) => ({
    ...relation,
    work: workOptions.find((work) => work.id === relation.work_id)
  }));
  for (const [type, label] of [['volume', '分冊作品'], ['contained', '本冊收錄']]) {
    const members = relations.filter((relation) => relation.relation_type === type);
    if (!members.length || (relations.length === 1 && type === 'contained')) continue;
    details.push('<div class="edition-detail-item title-pair-detail"><small>' + label + '</small>'
      + '<ol class="edition-related-works relation-' + type + '">' + members.map((relation) => {
        const work = relation.work;
        return '<li><strong>' + bibliographicTitle(work?.title || '未命名作品', work?.scripts || '') + '</strong>'
          + (work?.authors ? '<span>' + bibliographicText(work.authors, work?.scripts || '') + '</span>' : '') + '</li>';
      }).join('') + '</ol></div>');
  }
  if (edition.series) details.push('<div class="edition-detail-item"><small>系列</small><span>' + bibliographicText(edition.series, scripts) + '</span></div>');
  const originalScripts = edition.edition_scripts || activeWork.work.scripts;
  if (edition.edition_scripts && edition.edition_scripts !== scripts && edition.edition_scripts !== activeWork.work.scripts) {
    details.push('<div class="edition-detail-item"><small>版本文種</small><span>'
      + escapeHtml(splitTerms(edition.edition_scripts).join(' · ')) + '</span></div>');
  }
  const original = renderPairedTitleDetail('版本題名', pairedTitleItems(
    usedFields.has('title') ? '' : edition.title,
    usedFields.has('subtitle') ? '' : edition.subtitle
  ), originalScripts);
  if (original) details.push(original);
  const otherTitles = renderPairedTitleDetail('其他題名', pairedTitleItems(edition.other_title, edition.other_subtitle), scripts);
  if (otherTitles) details.push(otherTitles);
  const translated = renderPairedTitleDetail('翻譯題名', pairedTitleItems(
    usedFields.has('translated_title') ? '' : edition.translated_title,
    usedFields.has('translated_subtitle') ? '' : edition.translated_subtitle
  ), scripts);
  if (translated) details.push(translated);
  const volumes = groupedVolumes(group);
  const implicit = volumes.length === 1 && isImplicitVolume(volumes[0], 1) ? volumes[0] : null;
  const metadata = details.length
    ? '<div class="edition-detail-grid">' + details.join('') + '</div>' : '';
  return '<div class="edition-body">' + metadata
    + '<div class="volume-list">' + renderVolumeContent(group, volumes) + '</div>'
    + '<div class="layer-add-actions">'
    + layerAddButton('edition', group.id, 'add-volume', '新增冊')
    + (implicit ? layerAddButton('volume', implicit.id, 'add-copy', '新增副本') + volumeMenu(implicit) : '')
    + '</div></div>';
}


function renderWorkDetail(work) {
  const title = document.querySelector('#detail-title');
  const scriptLabel = splitTerms(work.work.scripts).join(' · ');
  title.innerHTML = bibliographicTitle(work.work.title, work.work.scripts)
    + (scriptLabel ? ' <span class="detail-title-scripts">[' + escapeHtml(scriptLabel) + ']</span>' : '');
  const detailSubtitle = document.querySelector('#detail-subtitle');
  detailSubtitle.innerHTML = work.work.subtitle
    ? bibliographicText(work.work.subtitle, work.work.scripts) : '';
  detailSubtitle.hidden = !work.work.subtitle;
  const author = work.work.authors
    ? '<p class="work-detail-author">' + bibliographicText(work.work.authors, work.work.scripts) + '</p>' : '';
  const assignedTags = tags.filter((tag) => work.work.tag_ids.includes(tag.id));
  const summaryParts = assignedTags.map(tag => interfaceText(tag.name));
  const editions = work.editions.map((group, index) => {
    return '<section class="edition-card layer-disclosure is-expanded" data-layer-disclosure>'
      + '<div class="layer-summary-row"><button class="layer-summary-toggle" type="button"'
      + ' data-layer-toggle="edition" aria-expanded="true">'
      + editionHeader(group, {disclosure: true, index}) + '</button>' + editionMenu(group) + '</div>'
      + '<div data-layer-content>' + renderEditionBody(group) + '</div></section>';
  }).join('');
  document.querySelector('#detail-content').innerHTML =
    '<section class="work-overview"><div class="work-summary-action-row"><div>' + author
    + (summaryParts.length ? '<p class="work-detail-meta">' + summaryParts.join(' · ') + '</p>' : '')
    + '</div>' + layerAddButton('work', work.id, 'add-edition', '新增版本')
    + workMenu(work.id) + '</div></section>'
    + '<section class="edition-list">'
    + (editions || '<div class="empty">此作品尚無版本。</div>')
    + '</section>';
}

function renderEditionTopDetail() {
  const entry = editionEntries.find((item) => item.id === activeTopEditionId);
  const group = activeWork?.editions.find((item) => item.id === activeTopEditionId);
  if (!entry || !group) {
    detailDialog.close();
    return;
  }
  activeWork = {...activeWork, editions: [group]};
  const display = editionTopDisplay(entry);
  const scripts = splitTerms(effectiveEditionScripts(group.effective_metadata)).join(' · ');
  document.querySelector('#detail-title').innerHTML = bibliographicTitle(display.title || '未題名版本', scripts)
    + (scripts ? ' <span class="detail-title-scripts">[' + escapeHtml(scripts) + ']</span>' : '');
  const detailSubtitle = document.querySelector('#detail-subtitle');
  detailSubtitle.innerHTML = display.subtitle
    ? bibliographicText(display.subtitle, scripts) : '';
  detailSubtitle.hidden = !display.subtitle;
  document.querySelector('#detail-content').innerHTML =
    '<section class="edition-list"><section class="merged-edition">'
    + '<div class="layer-summary-row">' + editionHeader(group, {display, index: 0}) + editionMenu(group) + '</div>'
    + renderEditionBody(group, {display}) + '</section></section>';
}

function renderCurrentDetail() {
  if (activeTopEditionId !== null) renderEditionTopDetail();
  else renderWorkDetail(activeWork);
}

async function openWork(workId) {
  try {
    activeTopEditionId = null;
    activeWork = await request(`/api/works/${workId}`);
    const excluded = smartWorkExclusions.get(workId);
    if (excluded?.size) {
      activeWork = {
        ...activeWork,
        editions: activeWork.editions.filter((group) => !excluded.has(group.id))
      };
    }
    renderWorkDetail(activeWork);
    detailDialog.showModal();
    detailDialog.scrollTop = 0;
  } catch (error) {
    flash(error.message, 'error');
  }
}

async function openEditionTop(editionId) {
  const entry = editionEntries.find((item) => item.id === editionId);
  const workId = entry?.relations[0]?.work_id;
  if (!entry || !workId) {
    flash('找不到此版本的關聯作品。', 'error');
    return;
  }
  try {
    activeTopEditionId = editionId;
    activeWork = await request(`/api/works/${workId}`);
    renderEditionTopDetail();
    detailDialog.showModal();
    detailDialog.scrollTop = 0;
  } catch (error) {
    flash(error.message, 'error');
  }
}

function pairs(items, omitEmpty = false) {
  const visible = omitEmpty
    ? items.filter(([, value]) => value !== null && value !== undefined && value !== '')
    : items;
  return '<dl class="details">' + visible.map(([label, value, wide, lines]) =>
    '<div class="' + (wide ? 'wide' : '') + '"><dt>' + label + '</dt><dd>' + (lines ? shownLines(value) : shown(value)) + '</dd></div>'
  ).join('') + '</dl>';
}

async function openCopy(copyId) {
  try {
    activeCopy = await request('/api/copies/' + copyId);
    const groups = activeWork?.editions || [];
    const group = groups.find((item) =>
      groupedVolumes(item).some((volume) => volume.id === activeCopy.volume_id)
    );
    activeVolume = group
      ? groupedVolumes(group).find((volume) => volume.id === activeCopy.volume_id)
      : null;
    const editionTitle = group
      ? editionDisplayData(group.effective_metadata).title : '版本';
    const volumeTitle = activeVolume && group
      && !isImplicitVolume(activeVolume, groupedVolumes(group).length)
      ? volumeName(activeVolume, '') : '';
    const detailRows = [
      activeCopy.location
        ? '<div><dt>藏書位置</dt><dd>' + escapeHtml(activeCopy.location) + '</dd></div>' : '',
      activeCopy.acquisition_date
        ? '<div><dt>取得日期</dt><dd>' + escapeHtml(activeCopy.acquisition_date) + '</dd></div>' : '',
      activeCopy.reading_record
        ? '<div><dt>閱讀記錄</dt><dd>' + escapeHtml(activeCopy.reading_record) + '</dd></div>' : ''
    ].filter(Boolean).join('');
    document.querySelector('#copy-detail-title').textContent = '館藏資料';
    document.querySelector('#copy-detail-content').innerHTML =
      '<section class="copy-detail-card">' + copyMenu(activeCopy)
      + '<p class="breadcrumb">' + bibliographicText(activeWork?.work?.title || '', activeWork?.work?.scripts || '')
      + (editionTitle && editionTitle !== activeWork?.work?.title ? ' › ' + bibliographicText(editionTitle, effectiveEditionScripts(group?.effective_metadata || {})) : '')
      + (volumeTitle ? ' › ' + volumeTitle : '') + '</p>'
      + (detailRows ? '<dl class="copy-detail-list">' + detailRows + '</dl>' : '')
      + '</section>';
    copyDialog.showModal();
  } catch (error) {
    flash(error.message, 'error');
  }
}

function setField(name, value) {
  const control = form.elements.namedItem(name);
  if (control) control.value = value ?? '';
}

function selectedValues(control) {
  return Array.from(control?.selectedOptions ?? []).map((option) => Number(option.value));
}

function updateTranslationFields(current) {
  const toggle = current.querySelector('[data-translation-toggle]');
  const fields = current.querySelector('[data-translation-fields]');
  const draft = current.querySelector('[data-translation-draft]');
  draft.hidden = toggle.checked || !Array.from(fields.querySelectorAll('input')).some(input => input.value.trim());
  fields.hidden = !toggle.checked;
  updateDisclosureCounts(current);
}

const volumeRows = form.querySelector('[data-volume-rows]');
const generator = form.querySelector('[data-batch-fields]');
const batchField = name => form.elements.namedItem('batch.' + name);

function readVolumeRows() {
  return Array.from(volumeRows.children, row => {
    const item = {
      number: row.querySelector('[name="volume.volume_number"]').value.trim(),
      title: row.querySelector('[name="volume.volume_title"]').value.trim(),
      volume: {}, copy: {}
    };
    for (const input of row.querySelectorAll('[data-row-field]')) {
      const [layer, key] = input.dataset.rowField.split('.');
      const value = input.value.trim();
      if (value) item[layer][key] = value;
    }
    return item;
  });
}

function toggleRowExtra(row) {
  const extra = row.querySelector('[data-row-extra]');
  extra.hidden = !extra.hidden;
  const toggle = row.querySelector('[data-toggle-row]');
  toggle.setAttribute('aria-expanded', String(!extra.hidden));
  toggle.textContent = extra.hidden ? '更多' : '收起';
}

function syncRowLayout() {
  const expanded = volumeRows.childElementCount > 1 ||
    Array.from(volumeRows.querySelectorAll('[data-row-field]')).some(input => input.value.trim());
  volumeRows.classList.toggle('individual', expanded);
  form.querySelector('[data-shared]').hidden = !expanded;
  const label = form.querySelector('[data-overrides] [data-disclosure-label]');
  label.dataset.label = expanded ? '共用冊級例外' : '冊級例外';
  updateDisclosureCounts(form);
}

function updateVolumeControls() {
  const range = batchField('start').value.trim() || batchField('end').value.trim();
  const custom = batchField('volume_numbers').value.trim();
  batchField('volume_numbers').disabled = Boolean(range && !custom);
  batchField('start').disabled = batchField('end').disabled = Boolean(custom && !range);
  const count = volumeRows.childElementCount;
  const hasData = count > 1 || Array.from(form.querySelectorAll(
    '[data-volume-rows] input, [data-volume-rows] textarea, [data-overrides] input'
  ))
    .some(input => input.value.trim());
  const caption = hasData ? '分冊資料 · ' + count + ' 冊' : '分冊資料與批量建立';
  form.querySelector('[data-volume-caption]').textContent = caption + (pendingBatchField() ? ' · 待生成' : '');
}

function appendVolume({number = '', title = ''} = {}) {
  const row = document.createElement('div');
  row.className = 'volume-entry';
  row.innerHTML = `
    <label><span>冊號</span><input aria-label="冊號" name="volume.volume_number" maxlength="100"></label>
    <label><span>冊名</span><input aria-label="冊名" name="volume.volume_title" maxlength="500"></label>
    <label class="individual-only"><span>識別號</span><input aria-label="冊級識別號" data-row-field="volume.identifier" maxlength="1000"></label>
    <label class="individual-only"><span>出版年份</span><input aria-label="冊級出版年份" data-row-field="volume.publication_year" maxlength="9"></label>
    <button type="button" class="quiet-button individual-only" data-toggle-row title="冊級例外與館藏資料" aria-expanded="false">更多</button>
    <button class="repeatable-remove" type="button" aria-label="移除此冊" title="移除此冊">−</button>
    <div class="form-grid individual-only" data-row-extra hidden>
      <label class="span-3">版次<input data-row-field="volume.version" maxlength="200"></label>
      <label class="span-9">冊級責任人<input data-row-field="volume.responsibility" maxlength="1000"></label>
      <label class="span-7">藏書位置<input data-row-field="copy.location" maxlength="500"></label>
      <label class="span-5">取得日期<input type="date" data-row-field="copy.acquisition_date"></label>
      <label class="span-12">閱讀記錄<textarea data-row-field="copy.reading_record" rows="2" maxlength="5000"></textarea></label>
    </div>`;
  const toggle = row.querySelector('[data-toggle-row]');
  toggle.addEventListener('click', () => toggleRowExtra(row));
  const extra = row.querySelector('[data-row-extra]');
  extra.addEventListener('input', () => {
    const filled = Array.from(extra.querySelectorAll('[data-row-field]')).some(input => input.value.trim());
    toggle.classList.toggle('has-values', filled);
    toggle.title = filled ? '已填寫逐冊資料' : '冊級例外與館藏資料';
  });
  const identifier = row.querySelector('[data-row-field="volume.identifier"]');
  identifier.addEventListener('input', () => {
    renderIdentifierWarning(identifier.parentElement, identifier.value);
  });
  const inputs = row.querySelectorAll('input');
  inputs[0].value = number;
  inputs[1].value = title;
  row.querySelector('.repeatable-remove').addEventListener('click', () => {
    row.remove();
    if (!volumeRows.childElementCount) appendVolume();
    syncRowLayout();
    clearFormError(form);
    updateVolumeControls();
  });
  volumeRows.append(row);
  return inputs[0];
}

function pendingBatchField() {
  return Array.from(generator.querySelectorAll('input')).find(input => input.value.trim());
}

function generateVolumeRows() {
  clearFormError(form);
  try {
    const generated = generateVolumes({
      start: batchField('start').value.trim(), end: batchField('end').value.trim(),
      numbers: batchField('volume_numbers').value, titles: batchField('volume_titles').value
    });
    const rows = readVolumeRows();
    const empty = rows.length === 1 && !rows[0].number && !rows[0].title
      && !Object.keys(rows[0].volume).length && !Object.keys(rows[0].copy).length;
    if (generated.length + (empty ? 0 : rows.length) > 500) {
      throw entryError('一次最多建立 500 冊。', pendingBatchField().name);
    }
    if (empty) volumeRows.replaceChildren();
    const first = appendVolume(generated[0]);
    generated.slice(1).forEach(appendVolume);
    syncRowLayout();
    generator.querySelectorAll('input').forEach(input => { input.value = ''; });
    updateVolumeControls();
    first.focus();
  } catch (error) {
    showFormError(form, error);
  }
}

form.querySelector('[data-volumes]').addEventListener('input', updateVolumeControls);
generator.querySelector('button').addEventListener('click', generateVolumeRows);
generator.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing && event.target.matches('input')) {
    event.preventDefault();
    generateVolumeRows();
  }
});
form.querySelector('[data-add-row]').addEventListener('click', () => {
  if (volumeRows.childElementCount >= 500) {
    showFormError(form, entryError('一次最多建立 500 冊。', 'volume.volume_number', 499));
    return;
  }
  appendVolume().focus();
  syncRowLayout();
  updateVolumeControls();
});

function readVolume(current, prefix) {
  const get = name => current.elements.namedItem(prefix + name).value.trim();
  return {
    ...(!prefix && {volume_number: get('volume_number'), volume_title: get('volume_title')}),
    identifier: repeatableValue(current, prefix + 'identifier'),
    version: repeatableValue(current, prefix + 'version', true),
    publication_year: get('publication_year') || null,
    responsibility: get('responsibility')
  };
}

for (const name of ['identifier', 'version']) {
  enhanceRepeatable(form, 'edition.' + name);
  enhanceRepeatable(form, 'volume.' + name);
  enhanceRepeatable(document.querySelector('#edition-edit-form'), name);
  enhanceRepeatable(document.querySelector('#volume-edit-form'), name);
}

function workOptionMarkup(selectedId) {
  return workOptions.map((work) =>
    '<option value="' + work.id + '" ' + (work.id === selectedId ? 'selected' : '') + '>'
      + escapeHtml(work.title + (work.authors ? ' — ' + work.authors : '')) + '</option>'
  ).join('');
}

function updateEditionWorkWarning(editor) {
  const containedCount = [...editor.querySelectorAll('.edition-work-link-row')]
    .filter((row) => row.querySelector('[data-relation-type]').value === 'contained').length;
  editor.querySelector('.edition-work-warning').hidden = containedCount < 2;
  updateDisclosureCounts(editor.closest('form'));
}

function volumeOptionsForEdition(editionId, selectedId = null, automatic = false) {
  const source = editionEntries.find((item) => item.id === Number(editionId))
    || activeWork?.editions?.find((item) => item.id === Number(editionId));
  const volumes = source ? groupedVolumes(source) : [];
  const first = automatic
    ? '<option value="">保存時按排列綁定新建冊</option>'
    : '<option value="">選擇冊</option>';
  return first + volumes.map((volume) =>
    '<option value="' + volume.id + '"'
      + (Number(selectedId) === Number(volume.id) ? ' selected' : '') + '>'
      + escapeHtml(volumePlainName(volume, '單冊')) + '</option>'
  ).join('');
}

function updateEditionRelationRow(row, clear = false) {
  const type = row.querySelector('[data-relation-type]').value;
  const select = row.querySelector('[data-relation-volume]');
  const isVolume = type === 'volume';
  select.hidden = !isVolume;
  select.disabled = !isVolume;
  if (!isVolume && clear) select.value = '';
}

function createEditionWorkRow(editor, relation, fixed = false) {
  const normalized = typeof relation === 'object'
    ? relation
    : {work_id: Number(relation), relation_type: 'contained', volume_id: null};
  const workId = Number(normalized.work_id);
  const relationType = normalized.relation_type === 'volume' ? 'volume' : 'contained';
  const editionId = Number(editor.dataset.editionId || 0);
  const row = document.createElement('div');
  row.className = 'edition-work-link-row';
  row.dataset.fixed = String(fixed);
  row.dataset.implicitWork = String(workId === 0);
  const workOptionsMarkup = workId === 0
    ? '<option value="0">目前正在新增的作品</option>'
    : workOptionMarkup(workId);
  row.innerHTML = '<select class="edition-work-select" aria-label="關聯作品" '
    + (workId === 0 ? 'disabled' : '') + '>' + workOptionsMarkup + '</select>'
    + '<select class="edition-relation-type" data-relation-type aria-label="關聯類型">'
    + '<option value="contained"' + (relationType === 'contained' ? ' selected' : '') + '>同冊收錄</option>'
    + '<option value="volume"' + (relationType === 'volume' ? ' selected' : '') + '>分冊</option></select>'
    + '<select class="edition-relation-volume" data-relation-volume aria-label="對應冊">'
    + volumeOptionsForEdition(editionId, normalized.volume_id, !editionId) + '</select>'
    + '<button type="button" data-work-up aria-label="上移">↑</button>'
    + '<button type="button" data-work-down aria-label="下移">↓</button>'
    + '<button type="button" data-work-remove aria-label="移除" '
    + (fixed ? 'disabled title="目前作品不能從此處移除"' : '') + '>×</button>';
  editor.querySelector('.edition-work-link-rows').append(row);
  updateEditionRelationRow(row);
}

function setEditionWorkLinks(editor, relations = [], fixedPrimaryId = null, editionId = null) {
  editor.dataset.editionId = editionId ?? '';
  const rows = editor.querySelector('.edition-work-link-rows');
  rows.innerHTML = '';
  editor.querySelectorAll('[data-work-relation-search] input').forEach((input) => { input.value = ''; });
  const candidateResults = editor.querySelector('[data-work-results]');
  if (candidateResults) {
    candidateResults.hidden = true;
    candidateResults.replaceChildren();
  }
  editor.dataset.implicitPrimary = 'false';
  editor.dataset.fixedPrimaryId = fixedPrimaryId ?? '';
  const normalized = [];
  const positions = new Map();
  for (const item of relations || []) {
    const relation = typeof item === 'object'
      ? {...item, work_id: Number(item.work_id)}
      : {work_id: Number(item), relation_type: 'contained', volume_id: null};
    if (!relation.work_id) continue;
    if (positions.has(relation.work_id)) normalized[positions.get(relation.work_id)] = relation;
    else {
      positions.set(relation.work_id, normalized.length);
      normalized.push(relation);
    }
  }
  if (fixedPrimaryId !== null && !positions.has(Number(fixedPrimaryId))) {
    normalized.unshift({
      work_id: Number(fixedPrimaryId), relation_type: 'contained', volume_id: null
    });
  }
  if (fixedPrimaryId === null && !normalized.length) {
    normalized.push({work_id: 0, relation_type: 'contained', volume_id: null});
  }
  normalized.forEach((relation) =>
    createEditionWorkRow(editor, relation, relation.work_id === Number(fixedPrimaryId))
  );
  updateEditionWorkWarning(editor);
}

function editionWorkRelations(editor) {
  const rows = [...editor.querySelectorAll('.edition-work-link-row')];
  const relations = rows.map((row) => {
    const relationType = row.querySelector('[data-relation-type]').value;
    const rawVolumeId = row.querySelector('[data-relation-volume]').value;
    if (relationType === 'volume' && editor.dataset.editionId && !rawVolumeId) {
      throw Object.assign(new Error('分冊關聯必須選擇此版本下的冊。'), {control: row.querySelector('[data-relation-volume]')});
    }
    return {
      work_id: Number(row.querySelector('.edition-work-select').value),
      relation_type: relationType,
      volume_id: relationType === 'volume' && rawVolumeId
        ? Number(rawVolumeId) : null
    };
  }).filter((relation, index) =>
    relation.work_id || rows[index].dataset.implicitWork === 'true'
  );
  const ids = relations.map((relation) => relation.work_id);
  const duplicate = ids.findIndex((id, i) => ids.indexOf(id) !== i);
  if (duplicate >= 0) {
    throw Object.assign(new Error('同一個作品不能重複關聯。'), {
      control: rows[duplicate].querySelector('.edition-work-select')
    });
  }
  return relations;
}

function installWorkSearch(editor) {
  if (editor.querySelector('[data-work-relation-search]')) return;
  const search = document.createElement('div');
  search.className = 'relation-search';
  search.dataset.workRelationSearch = '';
  search.innerHTML =
    '<div class="relation-search-grid">'
    + '<input data-work-search-title placeholder="作品題名">'
    + '<input data-work-search-subtitle placeholder="副題名">'
    + '<input data-work-search-authors placeholder="作者或相關責任人">'
    + '</div><div class="relation-search-results" data-work-results hidden></div>';
  editor.querySelector('.edition-work-link-rows').before(search);
  const button = editor.querySelector('[data-add-edition-work]');
  button.textContent = '搜尋作品';
  button.className = 'secondary';
  search.querySelector('.relation-search-grid').append(button);
}

function renderWorkRelationCandidates(editor) {
  const text = (selector) => editor.querySelector(selector).value.trim().toLocaleLowerCase();
  const criteria = {
    title: text('[data-work-search-title]'),
    subtitle: text('[data-work-search-subtitle]'),
    authors: text('[data-work-search-authors]')
  };
  const used = new Set(
    [...editor.querySelectorAll('.edition-work-select')].map((select) => Number(select.value))
  );
  const matches = workOptions.filter((work) =>
    !used.has(work.id)
      && (!criteria.title || work.title.toLocaleLowerCase().includes(criteria.title))
      && (!criteria.subtitle || work.subtitle.toLocaleLowerCase().includes(criteria.subtitle))
      && (!criteria.authors || work.authors.toLocaleLowerCase().includes(criteria.authors))
  ).slice(0, 40);
  const results = editor.querySelector('[data-work-results]');
  results.hidden = false;
  results.innerHTML = matches.length ? matches.map((work) =>
    '<button type="button" class="relation-candidate" data-work-candidate="' + work.id + '">'
      + '<strong>' + bibliographicTitle(work.title, work.scripts) + '</strong>'
      + (work.subtitle ? '<span>' + bibliographicText(work.subtitle, work.scripts) + '</span>' : '')
      + (work.authors ? '<small>' + bibliographicText(work.authors, work.scripts) + '</small>' : '')
      + '</button>'
  ).join('') : '<p class="empty-candidates">沒有符合條件且尚未關聯的作品。</p>';
}

function setupEditionWorkLinks() {
  document.querySelectorAll('[data-edition-work-links]').forEach((editor) => {
    installWorkSearch(editor);
    editor.addEventListener('change', (event) => {
      if (event.target.matches('[data-relation-type]')) {
        updateEditionRelationRow(event.target.closest('.edition-work-link-row'), true);
        updateEditionWorkWarning(editor);
      }
    });
    editor.addEventListener('keydown', (event) => {
      if (!event.isComposing && event.key === 'Enter' && event.target.closest('[data-work-relation-search]')) {
        event.preventDefault();
        renderWorkRelationCandidates(editor);
      }
    });
    editor.addEventListener('click', (event) => {
      const candidateButton = event.target.closest('[data-work-candidate]');
      if (candidateButton) {
        createEditionWorkRow(editor, {
          work_id: Number(candidateButton.dataset.workCandidate),
          relation_type: 'contained',
          volume_id: null
        });
        renderWorkRelationCandidates(editor);
        updateEditionWorkWarning(editor);
        return;
      }
      const add = event.target.closest('[data-add-edition-work]');
      if (add) {
        renderWorkRelationCandidates(editor);
        return;
      }
      const row = event.target.closest('.edition-work-link-row');
      if (!row) return;
      if (event.target.closest('[data-work-remove]') && row.dataset.fixed !== 'true') row.remove();
      if (event.target.closest('[data-work-up]') && row.previousElementSibling) row.before(row.previousElementSibling);
      if (event.target.closest('[data-work-down]') && row.nextElementSibling) row.after(row.nextElementSibling);
      updateEditionWorkWarning(editor);
    });
  });
}


function editionCandidateTitle(edition) {
  return edition.effective_metadata?.title?.value
    || splitTerms(edition.identifier)[0]
    || '未命名版本';
}

function updateWorkEditionRelationRow(row, clear = false) {
  const isVolume = row.querySelector('[data-work-edition-type]').value === 'volume';
  const volume = row.querySelector('[data-work-edition-volume]');
  volume.hidden = !isVolume;
  volume.disabled = !isVolume;
  if (!isVolume && clear) volume.value = '';
}

function createWorkEditionRow(editor, relation) {
  const editionId = Number(relation.edition_id);
  if ([...editor.querySelectorAll('.work-edition-link-row')]
      .some((row) => Number(row.dataset.editionId) === editionId)) return;
  const edition = editionOptions.find((item) => item.id === editionId);
  if (!edition) return;
  const relationType = relation.relation_type === 'volume' ? 'volume' : 'contained';
  const row = document.createElement('div');
  row.className = 'work-edition-link-row';
  row.dataset.editionId = editionId;
  const publication = [
    edition.publisher_canonical || edition.publisher,
    edition.publication_year
  ].filter(Boolean).join(' · ');
  row.innerHTML =
    '<span class="work-edition-selected"><strong>' + bibliographicTitle(editionCandidateTitle(edition), edition.effective_metadata?.scripts?.value || '') + '</strong>'
    + (edition.effective_metadata?.subtitle?.value
      ? '<span>' + bibliographicText(edition.effective_metadata.subtitle.value, edition.effective_metadata?.scripts?.value || '') + '</span>' : '')
    + (publication ? '<small>' + escapeHtml(publication) + '</small>' : '')
    + (edition.identifier ? '<small>' + renderIdentifiers(edition.identifier) + '</small>' : '')
    + '</span><select data-work-edition-type aria-label="關聯類型">'
    + '<option value="contained"' + (relationType === 'contained' ? ' selected' : '') + '>同冊收錄</option>'
    + '<option value="volume"' + (relationType === 'volume' ? ' selected' : '') + '>分冊</option></select>'
    + '<select data-work-edition-volume aria-label="對應冊">'
    + volumeOptionsForEdition(editionId, relation.volume_id) + '</select>'
    + '<button type="button" data-remove-work-edition aria-label="移除關聯">×</button>';
  editor.querySelector('.work-edition-link-rows').append(row);
  updateWorkEditionRelationRow(row);
}

function setWorkEditionLinks(editor, work = null) {
  editor.querySelector('.work-edition-link-rows').replaceChildren();
  editor.querySelectorAll('.relation-search-grid input').forEach((input) => { input.value = ''; });
  const results = editor.querySelector('[data-edition-results]');
  results.hidden = true;
  results.replaceChildren();
  if (!work) return;
  for (const group of work.editions) {
    const relation = editionRelations(group.edition)
      .find((item) => item.work_id === work.id);
    if (relation) createWorkEditionRow(editor, {
      edition_id: group.id,
      relation_type: relation.relation_type,
      volume_id: relation.volume_id
    });
  }
}

function renderEditionRelationCandidates(editor) {
  const value = (selector) => editor.querySelector(selector).value.trim().toLocaleLowerCase();
  const criteria = {
    title: value('[data-edition-search-title]'),
    subtitle: value('[data-edition-search-subtitle]'),
    identifier: value('[data-edition-search-identifier]'),
    publisher: value('[data-edition-search-publisher]'),
    year: value('[data-edition-search-year]')
  };
  const used = new Set(
    [...editor.querySelectorAll('.work-edition-link-row')]
      .map((row) => Number(row.dataset.editionId))
  );
  const matches = editionOptions.filter((edition) => {
    const title = [edition.title, edition.translated_title].join(' ').toLocaleLowerCase();
    const subtitle = [edition.subtitle, edition.translated_subtitle].join(' ').toLocaleLowerCase();
    const publisher = [edition.publisher, edition.publisher_canonical].join(' ').toLocaleLowerCase();
    return !used.has(edition.id)
      && (!criteria.title || title.includes(criteria.title))
      && (!criteria.subtitle || subtitle.includes(criteria.subtitle))
      && (!criteria.identifier || edition.identifier.toLocaleLowerCase().includes(criteria.identifier))
      && (!criteria.publisher || publisher.includes(criteria.publisher))
      && (!criteria.year || String(edition.publication_year || '').includes(criteria.year));
  }).slice(0, 40);
  const results = editor.querySelector('[data-edition-results]');
  results.hidden = false;
  results.innerHTML = matches.length ? matches.map((edition) => {
    const publication = [
      edition.publisher_canonical || edition.publisher,
      edition.publication_year
    ].filter(Boolean).join(' · ');
    return '<button type="button" class="relation-candidate" data-edition-candidate="' + edition.id + '">'
      + '<strong>' + bibliographicTitle(editionCandidateTitle(edition), edition.effective_metadata?.scripts?.value || '') + '</strong>'
      + (edition.effective_metadata?.subtitle?.value
        ? '<span>' + bibliographicText(edition.effective_metadata.subtitle.value, edition.effective_metadata?.scripts?.value || '') + '</span>' : '')
      + (publication ? '<small>' + escapeHtml(publication) + '</small>' : '')
      + (edition.identifier ? '<small>' + renderIdentifiers(edition.identifier) + '</small>' : '')
      + '</button>';
  }).join('') : '<p class="empty-candidates">沒有符合條件且尚未關聯的版本。</p>';
}

function workEditionRelations(editor) {
  return [...editor.querySelectorAll('.work-edition-link-row')].map((row) => {
    const relationType = row.querySelector('[data-work-edition-type]').value;
    const rawVolumeId = row.querySelector('[data-work-edition-volume]').value;
    if (relationType === 'volume' && !rawVolumeId) {
      throw Object.assign(new Error('分冊關聯必須選擇該版本下的冊。'), {control: row.querySelector('[data-work-edition-volume]')});
    }
    return {
      edition_id: Number(row.dataset.editionId),
      relation_type: relationType,
      volume_id: relationType === 'volume' ? Number(rawVolumeId) : null
    };
  });
}

function setupWorkEditionLinks() {
  const editor = document.querySelector('[data-work-edition-links]');
  editor.addEventListener('change', (event) => {
    if (event.target.matches('[data-work-edition-type]')) {
      updateWorkEditionRelationRow(event.target.closest('.work-edition-link-row'), true);
    }
  });
  editor.addEventListener('keydown', (event) => {
    if (!event.isComposing && event.key === 'Enter' && event.target.closest('.relation-search-grid')) {
      event.preventDefault();
      renderEditionRelationCandidates(editor);
    }
  });
  editor.addEventListener('click', (event) => {
    if (event.target.closest('[data-search-edition]')) {
      renderEditionRelationCandidates(editor);
      return;
    }
    const candidate = event.target.closest('[data-edition-candidate]');
    if (candidate) {
      createWorkEditionRow(editor, {
        edition_id: Number(candidate.dataset.editionCandidate),
        relation_type: 'contained',
        volume_id: null
      });
      renderEditionRelationCandidates(editor);
      updateDisclosureCounts(editor.closest('form'));
      return;
    }
    const remove = event.target.closest('[data-remove-work-edition]');
    if (remove) {
      remove.closest('.work-edition-link-row').remove();
      updateDisclosureCounts(editor.closest('form'));
    }
  });
}

function openWorkEditor(work = null) {
  const editForm = document.querySelector('#work-edit-form');
  clearFormError(editForm);
  editForm.reset();
  editForm.querySelectorAll('[data-disclosure]').forEach((details) => {
    details.open = false;
  });
  editingWorkId = work?.id ?? null;
  document.querySelector('#work-form-title').textContent = work ? '修改作品' : '建立作品';
  document.querySelector('#work-save-button').textContent = work ? '保存作品' : '建立作品';
  for (const name of ['title', 'subtitle', 'authors', 'scripts']) {
    editForm.elements.namedItem(name).value = work?.work?.[name] ?? '';
  }
  setTagPickerValues(
    editForm.querySelector('[data-tag-picker]'),
    work?.work?.tag_ids ?? [],
    []
  );
  setWorkEditionLinks(editForm.querySelector('[data-work-edition-links]'), work);
  updateDisclosureCounts(editForm);
  editForm.querySelectorAll('[data-disclosure].has-values').forEach((details) => {
    details.open = true;
  });
  editForm.elements.namedItem('scripts').dispatchEvent(new Event('change', {bubbles: true}));
  workEditDialog.showModal();
  editForm.elements.namedItem('title').focus();
  workEditDialog.scrollTop = 0;
}


function openForm(
  book = null, presetWork = null, presetEdition = null,
  primaryWorkId = null, existingEditionId = null
) {
  clearFormError(form);
  form.querySelector('[role="status"]').textContent = '';
  form.reset();
  form.querySelectorAll('details').forEach(details => { details.open = false; });
  setTagPickerValues(form.querySelector('[data-tag-picker]'));
  volumeRows.replaceChildren();
  appendVolume({number: book?.volume?.volume_number, title: book?.volume?.volume_title});
  syncRowLayout();
  generator.hidden = Boolean(book);
  form.querySelector('[data-add-row]').hidden = Boolean(book);
  form.querySelector('#continue-button').hidden = Boolean(book || primaryWorkId);
  setRepeatable(form, 'volume.identifier', book?.volume?.identifier);
  setRepeatable(form, 'volume.version', book?.volume?.version);
  setRepeatable(form, 'edition.identifier', '');
  setRepeatable(form, 'edition.version', '');
  setTitlePairs(form.querySelector('[data-paired-titles]'));
  setEditionWorkLinks(
    form.querySelector('[data-edition-work-links]'),
    book?.edition.work_relations ?? presetEdition?.work_relations
      ?? book?.edition.work_ids ?? presetEdition?.work_ids ?? [],
    book ? (book.edition.work_ids?.[0] ?? primaryWorkId) : primaryWorkId,
    existingEditionId ?? book?.edition_id ?? null
  );
  document.querySelector('#copy-id').value = book?.id ?? '';
  document.querySelector('#existing-edition-id').value =
    existingEditionId ?? book?.edition_id ?? '';
  document.querySelector('#form-title').textContent =
    book ? '修改藏書' : primaryWorkId ? '新增版本' : '新增藏書';
  saveButton.textContent = book ? '保存修改' : primaryWorkId ? '保存版本' : '保存藏書';
  const sourceWork = book?.work ?? presetWork;
  const sourceEdition = book?.edition ?? presetEdition;
  if (sourceWork) {
    for (const [key, value] of Object.entries(sourceWork)) {
      if (key !== 'tag_ids' && key !== 'tag_names') setField(`work.${key}`, value);
    }
    setTagPickerValues(
      form.querySelector('[data-tag-picker]'),
      sourceWork.tag_ids ?? [], sourceWork.tag_names ?? []
    );
  }
  if (sourceEdition) {
    for (const [key, value] of Object.entries(sourceEdition)) {
      if (!['identifier', 'version', 'other_title', 'other_subtitle'].includes(key)) {
        setField(`edition.${key}`, value);
      }
    }
    setRepeatable(form, 'edition.identifier', sourceEdition.identifier);
    setRepeatable(form, 'edition.version', sourceEdition.version);
    setTitlePairs(
      form.querySelector('[data-paired-titles]'),
      sourceEdition.other_title, sourceEdition.other_subtitle
    );
  }
  const translated = Boolean(sourceEdition && [
    sourceEdition.translated_title,
    sourceEdition.translated_subtitle,
    sourceEdition.translated_scripts,
    sourceEdition.translator
  ].some((value) => String(value || '').trim()));
  form.querySelector('[data-translation-toggle]').checked = translated;
  updateTranslationFields(form);
  if (book?.volume) {
    for (const key of ['publication_year', 'responsibility']) {
      setField('volume.' + key, book.volume[key]);
    }
    form.querySelector('[data-volumes]').open = true;
  }
  updateVolumeControls();
  if (book?.copy) {
    for (const key of ['acquisition_date', 'location', 'reading_record']) {
      setField(`copy.${key}`, book.copy[key]);
    }
  }
  updateDisclosureCounts(form);
  updateIdentifierWarning(form, 'edition.identifier');
  updateIdentifierWarning(form, 'volume.identifier');
  form.querySelectorAll('[data-disclosure].has-values').forEach((details) => {
    details.open = true;
  });
  form.elements.namedItem('work.scripts').dispatchEvent(new Event('change', {bubbles: true}));
  if (!bookDialog.open) bookDialog.showModal();
  form.elements.namedItem(primaryWorkId ? 'edition.publisher' : 'work.title').focus({preventScroll: true});
  bookDialog.scrollTop = 0;
}

function formPayload() {
  if (!commitTagPickerInput(form.querySelector('[data-tag-picker]'))) {
    throw entryError('請先從候選中選擇同名標籤。', 'work.tag_ids');
  }
  const get = (name) => form.elements.namedItem(name).value.trim();
  const year = get('edition.publication_year');
  const otherTitles = titlePairValues(form.querySelector('[data-paired-titles]'));
  return {
    work: {
      title: get('work.title'), subtitle: get('work.subtitle'),
      authors: get('work.authors'), scripts: get('work.scripts'),
      tag_ids: selectedValues(form.elements.namedItem('work.tag_ids')),
      tag_names: splitTerms(get('work.tags'))
    },
    edition: {
      title: get('edition.title'), subtitle: get('edition.subtitle'),
      existing_edition_id: Number(document.querySelector('#existing-edition-id').value) || null,
      work_relations: editionWorkRelations(form.querySelector('[data-edition-work-links]')),
      identifier: repeatableValue(form, 'edition.identifier'),
      translator: get('edition.translator'),
      responsibility: get('edition.responsibility'),
      other_title: otherTitles.other_title,
      other_subtitle: otherTitles.other_subtitle,
      translated_title: get('edition.translated_title'),
      translated_subtitle: get('edition.translated_subtitle'),
      edition_scripts: get('edition.edition_scripts'),
      translated_scripts: get('edition.translated_scripts'),
      version: repeatableValue(form, 'edition.version', true),
      series: get('edition.series'),
      publisher: get('edition.publisher'),
      publisher_id: null,
      publisher_canonical: '',
      publication_year: year || null,
      force_new_edition: form.elements.namedItem('edition.force_new_edition').checked
    },
    volume: readVolume(form, 'volume.'),
    copy: {
      acquisition_date: get('copy.acquisition_date') || null,
      location: get('copy.location'),
      reading_record: get('copy.reading_record')
    }
  };
}

function findEditionGroup(editionId) {
  return activeWork?.editions?.find((item) => item.id === Number(editionId)) || null;
}

function findVolumeInActiveWork(volumeId) {
  for (const group of activeWork?.editions || []) {
    const volume = groupedVolumes(group).find((item) => item.id === Number(volumeId));
    if (volume) return {group, volume};
  }
  return null;
}

function findCopyInActiveWork(copyId) {
  for (const group of activeWork?.editions || []) {
    for (const volume of groupedVolumes(group)) {
      const copy = (volume.copies || []).find((item) => item.id === Number(copyId));
      if (copy) return {group, volume, copy};
    }
  }
  return null;
}

async function refreshActiveDetail() {
  if (!activeWork) return;
  activeWork = await request(`/api/works/${activeWork.id}`);
  await loadWorks(searchInput.value);
  renderCurrentDetail();
}

function openEditionEditor(group) {
  activeEdition = group;
  const editForm = document.querySelector('#edition-edit-form');
  clearFormError(editForm);
  editForm.reset();
  editForm.querySelectorAll('[data-disclosure]').forEach((details) => {
    details.open = false;
  });
  for (const [key, value] of Object.entries(group.edition)) {
    if (!['identifier', 'version', 'other_title', 'other_subtitle'].includes(key)) {
      const control = editForm.elements.namedItem(key);
      if (control) control.value = value ?? '';
    }
  }
  setRepeatable(editForm, 'identifier', group.edition.identifier);
  setEditionWorkLinks(
    editForm.querySelector('[data-edition-work-links]'),
    group.edition.work_relations ?? group.edition.work_ids,
    activeWork.id,
    group.id
  );
  setRepeatable(editForm, 'version', group.edition.version);
  setTitlePairs(
    editForm.querySelector('[data-paired-titles]'),
    group.edition.other_title, group.edition.other_subtitle
  );
  editForm.querySelector('[data-translation-toggle]').checked = [
    group.edition.translated_title,
    group.edition.translated_subtitle,
    group.edition.translated_scripts,
    group.edition.translator
  ].some((value) => String(value || '').trim());
  updateTranslationFields(editForm);
  updateDisclosureCounts(editForm);
  updateIdentifierWarning(editForm, 'identifier');
  editForm.querySelectorAll('[data-disclosure].has-values').forEach((details) => {
    details.open = true;
  });
  editForm.elements.namedItem('edition_scripts').dispatchEvent(new Event('change', {bubbles: true}));
  editionEditDialog.showModal();
  editForm.elements.namedItem('publisher').focus();
  editionEditDialog.scrollTop = 0;
}

function openVolumeEditor(volume = null, editionId = null) {
  const editForm = document.querySelector('#volume-edit-form');
  clearFormError(editForm);
  editForm.reset();
  activeVolume = volume;
  activeEdition = findEditionGroup(editionId ?? volume?.edition_id);
  setRepeatable(editForm, 'identifier', volume?.identifier);
  setRepeatable(editForm, 'version', volume?.version);
  for (const name of ['volume_number', 'volume_title', 'publication_year', 'responsibility']) {
    editForm.elements.namedItem(name).value = volume?.[name] ?? '';
  }
  document.querySelector('#volume-edit-title').textContent = volume ? '修改冊資料' : '新增冊';
  updateDisclosureCounts(editForm);
  const exceptions = editForm.querySelector('[data-overrides]');
  exceptions.open = exceptions.classList.contains('has-values');
  updateIdentifierWarning(editForm, 'identifier');
  editForm.elements.namedItem('volume_title').dispatchEvent(new Event('change', {bubbles: true}));
  volumeEditDialog.showModal();
  editForm.elements.namedItem('volume_number').focus();
  volumeEditDialog.scrollTop = 0;
}

function openCopyEditor(copy = null, volumeId = null) {
  const editForm = document.querySelector('#copy-edit-form');
  clearFormError(editForm);
  editForm.reset();
  editingCopyId = copy?.id ?? null;
  editingCopyVolumeId = Number(volumeId ?? copy?.volume_id);
  document.querySelector('#copy-edit-title').textContent =
    copy ? '修改館藏資料' : '新增實物副本';
  for (const name of ['location', 'acquisition_date', 'reading_record']) {
    editForm.elements.namedItem(name).value = copy?.[name] ?? '';
  }
  updateDisclosureCounts(editForm);
  editForm.querySelector('details').open = Boolean(copy?.reading_record);
  copyEditDialog.showModal();
  editForm.elements.namedItem('location').focus();
  copyEditDialog.scrollTop = 0;
}

async function deleteEditionGroup(group) {
  if (!group || !window.confirm(
    `確定刪除此版本及其 ${groupCopies(group).length} 份實物副本嗎？`
  )) return;
  const result = await request(`/api/editions/${group.id}`, {method: 'DELETE'});
  if (activeTopEditionId !== null
      || result.work_deleted
      || result.deleted_work_ids?.includes(activeWork.id)) {
    detailDialog.close();
    activeWork = null;
    activeTopEditionId = null;
  } else {
    await refreshActiveDetail();
  }
  await loadWorks(searchInput.value);
  flash('版本已刪除。');
}

async function deleteVolumeRecord(volume) {
  if (!volume || !window.confirm(
    `確定刪除「${volumePlainName(volume, '單冊')}」及其 ${volume.copies.length} 份副本嗎？`
  )) return;
  await request(`/api/volumes/${volume.id}`, {method: 'DELETE'});
  await refreshActiveDetail();
  flash('冊已刪除，版本已保留。');
}

async function deleteCopyRecord(copy) {
  if (!copy || !window.confirm('確定刪除此實物副本嗎？')) return;
  await request(`/api/copies/${copy.id}`, {method: 'DELETE'});
  if (copyDialog.open) copyDialog.close();
  activeCopy = null;
  await refreshActiveDetail();
  flash('實物副本已刪除。');
}

async function handleLayerAction(button) {
  const action = button.dataset.layerAction;
  const id = Number(button.dataset.layerId);
  closeActionMenus();
  if (action === 'edit-work') return openWorkEditor(activeWork);
  if (action === 'add-edition') {
    detailDialog.close();
    return openForm(null, activeWork.work, null, activeWork.id);
  }
  if (action === 'delete-work') {
    return deleteActiveWork();
  }
  if (button.dataset.layer === 'edition') {
    const group = findEditionGroup(id);
    if (!group) return;
    if (action === 'edit-edition') return openEditionEditor(group);
    if (action === 'add-volume') return openVolumeEditor(null, group.id);
    if (action === 'delete-edition') {
      try { await deleteEditionGroup(group); }
      catch (error) { flash(error.message, 'error'); }
    }
    return;
  }
  if (button.dataset.layer === 'volume') {
    const found = findVolumeInActiveWork(id);
    if (!found) return;
    if (action === 'edit-volume') return openVolumeEditor(found.volume, found.group.id);
    if (action === 'add-copy') return openCopyEditor(null, found.volume.id);
    if (action === 'delete-volume') {
      try { await deleteVolumeRecord(found.volume); }
      catch (error) { flash(error.message, 'error'); }
    }
    return;
  }
  if (button.dataset.layer === 'copy') {
    const found = findCopyInActiveWork(id);
    const copy = found?.copy || (activeCopy?.id === id ? activeCopy : null);
    if (!copy) return;
    if (action === 'edit-copy') return openCopyEditor(copy, copy.volume_id);
    if (action === 'delete-copy') {
      try { await deleteCopyRecord(copy); }
      catch (error) { flash(error.message, 'error'); }
    }
  }
}


list.addEventListener('click', (event) => {
  const toggle = event.target.closest('[data-group-toggle]');
  if (!toggle) return;
  const group = toggle.closest('.view-group');
  const collapsed = group.classList.toggle('is-collapsed');
  toggle.setAttribute('aria-expanded', String(!collapsed));
});

function setAllGroups(collapsed) {
  setPreference('groups-collapsed', collapsed);
  document.querySelectorAll('.view-group').forEach((group) => {
    group.classList.toggle('is-collapsed', collapsed);
    group.querySelector('[data-group-toggle]')
      ?.setAttribute('aria-expanded', String(!collapsed));
  });
}
document.querySelector('[data-groups-collapse]').addEventListener('click', () => setAllGroups(true));
document.querySelector('[data-groups-expand]').addEventListener('click', () => setAllGroups(false));

document.querySelector('[data-tags-collapse]').addEventListener('click', () => {
  setPreference('tags-collapsed', true);
  document.querySelectorAll('.tag-tree-node:has(.tag-tree-children)').forEach((node) => {
    node.classList.add('is-collapsed');
    node.querySelector(':scope > .tag-tree-row [data-tag-toggle]')
      ?.setAttribute('aria-expanded', 'false');
  });
});
document.querySelector('[data-tags-expand]').addEventListener('click', () => {
  setPreference('tags-collapsed', false);
  document.querySelectorAll('.tag-tree-node').forEach((node) => {
    node.classList.remove('is-collapsed');
    node.querySelector(':scope > .tag-tree-row [data-tag-toggle]')
      ?.setAttribute('aria-expanded', 'true');
  });
});

function setAllPublishers(collapsed) {
  setPreference('publishers-collapsed', collapsed);
  document.querySelectorAll('[data-publisher-row]').forEach((row) => {
    row.classList.toggle('is-collapsed', collapsed);
    row.querySelector('[data-publisher-toggle]')
      ?.setAttribute('aria-expanded', String(!collapsed));
  });
}
document.querySelector('[data-publishers-collapse]').addEventListener('click', () => setAllPublishers(true));
document.querySelector('[data-publishers-expand]').addEventListener('click', () => setAllPublishers(false));

document.addEventListener('click', (event) => {
  const menu = event.target.closest('[data-action-menu]');
  closeActionMenus(menu);
  if (!menu || !event.target.closest('summary')) return;
  const dialog = menu.closest('dialog');
  const bottom = dialog.querySelector('.dialog-actions').getBoundingClientRect().top;
  const rect = menu.getBoundingClientRect();
  const height = menu.querySelectorAll('button').length * 30 + 10;
  menu.classList.toggle('above', bottom - rect.bottom < height
    && rect.top - dialog.getBoundingClientRect().top >= height);
});

searchForm.addEventListener('submit', (event) => {
  event.preventDefault(); loadWorks(searchInput.value);
});
document.querySelector('#add-button').addEventListener('click', () => openForm());
document.querySelector('#add-work-button').addEventListener('click', () => openWorkEditor());
document.querySelector('#tags-button').addEventListener('click', () => tagsDialog.showModal());
document.querySelector('#publishers-button').addEventListener('click', () => publishersDialog.showModal());
document.querySelector('#import-button').addEventListener('click', () => {
  csvFileInput.value = '';
  csvFileInput.click();
});
viewSelect.addEventListener('change', () => {
  setPreference('view', viewSelect.value);
  renderWorks(searchInput.value);
});
groupIndex.addEventListener('click', (event) => {
  const toggle = event.target.closest('[data-browse-tag-toggle]');
  if (toggle) {
    const tagId = Number(toggle.dataset.browseTagToggle);
    if (browseTagExpandedIds.has(tagId)) browseTagExpandedIds.delete(tagId);
    else browseTagExpandedIds.add(tagId);
    renderWorks(searchInput.value);
    return;
  }
  const select = event.target.closest('[data-browse-tag-select]');
  if (select) {
    selectedBrowseTagId = Number(select.dataset.browseTagSelect);
    renderWorks(searchInput.value);
    return;
  }
  if (event.target.closest('[data-browse-tag-all]')) {
    selectedBrowseTagId = null;
    renderWorks(searchInput.value);
  }
});
topModeSelect.addEventListener('change', () => {
  setPreference('top-mode', topModeSelect.value);
  renderWorks(searchInput.value);
});
document.querySelectorAll('[data-translation-toggle]').forEach(toggle => {
  toggle.addEventListener('change', () => updateTranslationFields(toggle.form));
  toggle.form.querySelector('[data-clear-translation]').addEventListener('click', () => {
    toggle.form.querySelectorAll('[data-translation-fields] input').forEach(input => {
      input.value = '';
      input.dispatchEvent(new Event('input', {bubbles: true}));
    });
    updateTranslationFields(toggle.form);
    toggle.focus();
  });
});
document.querySelector('.brand').addEventListener('click', (event) => {
  event.preventDefault(); searchInput.value = ''; loadWorks();
});
list.addEventListener('click', (event) => {
  const editionRow = event.target.closest('[data-edition-top-id]');
  if (editionRow) {
    openEditionTop(Number(editionRow.dataset.editionTopId));
    return;
  }
  const row = event.target.closest('[data-work-id]');
  if (row) openWork(Number(row.dataset.workId));
});
document.querySelector('#detail-content').addEventListener('click', async (event) => {
  const action = event.target.closest('[data-layer-action]');
  if (action) {
    await handleLayerAction(action);
    return;
  }
  const toggle = event.target.closest('[data-layer-toggle]');
  if (toggle) {
    const disclosure = toggle.closest('[data-layer-disclosure]');
    const content = disclosure?.querySelector(':scope > [data-layer-content]');
    if (!content) return;
    const expanded = content.hidden;
    content.hidden = !expanded;
    disclosure.classList.toggle('is-expanded', expanded);
    toggle.setAttribute('aria-expanded', String(expanded));
    return;
  }
  const copyRow = event.target.closest('[data-copy-id]');
  if (copyRow) openCopy(Number(copyRow.dataset.copyId));
});
async function deleteActiveWork() {
  if (!activeWork || !window.confirm(`確定刪除作品「${activeWork.work.title}」嗎？僅關聯此作品的版本會一併刪除；仍關聯其他作品的合刊版本與實物副本會保留。`)) return;
  try {
    await request(`/api/works/${activeWork.id}`, {method: 'DELETE'});
    detailDialog.close();
    activeWork = null;
    await loadWorks(searchInput.value);
    flash('作品已刪除；仍有其他作品關聯的合刊版本已保留。');
  } catch (error) {
    flash(error.message, 'error');
  }
}
document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => bookDialog.close()));
document.querySelectorAll('[data-detail-close]').forEach((button) => button.addEventListener('click', () => detailDialog.close()));
document.querySelectorAll('[data-copy-close]').forEach((button) => button.addEventListener('click', () => copyDialog.close()));
document.querySelectorAll('[data-tags-close]').forEach((button) => button.addEventListener('click', () => tagsDialog.close()));
document.querySelectorAll('[data-publishers-close]').forEach((button) => button.addEventListener('click', () => publishersDialog.close()));
document.querySelectorAll('[data-import-close]').forEach((button) => button.addEventListener('click', () => importDialog.close()));
document.querySelectorAll('[data-work-edit-close]').forEach((button) => button.addEventListener('click', () => workEditDialog.close()));
document.querySelectorAll('[data-edition-edit-close]').forEach((button) => button.addEventListener('click', () => editionEditDialog.close()));
document.querySelectorAll('[data-copy-edit-close]').forEach((button) => button.addEventListener('click', () => copyEditDialog.close()));
document.querySelectorAll('[data-volume-edit-close]').forEach((button) => button.addEventListener('click', () => volumeEditDialog.close()));
document.querySelector('#tag-tree').addEventListener('click', async (event) => {
  const toggle = event.target.closest('[data-tag-toggle]');
  if (toggle) {
    const node = toggle.closest('.tag-tree-node');
    const collapsed = node.classList.toggle('is-collapsed');
    toggle.setAttribute('aria-expanded', String(!collapsed));
    return;
  }
  const button = event.target.closest('[data-delete-tag]');
  if (!button) return;
  const tag = tags.find((item) => item.id === Number(button.dataset.deleteTag));
  if (!tag || !window.confirm(`確定刪除標籤「${tag.path}」及其所有下級標籤嗎？`)) return;
  try {
    const result = await request(`/api/tags/${tag.id}`, {method: 'DELETE'});
    selectedTagId = null;
    await loadTags(); await loadWorks(searchInput.value);
    flash(`已刪除 ${result.deleted_count} 個標籤。`);
  } catch (error) {
    flash(error.message, 'error');
  }
});
document.querySelector('#publisher-list').addEventListener('click', async (event) => {
  const toggle = event.target.closest('[data-publisher-toggle]');
  if (toggle) {
    const row = toggle.closest('[data-publisher-row]');
    const collapsed = row.classList.toggle('is-collapsed');
    toggle.setAttribute('aria-expanded', String(!collapsed));
    return;
  }
  const button = event.target.closest('[data-delete-publisher]');
  if (!button) return;
  const publisher = publishers.find((item) => item.id === Number(button.dataset.deletePublisher));
  if (!publisher || !window.confirm(`確定刪除出版社正規型「${publisher.canonical_name}」嗎？原始出版社名稱會保留。`)) return;
  try {
    await request(`/api/publishers/${publisher.id}`, {method: 'DELETE'});
    await loadPublishers(); await loadWorks(searchInput.value);
    flash('出版社正規型已刪除；出版物原始名稱仍保留。');
  } catch (error) {
    flash(error.message, 'error');
  }
});
document.querySelector('#tag-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const tagForm = event.currentTarget;
  const name = document.querySelector('#tag-name').value.trim();
  const parent = document.querySelector('#tag-parent').value;
  if (!name) return;
  try {
    await request('/api/tags', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name, parent_id: parent ? Number(parent) : null})
    });
    document.querySelector('#tag-name').value = '';
    clearFormError(tagForm);
    await loadTags();
  } catch (error) {
    showFormError(tagForm, error);
  }
});
document.querySelector('#tag-edit-id').addEventListener('change', fillTagEditForm);
document.querySelector('#tag-edit-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const tagEditForm = event.currentTarget;
  const tagId = Number(document.querySelector('#tag-edit-id').value);
  selectedTagId = tagId;
  const parent = document.querySelector('#tag-edit-parent').value;
  try {
    await request(`/api/tags/${tagId}`, {
      method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name: document.querySelector('#tag-edit-name').value.trim(), parent_id: parent ? Number(parent) : null})
    });
    await loadTags(); await loadWorks(searchInput.value);
    clearFormError(tagEditForm);
    flash('標籤已更新。');
  } catch (error) { showFormError(tagEditForm, error); }
});
document.querySelector('#publisher-normalize-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const normalizeForm = event.currentTarget;
  const canonicalInput = normalizeForm.querySelector('#publisher-canonical-name');
  const namesContainer = normalizeForm.querySelector('#publisher-existing-names');
  const canonicalName = canonicalInput.value.trim();
  const aliases = Array.from(
    namesContainer.querySelectorAll('input:checked')
  ).map((input) => input.value);
  if (!canonicalName) return;
  try {
    await request('/api/publishers/normalize', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({canonical_name: canonicalName, aliases})
    });
    clearFormError(normalizeForm);
    normalizeForm.reset();
    await loadPublishers(); await loadWorks(searchInput.value);
    flash('出版社正規名稱與既有名稱已關聯。');
  } catch (error) { showFormError(normalizeForm, error); }
});
document.querySelector('#work-edit-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const editForm = event.currentTarget;
  const tagInput = editForm.elements.namedItem('tag_names');
  if (!commitTagPickerInput(editForm.querySelector('[data-tag-picker]'))) return;
  const isNew = editingWorkId === null;
  try {
    activeWork = await request(isNew ? '/api/works' : `/api/works/${editingWorkId}`, {
      method: isNew ? 'POST' : 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        title: editForm.elements.namedItem('title').value.trim(),
        subtitle: editForm.elements.namedItem('subtitle').value.trim(),
        authors: editForm.elements.namedItem('authors').value.trim(),
        scripts: editForm.elements.namedItem('scripts').value.trim(),
        tag_ids: selectedValues(editForm.elements.namedItem('tag_ids')),
        tag_names: splitTerms(tagInput.value),
        edition_relations: workEditionRelations(
          editForm.querySelector('[data-work-edition-links]')
        )
      })
    });
    editingWorkId = activeWork.id;
    clearFormError(editForm);
    workEditDialog.close();
    await loadTags();
    await loadWorks(searchInput.value);
    activeTopEditionId = null;
    renderWorkDetail(activeWork);
    if (!detailDialog.open) detailDialog.showModal();
    flash(isNew ? '作品已建立並完成版本關聯。' : '作品資料與版本關聯已更新。');
  } catch (error) { showFormError(editForm, error); }
});
document.querySelector('#edition-edit-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const editForm = event.currentTarget;
  const get = (name) => editForm.elements.namedItem(name).value.trim();
  const year = get('publication_year');
  const otherTitles = titlePairValues(editForm.querySelector('[data-paired-titles]'));
  try {
    await request(`/api/editions/${activeEdition.id}`, {
      method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        title: get('title'), subtitle: get('subtitle'),
        work_relations: editionWorkRelations(editForm.querySelector('[data-edition-work-links]')),
        version: repeatableValue(editForm, 'version', true),
        series: get('series'),
        identifier: repeatableValue(editForm, 'identifier'), publisher: get('publisher'),
        publisher_id: activeEdition.edition.publisher_id, publisher_canonical: activeEdition.edition.publisher_canonical,
        publication_year: year || null,
        translator: get('translator'),
        responsibility: get('responsibility'),
        edition_scripts: get('edition_scripts'),
        translated_scripts: get('translated_scripts'),
        other_title: otherTitles.other_title, other_subtitle: otherTitles.other_subtitle,
        translated_title: get('translated_title'),
        translated_subtitle: get('translated_subtitle')
      })
    });
    clearFormError(editForm);
    activeWork = await request(`/api/works/${activeWork.id}`);
    editionEditDialog.close();
    await loadPublishers(); await loadWorks(searchInput.value);
    renderCurrentDetail();
    flash('版本資料已更新。');
  } catch (error) { showFormError(editForm, error); }
});
document.querySelector('#volume-edit-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const editForm = event.currentTarget;
  const payload = {...readVolume(editForm, ''), position: activeVolume?.position ?? null};
  try {
    if (activeVolume) {
      await requestJson(`/api/volumes/${activeVolume.id}`, {method: 'PUT'}, payload);
    } else {
      await requestJson(
        `/api/editions/${activeEdition.id}/volumes`, {method: 'POST'}, payload
      );
    }
    clearFormError(editForm);
    volumeEditDialog.close();
    await refreshActiveDetail();
    flash(activeVolume ? '冊資料已更新。' : '新冊已建立。');
  } catch (error) {
    showFormError(editForm, error);
  }
});

document.querySelector('#copy-edit-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const editForm = event.currentTarget;
  const get = (name) => editForm.elements.namedItem(name).value.trim();
  const payload = {
    volume_id: editingCopyVolumeId,
    acquisition_date: get('acquisition_date') || null,
    location: get('location'),
    reading_record: get('reading_record')
  };
  try {
    if (editingCopyId) {
      await requestJson(`/api/copies/${editingCopyId}`, {method: 'PUT'}, payload);
    } else {
      await requestJson(
        `/api/volumes/${editingCopyVolumeId}/copies`, {method: 'POST'}, payload
      );
    }
    clearFormError(editForm);
    copyEditDialog.close();
    if (copyDialog.open) copyDialog.close();
    await refreshActiveDetail();
    flash(editingCopyId ? '館藏資料已更新。' : '實物副本已新增。');
  } catch (error) {
    showFormError(editForm, error);
  }
});
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;
  const id = document.querySelector('#copy-id').value;
  const next = form.querySelector('#continue-button');
  const again = event.submitter === next;
  if (saveButton.disabled) return;
  saveButton.disabled = next.disabled = true;
  const rows = readVolumeRows();
  const isBatch = !id && rows.length > 1;
  let saved;
  try {
    const pending = pendingBatchField();
    if (pending) throw entryError('請先生成冊號並核對清單，或清空生成條件。', pending.name);
    const payload = formPayload();
    if (isBatch) {
      const {work, edition} = payload;
      saved = await requestJson('/api/books/batch', {method: 'POST'}, {
        work, edition, ...batchVolumeData(rows, payload)
      });
    } else {
      saved = await requestJson(id ? '/api/books/' + id : '/api/books', {
        method: id ? 'PUT' : 'POST'
      }, {...payload, ...volumeItem(rows[0], payload)});
    }
  } catch (error) {
    showFormError(form, error);
    return;
  } finally {
    saveButton.disabled = next.disabled = false;
  }
  const message = id ? '藏書資料已更新。' : isBatch
    ? '已在同一版本下新增 ' + saved.length + ' 冊。' : '實物副本已加入書架。';
  if (again && bookDialog.open) {
    openForm();
    form.querySelector('[role="status"]').textContent = message;
  } else {
    bookDialog.close();
    flash(message);
  }
  try {
    await Promise.all([loadTags(), loadPublishers(), loadWorks(searchInput.value)]);
  } catch (error) {
    flash('已保存，清單更新失敗。' + error.message, 'error');
  }
});

function renderImportPreview() {
  const preview = document.querySelector('#import-preview');
  document.querySelector('#import-summary').textContent =
    `共讀取 ${importRows.length} 行；系統會分別檢查作品、版本、冊與實物副本候選。`;
  preview.innerHTML = importRows.map((row, index) => {
    const book = row.book;
    const matches = row.matching_copies;
    const volumeMatches = row.matching_volumes ?? [];
    const editionMatches = row.matching_edition_copies ?? [];
    const volumes = [...new Set(editionMatches.map((match) =>
      [match.volume_number, match.volume_title].filter(Boolean).join(' · ') || '未標冊'
    ))];
    const matchText = matches.length
      ? `找到 ${matches.length} 個館藏欄位完全相同的實物副本`
      : volumeMatches.length
        ? '已識別為同一冊；可新增為另一實物副本'
        : editionMatches.length
          ? `已識別為同一版本；既有冊：${volumes.map(escapeHtml).join('; ')}`
          : '新增作品或版本';
    return `<div class="import-row">
      <label class="import-keep"><input type="checkbox" data-import-keep="${index}" checked> 保留</label>
      <div><strong>${bibliographicTitle(book.work.title, book.work.scripts)}</strong>
        <small>${book.work.authors ? bibliographicText(book.work.authors, book.work.scripts) : '—'} · ${shown(book.edition.version)} · 冊 ${book.volume.volume_title ? bibliographicText(book.volume.volume_title, book.edition.translated_scripts || book.edition.edition_scripts || book.work.scripts) : shown(book.volume.volume_number)}</small>
        <small>${matchText}</small></div>
      <label>實物副本處理
        <select data-import-action="${index}" ${matches.length ? '' : 'disabled'}>
          ${matches.map((match) => match.id
            ? `<option value="copy:${match.id}">覆蓋既有實物副本${match.location ? ` · ${escapeHtml(match.location)}` : ''}</option>`
            : `<option value="row:${match.row_number}">覆蓋本次 CSV 第 ${match.row_number} 行的實物副本</option>`
          ).join('')}
          <option value="import">${matches.length ? '仍新增為另一實物副本' : '新增實物副本'}</option>
        </select>
      </label>
    </div>`;
  }).join('') || '<div class="empty">CSV 沒有可導入的資料行。</div>';
  document.querySelector('#import-select-all').checked = true;
  document.querySelector('#import-select-all').indeterminate = false;
  document.querySelector('#import-confirm').disabled = importRows.length === 0;
}

document.querySelector('#import-select-all').addEventListener('change', (event) => {
  document.querySelectorAll('[data-import-keep]').forEach((checkbox) => {
    checkbox.checked = event.currentTarget.checked;
  });
});

document.querySelector('#import-preview').addEventListener('change', (event) => {
  if (!event.target.matches('[data-import-keep]')) return;
  const boxes = Array.from(document.querySelectorAll('[data-import-keep]'));
  const selected = boxes.filter((box) => box.checked).length;
  const selectAll = document.querySelector('#import-select-all');
  selectAll.checked = selected === boxes.length;
  selectAll.indeterminate = selected > 0 && selected < boxes.length;
});

csvFileInput.addEventListener('change', async () => {
  const file = csvFileInput.files?.[0];
  if (!file) return;
  importRows = [];
  document.querySelector('#import-summary').textContent = '正在分析 CSV……';
  document.querySelector('#import-preview').innerHTML = '';
  document.querySelector('#import-confirm').disabled = true;
  importDialog.showModal();
  try {
    const result = await request('/api/import/csv/preview', {
      method: 'POST', headers: {'Content-Type': 'text/csv; charset=utf-8'},
      body: await file.arrayBuffer()
    });
    importRows = result.rows;
    renderImportPreview();
  } catch (error) {
    document.querySelector('#import-summary').textContent = error.message;
  }
});

document.querySelector('#import-confirm').addEventListener('click', async () => {
  const button = document.querySelector('#import-confirm');
  button.disabled = true;
  try {
    const rows = importRows.map((row, index) => {
      const choice = document.querySelector(`[data-import-action="${index}"]`)?.value ?? 'import';
      const [kind, rawTarget] = choice.split(':');
      const book = structuredClone(row.book);
      return {
        row_number: row.row_number,
        book,
        csv_fields: row.csv_fields,
        action: kind === 'import' ? 'create' : 'replace',
        target_copy_id: kind === 'copy' ? Number(rawTarget) : null,
        target_row_number: kind === 'row' ? Number(rawTarget) : null
      };
    }).filter((_, index) => document.querySelector(`[data-import-keep="${index}"]`)?.checked);
    const result = await request('/api/import/csv', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({rows})
    });
    importDialog.close();
    await loadTags(); await loadPublishers(); await loadWorks(searchInput.value);
    flash(`已新增 ${result.imported} 冊，覆蓋 ${result.overwritten}  份實物副本。`);
  } catch (error) {
    document.querySelector('#import-summary').textContent = error.message;
    button.disabled = false;
  }
});

function addExportControls() {
  const controls = document.querySelector('.view-controls');
  const collapseControls = document.querySelector('#group-collapse-controls');
  for (const format of ['json', 'csv']) {
    const link = document.createElement('a');
    link.className = 'secondary export-link';
    link.href = `/api/export/${format}`;
    link.download = `book-catalog.${format}`;
    link.textContent = `導出 ${format.toUpperCase()}`;
    controls.insertBefore(link, collapseControls);
  }
}

function setupMobileActions() {
  const button = document.querySelector('#mobile-more-button');
  const menu = document.querySelector('#secondary-actions');
  const close = () => {
    menu.classList.remove('is-open');
    button.setAttribute('aria-expanded', 'false');
  };
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    const open = menu.classList.toggle('is-open');
    button.setAttribute('aria-expanded', String(open));
  });
  menu.addEventListener('click', (event) => {
    if (event.target.closest('button')) close();
  });
  document.addEventListener('click', (event) => {
    if (!menu.contains(event.target)) close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
}

form.elements.namedItem('work.authors').placeholder = '多項用半角分號 ; 分隔';
form.elements.namedItem('work.scripts').placeholder = '多項用半角分號 ; 分隔';
setupTagPickers();
installFormErrorHandling();
installIdentifierWarnings();
updateDisclosureCounts(form);
document.querySelectorAll('form').forEach((currentForm) => {
  const refreshDisclosures = () => updateDisclosureCounts(currentForm);
  currentForm.addEventListener('input', refreshDisclosures);
  currentForm.addEventListener('change', refreshDisclosures);
});
setupEditionWorkLinks();
setupWorkEditionLinks();
setupMobileActions();
addExportControls();
initializeSpecialTextRenderer();
const savedView = getPreference('view');
if (Array.from(viewSelect.options).some((option) => option.value === savedView)) {
  viewSelect.value = savedView;
}
const savedTopMode = getPreference('top-mode');
if (Array.from(topModeSelect.options).some((option) => option.value === savedTopMode)) {
  topModeSelect.value = savedTopMode;
}

Promise.all([loadTags(), loadPublishers()])
  .then(() => loadWorks())
  .catch((error) => flash(error.message, 'error'));
