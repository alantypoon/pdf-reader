import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const source = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
const paneSource = await readFile(new URL('../src/PdfPane.jsx', import.meta.url), 'utf8');
const styles = await readFile(new URL('../src/styles.css', import.meta.url), 'utf8');

test('PP-years panes keep their page state independent', () => {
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

  updatePage('past-paper:p1', 4);
  updatePage('past-paper:p2', 2);
  updatePage('past-paper:ans', 6);

  assert.deepEqual({ ...pages }, {
    'past-paper:p1': 4,
    'past-paper:p2': 2,
    'past-paper:ans': 6,
  });
  const previous = pages;
  updatePage('past-paper:p1', 4);
  assert.equal(pages, previous);
  assert.deepEqual({ ...pages }, {
    'past-paper:p1': 4,
    'past-paper:p2': 2,
    'past-paper:ans': 6,
  });
});

test('all PP-years paper layouts use independent page state and disable scroll sync', () => {
  assert.equal((source.match(/const isPpYearPane = materialMode === MATERIAL_PP_YEARS/g) || []).length, 3);
  assert.equal((source.match(/currentPage=\{paneCurrentPage\}/g) || []).length, 3);
  assert.equal((source.match(/onPageChange=\{onPanePageChange\}/g) || []).length, 3);
  assert.equal((source.match(/isPpYearPane \|\| pane\.extraType/g) || []).length, 6);
});

test('PP-year type toggles are independent and allow every type to be disabled', () => {
  assert.match(source, /const isActive = ppYearVisibleTypes\.includes\(type\)/);
  assert.match(source, /setPpYearVisibleTypes\(\(current\) => togglePpYearType\(current, type\)\)/);
  const start = source.indexOf('function togglePpYearType(');
  const end = source.indexOf('\n}', start) + 2;
  assert.ok(start !== -1 && end > start, 'PP-year type toggle helper must be present');
  const toggleType = vm.runInNewContext(`${source.slice(start, end)}\ntogglePpYearType;`);

  let visibleTypes = ['p1'];
  visibleTypes = toggleType(visibleTypes, 'p2');
  visibleTypes = toggleType(visibleTypes, 'ans');
  visibleTypes = toggleType(visibleTypes, 'p1');
  assert.deepEqual([...visibleTypes], ['p2', 'ans']);

  visibleTypes = toggleType(visibleTypes, 'p2');
  visibleTypes = toggleType(visibleTypes, 'ans');
  assert.deepEqual([...visibleTypes], []);
});

test('PP-year panes use independent persisted scroll keys', () => {
  assert.equal((source.match(/className=\{isPpYearPane \? 'pp-year-pane'/g) || []).length, 3);
  assert.match(styles, /\.book-stage \.pp-year-pane > \.pdf-pane/);
  const start = paneSource.indexOf('function getScrollCacheKey(source)');
  const end = paneSource.indexOf('\n}\n\n/**\n * Reliably', start) + 2;
  assert.ok(start !== -1 && end > start, 'scroll cache key helper must be present');
  const getScrollCacheKey = vm.runInNewContext(`${paneSource.slice(start, end)}\ngetScrollCacheKey;`);

  const keys = ['p1', 'p2', 'ans'].map((type) => (
    getScrollCacheKey(`img:chemistry:2025:1:past-paper:${type}`)
  ));
  assert.deepEqual(keys, [
    'scroll-chemistry-2025-1-past-paper-p1',
    'scroll-chemistry-2025-1-past-paper-p2',
    'scroll-chemistry-2025-1-past-paper-ans',
  ]);
});

test('textbook editions sync while past-paper panes remain independent', () => {
  assert.equal((source.match(/getScrollTargetsForElement\(stage, (?:m\.target|touchScrollTarget), getBucketForElement\)/g) || []).length, 4);
  const start = source.indexOf('function getScrollTargetsForElement(');
  const end = source.indexOf('\n}', start) + 2;
  assert.ok(start !== -1 && end > start, 'scroll target helper must be present');
  const getScrollTargets = vm.runInNewContext(`${source.slice(start, end)}\ngetScrollTargetsForElement;`);

  const makeTarget = (name, bucket, paneClass = '') => ({
    name,
    bucket,
    closest: (selector) => (selector === '.pp-year-pane' && paneClass === 'pp-year-pane' ? {} : null),
  });
  const englishStudent = makeTarget('english-student', 'textbook');
  const chineseStudent = makeTarget('chinese-student', 'textbook');
  const englishTeacher = makeTarget('english-teacher', 'textbook');
  const chineseTeacher = makeTarget('chinese-teacher', 'textbook');
  const pastPaper = makeTarget('past-paper', 'past-paper');
  const myPaper = makeTarget('my-paper', 'my-paper');
  const yearlyPastPaper = makeTarget('yearly-past-paper', 'past-paper', 'pp-year-pane');
  const stage = {
    querySelectorAll: () => [
      englishStudent,
      chineseStudent,
      englishTeacher,
      chineseTeacher,
      pastPaper,
      myPaper,
      yearlyPastPaper,
    ],
  };
  const getBucket = (element) => element.bucket;

  assert.deepEqual(
    [...getScrollTargets(stage, englishStudent, getBucket)],
    [englishStudent, chineseStudent, englishTeacher, chineseTeacher],
  );
  assert.deepEqual([...getScrollTargets(stage, pastPaper, getBucket)], [pastPaper]);
  assert.deepEqual([...getScrollTargets(stage, myPaper, getBucket)], [myPaper]);
  assert.deepEqual([...getScrollTargets(stage, yearlyPastPaper, getBucket)], [yearlyPastPaper]);
});

test('wheel and gesture end deltas use the shared scroll target selection', () => {
  assert.equal((source.match(/getScrollTargetsForElement\(stage, scrollTarget, getBucketForElement\)/g) || []).length, 1);
  assert.equal((source.match(/getScrollTargetsForElement\(stage, touchScrollTarget, getBucketForElement\)/g) || []).length, 3);
});
