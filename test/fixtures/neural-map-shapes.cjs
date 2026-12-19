const { app, BrowserWindow } = require('electron');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const scratch = process.env.HEXIGRID_MAP_FIXTURE;
if (!scratch) throw new Error('A disposable profile is required.');
app.setPath('userData', scratch);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');

function checkShapes() {
  const W=960, H=720;
  const camera = new Camera();
  camera.resize(W,H);
  const hull = () => {
    camera.update();
    return SPHFluid.buildConvexHull(TIGeometry.VERTS.map(v => camera.project(...v)).map(({sx:x,sy:y}) => ({x,y})));
  };
  const fluid = new SPHFluid();
  fluid.init(hull());
  const renderer = new SlimeRenderer(document.createElement('canvas'));
  renderer.resize(W,H);
  renderer.setNames('Map Owner','QA Agent');
  const names = renderer.shapeNames();
  if (names.length !== 72 || names.at(-1)!=='QA' || names.at(-2)!=='Map') throw Error('Missing named forms');
  const draw = () => {
    renderer.render(fluid,180,camera,hull());
    if (renderer.targetCache.size > 2 || renderer.projected.length !== 9600) throw Error('Unexpected geometry or cache size');
    const frame = renderer.ctx.getImageData(0,0,W,H).data;
    if (!frame.some(Boolean)) throw Error('Missing particles');
  };
  for (let i=0;i<names.length;i++) {
    renderer.selectShape(i);
    renderer.setTheme(i % 2 ? 'ember-dark' : 'aurora-light', !(i % 2));
    renderer.reducedMotion = Boolean(i % 2);
    renderer.transitionClock = 2;
    draw();
    renderer.transitionClock = 4;
    draw();
    const target=renderer.targetCache.get(i);
    if (renderer.targetCache.size !== 1 || target?.length !== 9600*3 || !target.every(Number.isFinite)) throw Error('Invalid '+names[i]);
    if (i >= 22 && !renderer.pictureShapes[i-22]?.points?.length) throw Error('Empty drawing '+names[i]);
  }
  renderer.setNames('','');
  if (renderer.shapeTo || renderer.shapeFrom || renderer.targetCache.size) throw Error('Retained old name');
  // Moving springs can cross a buffer boundary between consecutive frames.
  // Check reuse at identical bounds, then drive a real change of camera scale.
  camera.radius = camera._tRadius = 4;
  draw();
  const {layer,canvas}=renderer;
  const large=layer.image;
  layer.begin(canvas,layer.left+3,layer.top+3,layer.right-4,layer.bottom-4);
  if (large !== layer.image || large.data.some(Boolean)) throw Error('Buffer not reused and cleared at fixed bounds');
  camera.radius = camera._tRadius = 80;
  draw();
  if (large.data.length <= renderer.layer.image.data.length) throw Error('Zoom retained large buffer ' + large.data.length);
  renderer.render(null,180,camera);
  if (renderer.ctx.getImageData(0,0,W,H).data.some(Boolean)) throw Error('Stale drawing after reset');

  // Reconstruct every fractional offset in the mask with opaque dots.
  // Each pixel must match the original antialiased Canvas alpha exactly.
  for (let band=20;band<=128;band++) {
    layer.begin(canvas,3,3,76,76);
    layer.coverage(band);
    const reference=layer.tile.getImageData(0,0,80,80).data;
    for(let y=0;y<16;y++) for(let x=0;x<16;x++) {
      layer.dot(5*x+2+x/16,5*y+2+y/16,band/64,0xffffff,1);
    }
    for(let y=0;y<80;y++) for(let x=0;x<80;x++) {
      const alpha=layer.image.data[(y*layer.image.width+x)*4+3];
      if(alpha!==reference[(y*80+x)*4+3]) throw Error(`Particle coverage at band ${band}, pixel ${x},${y}`);
    }
  }

  // At phone scale each repeated type must still glow around its own center.
  camera.theta=0; camera.phi=Math.PI/2; camera.radius=24;
  camera.resize(393,541);
  const graph=new Renderer(document.createElement('canvas'),camera);
  graph.resize(393,541);
  const ns=new NodeSystem();
  for (const x of [-6,-2,2,6]) {
    const node=ns.makeNode('MEMORY','QA');
    Object.assign(node,{x,baseY:0,z:0,phase:0,op:1,spawnT:1});
  }
  graph.frame(ns,0,0,0);
  const density=graph.ctx.getTransform().a;
  const centers=[];
  for (const light of [false,true]) {
    document.documentElement.dataset.themeMode=light ? 'light' : 'dark';
    graph.setLightTheme(light);
    graph.ctx.clearRect(0,0,393,541);
    graph.drawNodes(ns,0,0,0);
    for(const point of graph.framePoints.values()) {
      const pixel=dy=>graph.ctx.getImageData(point.sx*density,(point.sy+dy)*density,1,1).data;
      if (!pixel(5)[3] || pixel(14)[3]) throw Error('Misplaced node glow');
      centers.push(pixel(0)[1]);
    }
    const transform=graph.ctx.getTransform();
    if(transform.e || transform.f) throw Error('Node glow moved subsequent drawing');
  }
  if (!(centers[0]>centers[4])) throw Error('Stale node color after a theme change');
  return 'All 70 shapes and both display names drawn with 9,600 cells. Checked transition, zoom, reset, all 109 radius bands and phone-scale glows.';
}

setTimeout(() => { console.error('Neural Map test timed out.'); app.exit(2); }, 30000);
app.whenReady().then(async () => {
  const window = new BrowserWindow({show:false, webPreferences:{offscreen:true,backgroundThrottling:false}});
  window.webContents.session.webRequest.onBeforeRequest((details, done) => done({cancel:/^(https?|wss?):/.test(details.url)}));
  await window.loadURL('data:text/html,<body></body>');
  const source = ['ti-geometry','camera','sph','particle-layer','slime-render','nodes','renderer']
    .map(name => readFileSync(path.join(__dirname,'../../public/neural-map-core/js',name+'.js'),'utf8')).join('\n');
  const result = await window.webContents.executeJavaScript(source +
    '\n;(() => {try {return (' + checkShapes.toString() + ')()} catch (error) {return {error:error.stack}}})()');
  if (result.error) throw new Error(result.error);
  console.log(result);
  console.log('Map process IDs', app.getAppMetrics().map(m => m.pid).join(' '));
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
