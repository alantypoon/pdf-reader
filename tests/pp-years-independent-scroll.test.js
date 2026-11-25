import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const source = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');

test('PP-years extra panes keep their page state independent', () => {
  const start = source.indexOf('  const setPpYearPanePage = useCallback(');
  const end = source.indexOf('\n\n  const visibleLanguages', start);
  assert.ok(start !== -1 && end > start, 'PP-years page updater must be present');

  let pages = {};
  const setPpYearPanePages = (updater) => {
    pages = updater(pages);
  };
  const updatePage = vm.runInNewContext(`${source.slice(start, end)}\nsetPpYearPanePage;`, {
    useCallback: (callback) => callback,
    setPpYearPanePages,
  });

  updatePage('past-paper:ans', 4);
  updatePage('past-paper:per', 2);

  assert.deepEqual({ ...pages }, { 'past-paper:ans': 4, 'past-paper:per': 2 });
  const previous = pages;
  updatePage('past-paper:ans', 4);
  assert.equal(pages, previous);
  assert.deepEqual({ ...pages }, { 'past-paper:ans': 4, 'past-paper:per': 2 });
});

test('all PP-years paper layouts use independent page state and disable scroll sync', () => {
  assert.equal((source.match(/const isPpYearPane = materialMode === MATERIAL_PP_YEARS/g) || []).length, 3);
  assert.equal((source.match(/currentPage=\{paneCurrentPage\}/g) || []).length, 3);
  assert.equal((source.match(/onPageChange=\{onPanePageChange\}/g) || []).length, 3);
  assert.equal((source.match(/isPpYearPane \|\| pane\.extraType/g) || []).length, 6);
});
