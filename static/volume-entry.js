export function entryError(message, field, index) {
  return Object.assign(new Error(message), {field, index});
}

function slots(text) {
  return text.trim() ? text.split(/[;；、，]/).map(value => value.trim()) : [];
}

export function generateVolumes({start, end, numbers, titles}) {
  const custom = slots(numbers);
  if (custom.length && (start || end)) {
    throw entryError('請只使用範圍或自訂冊號其中一種。', 'batch.volume_numbers');
  }
  if (!custom.length) {
    const first = Number(start);
    const last = Number(end);
    if (!/^\d+$/.test(start) || !Number.isSafeInteger(first) || first < 1) {
      throw entryError('請填寫正整數起始冊號，或使用自訂冊號。', 'batch.start');
    }
    if (!/^\d+$/.test(end) || !Number.isSafeInteger(last) || last < first) {
      throw entryError('結束冊號不得早於起始冊號。', 'batch.end');
    }
    if (last - first >= 500) throw entryError('一次最多建立 500 冊。', 'batch.end');
    for (let n = first; n <= last; n++) custom.push(String(n));
  }
  if (custom.some(number => !number || number.length > 100)) {
    throw entryError('自訂冊號不得留空或超過 100 字。', 'batch.volume_numbers');
  }
  const names = slots(titles);
  if (names.length > custom.length || names.some(name => name.length > 500)) {
    throw entryError('冊名數量不可超過冊號數量，每個冊名最多 500 字。', 'batch.volume_titles');
  }
  return custom.map((number, i) => ({number, title: names[i] || ''}));
}

export function volumeItem(row, defaults) {
  return {
    volume: {
      ...defaults.volume, volume_number: row.number, volume_title: row.title, ...row.volume
    },
    copy: {...defaults.copy, ...row.copy}
  };
}

export function batchVolumeData(rows, defaults = {}) {
  if (rows.length > 500) throw entryError('一次最多建立 500 冊。', 'volume.volume_number', 500);
  const seen = new Set();
  for (const [index, {number, title}] of rows.entries()) {
    if (!number) throw entryError('批量建立時每行均須填寫冊號。', 'volume.volume_number', index);
    const key = JSON.stringify([number, title]).toUpperCase().toLowerCase();
    if (seen.has(key)) throw entryError('冊號與冊名均相同，請核對重複行。', 'volume.volume_number', index);
    seen.add(key);
  }
  return {items: rows.map(row => volumeItem(row, defaults))};
}
