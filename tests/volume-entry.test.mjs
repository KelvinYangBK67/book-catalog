import test from 'node:test';
import assert from 'node:assert/strict';
import {generateVolumes, batchVolumeData} from '../static/volume-entry.js';

function generate(options) {
  return generateVolumes({start: '', end: '', numbers: '', titles: '', ...options});
}

const pairs = rows => batchVolumeData(rows).items.map(({volume}) => [volume.volume_number, volume.volume_title]);

test('per-row data overrides shared defaults without changing other rows', () => {
  const defaults = {volume: {version: '2', responsibility: '合校'}, copy: {location: '北架'}};
  const rows = generate({numbers: '甲;乙'});
  rows[0].volume = {version: '3', identifier: 'ID1', publication_year: '1980'};
  rows[1].copy = {location: '南架'};
  const {items} = batchVolumeData(rows, defaults);
  assert.deepEqual(items[0].volume, {
    volume_number: '甲', volume_title: '', version: '3', identifier: 'ID1',
    responsibility: '合校', publication_year: '1980'
  });
  assert.equal(items[1].volume.version, '2');
  assert.equal(items[1].volume.identifier, undefined);
  assert.deepEqual(items.map(item => item.copy.location), ['北架', '南架']);
  assert.equal(defaults.copy.location, '北架');
});

test('range and custom numbers both preserve empty title slots and edited rows', () => {
  for (const source of [{start: '3', end: '6'}, {numbers: '3; 4; 5; 6'}]) {
    const rows = generate({...source, titles: '上; ; 下'});
    assert.deepEqual(pairs(rows), [['3', '上'], ['4', ''], ['5', '下'], ['6', '']]);
    rows[1].title = '中';
    rows.splice(3, 1);
    rows.push({number: '補', title: '附錄'});
    assert.deepEqual(pairs(rows), [['3', '上'], ['4', '中'], ['5', '下'], ['補', '附錄']]);
  }
});

test('reject surplus titles, ambiguous sources and empty custom numbers', () => {
  for (const source of [{start: '1', end: '2'}, {numbers: '甲; 乙'}]) {
    assert.throws(() => generate({...source, titles: 'a;b;c'}), {field: 'batch.volume_titles'});
  }
  for (const options of [{numbers: '1;;2'}, {numbers: '1', start: '1'}, {numbers: '1', end: '2'}]) {
    assert.throws(() => generate(options), {field: 'batch.volume_numbers'});
  }
});

test('range bounds and combined list limit', () => {
  const rows = generate({start: '1', end: '500'});
  assert.equal(rows.length, 500);
  assert.throws(() => batchVolumeData([...rows, {number: '501', title: ''}]), {index: 500});
  for (const [start, end] of [['1','501'], ['0','2'], ['2','1'], ['1.5','2'], ['1',''], ['1','9007199254740992']]) {
    assert.throws(() => generate({start, end}));
  }
});

test('reject blank and duplicate rows without shifting later titles', () => {
  const rows = generate({numbers: 'A; a', titles: '正編; 補編'});
  assert.equal(batchVolumeData(rows).items.length, 2);
  rows[1].title = '正編';
  assert.throws(() => batchVolumeData(rows), {index: 1, field: 'volume.volume_number'});
  rows[1].number = '';
  assert.throws(() => batchVolumeData(rows), {index: 1, field: 'volume.volume_number'});
});
