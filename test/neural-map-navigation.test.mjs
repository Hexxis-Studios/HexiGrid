import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const context = vm.createContext({ window: { innerWidth: 1200, innerHeight: 800 }, structuredClone });
for (const name of ['camera', 'nodes', 'renderer', 'ui', 'main']) {
  const code = await readFile(new URL(`../public/neural-map-core/js/${name}.js`, import.meta.url), 'utf8');
  const script = new vm.Script(code, { filename: name + '.js' });
  if (name !== 'main') script.runInContext(context);
}

function gestures(pointerType = 'touch') {
  const cam = vm.runInContext('new Camera()', context);
  const target = new EventTarget();
  const taps = [];
  cam.bindCanvas(target, e => taps.push([e.clientX, e.clientY]));
  function send(type, clientX, clientY, pointerId = 1) {
    target.dispatchEvent(Object.assign(new Event(type), { pointerType, pointerId, clientX, clientY, button: 0 }));
  }
  return { cam, target, taps, send };
}

test('a finger tap tolerates jitter, fires once and selects the nearest visible node', () => {
  const { cam, taps, send } = gestures();
  const { CX, CY } = cam;
  send('pointerdown', CX + 12, CY);
  send('pointermove', CX + 14, CY);
  send('pointerup', CX + 15, CY);
  for (const type of ['mousedown', 'mouseup', 'click']) send(type, CX + 15, CY);
  assert.deepEqual(taps, [[CX + 15, CY]]);
  assert.equal(cam._tTheta, cam.theta);

  const ns = vm.runInContext('new NodeSystem()', context);
  const center = { id: 'center', x: 0, baseY: 0, z: 0, dspd: 1, phase: 0, op: 1 };
  const underFinger = { ...center, id: 'underFinger', x: -1.2, z: -0.5 };
  ns.setSourceNodes([center, underFinger]);
  const hit = vm.runInContext('Renderer.prototype.hitTest', context).bind({ camera: cam });
  assert.ok(cam.project(underFinger.x, 0, underFinger.z).z > cam.project(0, 0, 0).z);
  assert.equal(hit(ns, 0, ...taps[0], true), underFinger);
  underFinger.op = 0;
  assert.equal(hit(ns, 0, ...taps[0], true), center);
  assert.equal(hit(ns, 0, ...taps[0]), null);
});

test('pinch zoom keeps orbit stable, then the remaining finger can drag without a tap', () => {
  const { cam, taps, send } = gestures();
  send('pointerdown', 100, 100);
  send('pointerdown', 200, 100, 2);
  send('pointermove', 300, 100, 2);
  assert.equal(cam._tRadius, cam.radius / 2);
  send('pointermove', 200, 100);
  assert.equal(cam._tRadius, cam.radius);
  assert.equal(cam._tTheta, cam.theta);
  send('pointerup', 300, 100, 2);
  send('pointermove', 220, 120);
  assert.equal(cam._tTheta, cam.theta - 20 * 0.007);
  assert.ok(cam._tPhi > cam.phi);
  send('pointerup', 220, 120);
  assert.equal(cam.drag, false);
  assert.deepEqual(taps, []);
});

test('cancel and lost capture stop pending taps and drags, including slow drags', () => {
  const { cam, taps, send } = gestures();
  for (const type of ['pointercancel', 'lostpointercapture']) {
    send('pointerdown', 30, 30);
    send(type, 30, 30);
    send('pointerup', 30, 30);
    assert.equal(cam.drag, false);
    send('pointerdown', 30, 30);
    send('pointermove', 50, 30);
    send(type, 50, 30);
    const stopped = cam._tTheta;
    send('pointermove', 70, 30);
    assert.equal(cam._tTheta, stopped);
  }
  const before = cam._tTheta;
  send('pointerdown', 30, 30);
  for (let x = 31; x <= 41; ++x) send('pointermove', x, 30);
  send('pointerup', 30, 30);
  assert.ok(cam._tTheta < before);
  assert.deepEqual(taps, []);
});

test('desktop pointer click, orbit and wheel zoom remain independent', () => {
  const { cam, target, taps, send } = gestures('mouse');
  send('pointerdown', 10, 40);
  send('pointerup', 10, 40);
  send('pointerdown', 10, 40);
  send('pointermove', 50, 80);
  send('pointerup', 50, 80);
  assert.deepEqual(taps, [[10, 40]]);
  assert.ok(cam._tTheta < cam.theta && cam._tPhi > cam.phi);
  target.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: -100 }));
  assert.equal(cam._tRadius, cam.radius - 4);
});

test('focus centers polar and off-axis nodes without unwinding previous orbits', () => {
  const cam = vm.runInContext('new Camera()', context);
  cam.theta = -51 * Math.PI;
  for (const [x, y, z] of [[0, 10, 0], [0, -10, 0], [1, 9, -1], [-1, 2, -3], [0, 0, 0]]) {
    cam.focusNode({ x, y, z });
    assert.ok(Math.abs(cam._tTheta - cam.theta) <= Math.PI + 1e-10);
    for (let i = 0; i < 200; ++i) cam.update();
    const p = cam.project(x, y, z);
    assert.ok(!p.behind && Math.hypot(p.sx - cam.CX, p.sy - cam.CY) < 1e-6);
  }
  cam.resetView();
  assert.ok(Math.abs(cam._tTheta - cam.theta) <= Math.PI);
  assert.ok(Math.abs(Math.cos(cam._tTheta) - Math.cos(0.5)) < 1e-10);
});

test('search prioritizes exact names and connections retain late and reverse links', () => {
  const ns = vm.runInContext('new NodeSystem()', context);
  const records = Array.from({ length: 68 }, (_, i) => ({
    id: String(i), type: 'MEMORY', ti: { label: 'Memory' }, label: i === 67 ? 'Trip' : 'Trip ' + i,
    hexigridSource: { kind: 'fact', id: String(i), anchor: i === 0 }
  }));
  records[1].hexigridSource.relatedTo = records.slice(2).map(n => ({
    kind: 'fact', id: n.id, type: 'SUPERSEDES'
  }));
  ns.setSourceNodes(records);
  const matches = ns.searchNodes(' TRIP ', 'MEMORY');
  assert.equal(matches.length, 68);
  assert.equal(matches[0], records[67]);
  assert.equal(ns.connectionsFor(records[1]).length, 67);
  assert.equal(ns.connectionsFor(records[67])[0].relationship, 'superseded by');
});
