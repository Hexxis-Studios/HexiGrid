import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { DOMParser } from '@xmldom/xmldom';

const viewer = await readFile(new URL('../public/dimensions-ui.js', import.meta.url), 'utf8');
new vm.Script(viewer);
const { folderControls, folderNavigation, reconcileFolder } = vm.runInNewContext(
  viewer.slice(viewer.indexOf('function* folderControls'), viewer.indexOf("tree.addEventListener('keydown'")) +
  viewer.slice(viewer.indexOf('function reconcileFolder'), viewer.indexOf('function updateFolder')) +
  '\n({ folderControls, folderNavigation, reconcileFolder })');

function folders() {
  const doc = new DOMParser().parseFromString(`<nav><details id="a" open="">
    <summary id="art">Art</summary>
    <div><button id="preview">Open preview</button>
      <div><a id="source" href="https://example.org">Source</a><a id="file" href="/file">Data</a></div>
      <details id="b"><summary id="books">Books</summary><div><button id="read">Open files</button></div></details>
    </div>
  </details><details id="c"><summary id="city">City</summary><div><button id="map">Map</button></div></details></nav>`, 'application/xml');
  const root = doc.documentElement;
  const byId = id => doc.getElementById(id);
  const order = () => Array.from(folderControls(root), node => node.getAttribute('id'));
  const move = (id, key) => folderNavigation(root, byId(id), key).getAttribute('id');
  return { doc, root, byId, order, move };
}

test('Dimension keyboard navigation includes links, skips collapsed descendants and stops at both ends', () => {
  const { move, order } = folders();
  assert.deepEqual(order(), ['art', 'preview', 'source', 'file', 'books', 'city']);
  assert.equal(move('art', 'ArrowUp'), 'art');
  assert.equal(move('art', 'ArrowDown'), 'preview');
  assert.equal(move('preview', 'ArrowDown'), 'source');
  assert.equal(move('books', 'ArrowUp'), 'file');
  assert.equal(move('books', 'ArrowDown'), 'city');
  assert.equal(move('city', 'ArrowDown'), 'city');
  assert.equal(move('city', 'Home'), 'art');
  assert.equal(move('source', 'End'), 'city');
});

test('Dimension Left and Right open, enter, return to and collapse only the intended folder', () => {
  const { byId, move, order } = folders();
  assert.equal(move('art', 'ArrowRight'), 'preview');
  assert.equal(move('file', 'ArrowLeft'), 'art');
  assert.equal(move('books', 'ArrowLeft'), 'art');
  assert.equal(move('books', 'ArrowRight'), 'books');
  assert.equal(byId('b').hasAttribute('open'), true);
  assert.equal(move('books', 'ArrowRight'), 'read');
  assert.equal(move('read', 'ArrowRight'), 'read');
  assert.equal(move('read', 'ArrowLeft'), 'books');
  assert.equal(move('art', 'ArrowLeft'), 'art');
  assert.deepEqual(order(), ['art', 'city']);
  assert.equal(byId('b').hasAttribute('open'), true);
  assert.equal(move('art', 'ArrowRight'), 'art');
  assert.equal(move('read', 'ArrowUp'), 'books');
  assert.equal(move('books', 'ArrowLeft'), 'books');
  assert.equal(byId('b').hasAttribute('open'), false);
  assert.equal(byId('a').hasAttribute('open'), true);
});

test('Dimension refresh preserves surviving nodes and open descendants across adds, moves and removals', () => {
  const { doc, root, byId, move, order } = folders();
  move('books', 'ArrowRight');
  const read = byId('read');
  const art = byId('a');
  const city = byId('c');
  const added = doc.createElement('details');
  const title = doc.createElement('summary');
  title.setAttribute('id', 'design');
  added.appendChild(title);
  reconcileFolder(root, [added, city, art], read);
  assert.deepEqual(order(), ['design', 'city', 'art', 'preview', 'source', 'file', 'books', 'read']);
  assert.equal(byId('read'), read);
  assert.equal(byId('a'), art);
  reconcileFolder(root, [city, art, added], read);
  assert.deepEqual(order(), ['city', 'art', 'preview', 'source', 'file', 'books', 'read', 'design']);
  reconcileFolder(root, [art, added], read);
  assert.deepEqual(order(), ['art', 'preview', 'source', 'file', 'books', 'read', 'design']);
  assert.equal(byId('read'), read);
  reconcileFolder(root, [added], read);
  assert.deepEqual(order(), ['design']);
  assert.equal(art.parentNode, null);
});

test('An empty expanded folder keeps keyboard focus on its summary while adjacent projects stay reachable', () => {
  const { doc, byId, move, order } = folders();
  const details = byId('b');
  const contents = details.lastChild;
  const feedback = doc.createElement('p');
  feedback.appendChild(doc.createTextNode('No preview or subfolders here.'));
  reconcileFolder(contents, [feedback], null);
  assert.equal(move('books', 'ArrowRight'), 'books');
  assert.equal(move('books', 'ArrowRight'), 'books');
  assert.equal(move('books', 'ArrowDown'), 'city');
  assert.deepEqual(order(), ['art', 'preview', 'source', 'file', 'books', 'city']);
  const launch = doc.createElement('button');
  launch.setAttribute('id', 'added');
  reconcileFolder(contents, [launch], byId('books'));
  assert.equal(move('books', 'ArrowRight'), 'added');
  assert.equal(move('added', 'ArrowLeft'), 'books');
});
