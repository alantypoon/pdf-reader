import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const serverSource = await readFile(new URL('../server/index.js', import.meta.url), 'utf8');
const appSource = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');

function extractFunction(source, functionName) {
  const asyncStart = source.indexOf(`async function ${functionName}(`);
  const functionStart = source.indexOf(`function ${functionName}(`);
  const start = asyncStart !== -1 ? asyncStart : functionStart;
  const end = source.indexOf('\n}', start) + 2;
  assert.ok(start !== -1 && end > start, `${functionName} must be present`);
  return source.slice(start, end);
}

test('both BAFS textbook IDs share the BAFS past-paper root', () => {
  const mapSubject = vm.runInNewContext(
    `${extractFunction(serverSource, 'mapSubjectToPastPaperRoot')}\nmapSubjectToPastPaperRoot;`,
  );

  assert.equal(mapSubject('bafs-a-nss'), 'bafs');
  assert.equal(mapSubject('bafs-b-nss'), 'bafs');
});

test('year-paper types include the available split papers in stable order', async () => {
  const source = extractFunction(serverSource, 'listAvailablePastPaperYearTypes');
  const listAvailableTypes = vm.runInNewContext(
    `${source}\nlistAvailablePastPaperYearTypes;`,
    {
      fs: {
        readdir: async (directory) => (
          directory.endsWith('/pages')
            ? ['p1a-1.png', 'p2b-1.png']
            : ['p1a.pdf', 'p1b.pdf', 'p2a.pdf', 'p2b.pdf', 'ans.pdf', 'per.pdf', 'extra.pdf']
        ),
      },
      path: {
        resolve: (...parts) => parts.join('/'),
        join: (...parts) => parts.join('/'),
      },
    },
  );

  assert.deepEqual(
    [...await listAvailableTypes('/past-papers/bafs', '2025')],
    ['p1a', 'p1b', 'p2a', 'p2b', 'ans', 'per', 'extra'],
  );
  assert.match(appSource, /const typeOrder = \['p1', 'p1a', 'p1b', 'p2', 'p2a', 'p2b', 'ans', 'per'\]/);
  assert.match(appSource, /pastPaperYearAvailableTypes\.map\(\(type\) =>/);
  assert.match(appSource, /pastPaperPaperTypes\.map\(\(paperType\) =>/);
  assert.match(appSource, /paperType === '1' \? 'Compulsory' : 'Elective'/);
});
