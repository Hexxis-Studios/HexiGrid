// Stylized constellation diagrams, normalized to the picture canvas.
const NEURAL_CONSTELLATIONS = [
  ['Aries',[[25,100],[55,82],[83,65],[120,51]]],
  ['Taurus',[[20,45],[53,70],[76,96],[102,69],[139,40],[110,93],[131,118]]],
  ['Gemini',[[37,23],[40,52],[48,83],[37,127],[73,82],[94,25],[102,57],[105,89],[125,132],[73,82]]],
  ['Cancer',[[25,42],[65,69],[90,78],[130,40],[90,78],[118,125]]],
  ['Leo',[[25,66],[46,45],[70,36],[91,54],[77,76],[60,85],[89,111],[129,105],[110,69],[77,76]]],
  ['Virgo',[[20,50],[48,68],[75,55],[100,37],[75,55],[90,87],[120,110],[90,87],[56,116],[48,68]]],
  ['Libra',[[25,100],[57,52],[108,52],[135,100],[25,100],[108,52]]],
  ['Scorpius',[[25,30],[46,45],[64,65],[80,82],[89,108],[105,126],[125,120],[135,105]]],
  ['Sagittarius',[[22,79],[50,51],[86,52],[108,79],[82,113],[50,111],[50,51],[108,79],[136,57]]],
  ['Capricornus',[[20,45],[46,64],[66,110],[105,120],[137,55],[96,70],[46,64],[105,120]]],
  ['Aquarius',[[20,55],[46,67],[71,51],[92,70],[118,62],[138,87],[118,62],[106,108],[81,124]]],
  ['Pisces',[[20,44],[38,35],[49,49],[39,63],[20,44],[69,83],[96,105],[127,95],[139,110],[123,124],[105,118],[96,105]]]
];
const NEURAL_SKY_SHAPES = ['Milky Way','Solar system','Comet','Crescent moon','Black hole','Supernova'];
// Parchment keeps its existing rainbow; the other themes use coordinated accents.
const NEURAL_PARTICLE_PALETTES = {
  'system-dark':[205,225,255,175,325,45],
  'system-light':[210,240,275,185,345,35],
  'aurora-dark':[170,190,225,260,295,335],
  'ember-dark':[8,20,32,43,52,345],
  'sakura-light':[320,335,350,280,295,15],
  'moss-light':[95,125,150,170,185,45],
  'storybook-light':[24,35,45,355,145,195],
  'christmas-dark':[155,165,42,52,354,8]
};
// Generate only the shapes in the current transition. Positions use doubles
// to preserve the exact spring targets and depth ordering at every zoom.
const NEURAL_CELL_SHAPES = ['Cells','Disc','Column','Ring','Twin clusters','Star cloud','Wave','Double helix','Globe','Hourglass',
  'Cube','Sphere','Orbit','Loop','Figure eight','Cone','Cylinder','Spiral','Twin rings','Orbit wave','Flower','Vortex'];
function cellShapePoint(index,cell,i) {
  const {x,y,z:depth,angle,latitude:z}=cell;
  const sample = seed => { const n = Math.sin((i + 1) * seed) * 43758.5453; return n - Math.floor(n); };
  const strand=i%2 ? 1 : -1;
  const height=cell.height, u=cell.u, turn=u*Math.PI*2;
  switch (index) {
    case 0: return [x,y,depth];
    case 1: return [x*1.12,y*0.56,depth*1.12];
    case 2: return [x*0.72,y*1.18,depth*0.72];
    case 3: {
      const tubeAngle=sample(52.17)*Math.PI*2, tube=Math.sqrt(sample(91.71))*0.28;
      const torusRadius=0.67+tube*Math.cos(tubeAngle);
      return [torusRadius*Math.cos(angle),tube*Math.sin(tubeAngle),torusRadius*Math.sin(angle)];
    }
    case 4: return [x*0.55+strand*0.38,y*0.83,depth*0.78];
    case 5: {
      const star=0.72+0.26*Math.cos(5*angle);
      return [x*star,y*star,depth*0.7];
    }
    case 6: return [x*1.05,0.24*Math.sin(x*4+depth*2)+y*0.22,depth*1.05];
    case 7: {
      const helixAngle=height*4.5+strand*Math.PI/2;
      return [0.55*Math.cos(helixAngle)+x*0.19,height*0.95,0.55*Math.sin(helixAngle)+depth*0.19];
    }
    case 8: return [Math.cos(angle)*Math.sqrt(1-z*z)*0.86,z*0.86,Math.sin(angle)*Math.sqrt(1-z*z)*0.86];
    case 9: {
      const hourglass=(0.18+0.68*Math.abs(height))*Math.sqrt(sample(21.81));
      return [hourglass*Math.cos(angle),height*0.95,hourglass*Math.sin(angle)];
    }
    case 10: {
      const edge=(u*12)|0, p=sample(27.19)*2-1;
      const cube=edge<4 ? [p,edge&1?0.8:-0.8,edge&2?0.8:-0.8]
        : edge<8 ? [edge&1?0.8:-0.8,p,edge&2?0.8:-0.8] : [edge&1?0.8:-0.8,edge&2?0.8:-0.8,p];
      return cube;
    }
    case 11: {
      const sphereRadius=0.83, sphereRing=Math.sqrt(1-z*z)*sphereRadius;
      return [sphereRing*Math.cos(angle),z*sphereRadius,sphereRing*Math.sin(angle)];
    }
    case 12: return [(0.68+0.18*Math.cos(turn*3))*Math.cos(turn),0.18*Math.sin(turn*3),(0.68+0.18*Math.cos(turn*3))*Math.sin(turn)];
    case 13: return [0.85*Math.cos(turn),0.85*Math.sin(turn)*Math.cos(u*Math.PI*4),0.85*Math.sin(turn)*Math.sin(u*Math.PI*4)];
    case 14: return [0.7*Math.sin(turn),0.7*Math.sin(turn)*Math.cos(turn),0.7*Math.cos(turn)];
    case 15: return [0.7*Math.cos(turn)*(1-u),1.6*u-0.8,0.7*Math.sin(turn)*(1-u)];
    case 16: return [0.62*Math.cos(turn),height*0.8,0.62*Math.sin(turn)];
    case 17: return [(0.4+0.35*u)*Math.cos(turn*3),1.6*u-0.8,(0.4+0.35*u)*Math.sin(turn*3)];
    case 18: return [strand*0.46+0.32*Math.cos(turn),0.32*Math.sin(turn),height*0.55];
    case 19: return [0.72*Math.cos(turn),0.22*Math.sin(turn*3),0.72*Math.sin(turn)];
    case 20: {
      const w=sample(41.77);
      return [0.8*Math.cos(turn)*(0.5+0.5*w),0.8*Math.sin(turn)*(0.5+0.5*w),0.35*Math.sin(turn*5)];
    }
    case 21: return [(0.22+0.58*u)*Math.cos(turn*4),0.6*Math.sin(turn*2), (0.22+0.58*u)*Math.sin(turn*4)];
  }
}
// A living cluster of small cells, projected through the same camera as the map.
class SlimeRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.projected = [];
    this.visible = [];
    this.depthOffsets = new Uint32Array(4096);
    this.layer = new ParticleLayer();
    this.targetCache = new Map();
    const count = 9600;
    this.cells = Array.from({length:count}, (_,i) => {
      const sample = seed => { const n = Math.sin((i + 1) * seed) * 43758.5453; return n - Math.floor(n); };
      const z = 1 - 2 * sample(12.9898);
      const angle = sample(78.233) * Math.PI * 2;
      const shell = Math.cbrt(sample(39.346));
      const ring = Math.sqrt(1-z*z) * shell;
      const x=Math.cos(angle)*ring, y=Math.sin(angle)*ring, depth=z*shell;
      return { x, y, z:depth, angle, latitude:z, height:sample(64.11)*2-1, u:sample(102.31),
        phase:i*1.731, size:0.65+(i%7)*0.09, position:null, velocity:[0,0,0], projection:{}, paletteIndex:i%6,
        colorWave:Math.sin(i*1.731), lightWave:Math.sin(i*1.731*0.7) };
    });
    this.ownerName=''; this.agentName=''; this.pictureShapes=[]; this.theme='aurora-light'; this.lightTheme=true;
    this.buildPictureShapes();
    this.shapeFrom=0; this.shapeTo=0; this.shapeClock=0; this.transitionClock=4; this.lastFrame=null; this.automatic=true;
  }
  shapeNames() {
    return [...NEURAL_CELL_SHAPES,
      'Anatomical heart','Brain','Light bulb','Key','Star','Rocket','Sparkle','Saturn',
      'Gem','Eye','Balloon','Wire cube','Map pin','Infinity','Droplet','Heartbeat','Starburst','Diamond',
      'Molecule','DNA','Pencil','Mona Lisa','Starry Night','Butterfly','Cat','Music note',
      'Mushroom','Tree','Telescope','Artist palette',
      ...NEURAL_CONSTELLATIONS.map(([name])=>name), ...NEURAL_SKY_SHAPES,
      ...[this.ownerName,this.agentName].filter(Boolean)];
  }
  selectShape(index) {
    const count=NEURAL_CELL_SHAPES.length+this.pictureShapes.length;
    if(!Number.isInteger(index)||index<0||index>=count) return;
    this.shapeFrom=this.shapeTo; this.shapeTo=index; this.transitionClock=0; this.shapeClock=0; this.automatic=false;
  }
  setNames(owner,agent) {
    const first=value => String(value || '').trim().split(/\s+/u)[0].slice(0,20);
    const nextOwner=first(owner), nextAgent=first(agent);
    if (this.ownerName===nextOwner && this.agentName===nextAgent) return;
    this.ownerName=nextOwner; this.agentName=nextAgent;
    this.buildPictureShapes();
    const count=NEURAL_CELL_SHAPES.length+this.pictureShapes.length;
    if(this.shapeFrom>=count) this.shapeFrom=0;
    if(this.shapeTo>=count) this.shapeTo=0;
  }
  buildPictureShapes() {
    const canvas=document.createElement('canvas'); canvas.width=160; canvas.height=160;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    const pictures=[
      // Anatomical heart: asymmetric body, branching vessels and internal chambers.
      c=>{c.lineWidth=8;c.lineCap='round';c.lineJoin='round';
        c.stroke(new Path2D('M73 58 C47 45 32 67 38 95 C43 118 59 133 71 144 C83 132 108 120 119 96 C131 70 117 53 98 57 C89 49 80 50 73 58 Z M72 60 C64 78 63 98 72 119 M97 58 C101 78 91 94 80 109 M74 56 L72 31 Q71 20 82 20 Q92 20 92 31 L92 54 M83 21 L83 9 M71 34 L59 24 L55 10 M98 57 L109 38 L124 35 M101 73 L119 66 L130 54 M55 70 L39 59 L30 59'));
      },
      c=>{c.lineWidth=7;c.lineCap='round';c.stroke(new Path2D('M79 34 C66 19 48 30 48 41 C30 40 23 58 31 70 C20 85 30 102 43 104 C43 124 62 132 79 119 C96 132 115 124 115 104 C128 102 138 85 127 70 C135 58 128 40 110 41 C110 30 92 19 79 34 M79 34 L79 119 M49 45 Q65 42 68 57 M39 74 Q57 62 65 80 M44 103 Q58 87 71 101 M109 45 Q93 42 90 57 M119 74 Q101 62 93 80 M114 103 Q100 87 87 101'))},
      c=>{c.lineWidth=8;c.lineCap='round';c.stroke(new Path2D('M54 105 Q54 95 43 83 C24 61 40 27 80 27 C120 27 136 61 117 83 Q106 95 106 105 Z M56 116 L104 116 M62 128 L98 128 M70 139 L90 139 M60 69 L74 84 L80 69 L86 84 L100 69'))},
      c=>{c.lineWidth=10;c.lineCap='round';c.stroke(new Path2D('M65 68 A25 25 0 1 1 35 43 A25 25 0 0 1 65 68 M58 64 L125 131 M93 99 L108 84 M108 114 L122 100'))},
      c=>{c.lineWidth=7;c.lineJoin='round';c.stroke(new Path2D('M80 13 L96 58 L144 58 L105 87 L120 135 L80 106 L40 135 L55 87 L16 58 L64 58 Z'))},
      c=>{c.lineWidth=8;c.lineCap='round';c.stroke(new Path2D('M80 20 C48 20 36 46 43 75 C47 92 59 112 80 140 C101 112 113 92 117 75 C124 46 112 20 80 20 Z M80 43 A16 16 0 1 1 79.9 43 M50 104 L29 116 L43 83 M110 104 L131 116 L117 83'))},
      c=>{c.lineWidth=7;c.stroke(new Path2D('M80 18 L93 59 L135 46 L102 76 L135 108 L93 95 L80 140 L67 95 L25 108 L58 76 L25 46 L67 59 Z'))},
      c=>{c.lineWidth=7;c.stroke(new Path2D('M29 80 C29 48 51 30 80 30 C109 30 131 48 131 80 C131 112 109 130 80 130 C51 130 29 112 29 80 Z M22 78 C45 59 111 59 138 78 C111 98 45 98 22 78 Z'))},
      c=>{c.lineWidth=5;c.stroke(new Path2D('M80 15 L138 55 L118 127 L42 127 L22 55 Z M80 15 L80 92 M22 55 L80 92 L138 55 M42 127 L80 92 L118 127'))},
      c=>{c.lineWidth=6;c.stroke(new Path2D('M20 80 C38 30 122 30 140 80 C122 130 38 130 20 80 Z M80 48 A32 32 0 1 1 79.9 48 M80 65 A15 15 0 1 1 79.9 65'))},
      c=>{c.lineWidth=6;c.stroke(new Path2D('M80 16 C40 18 29 48 43 73 C51 88 66 100 80 108 C94 100 109 88 117 73 C131 48 120 18 80 16 Z M80 108 L80 144 M62 120 L98 120 M68 132 L92 132'))},
      c=>{c.lineWidth=6;c.stroke(new Path2D('M80 14 L132 43 L132 105 L80 138 L28 105 L28 43 Z M28 43 L80 73 L132 43 M80 73 L80 138 M80 14 L80 73'))},
      c=>{c.lineWidth=6;c.stroke(new Path2D('M80 20 C43 20 29 56 45 82 C57 103 70 118 80 139 C90 118 103 103 115 82 C131 56 117 20 80 20 Z M80 40 C57 40 55 71 80 82 C105 71 103 40 80 40 Z'))},
      c=>{c.lineWidth=6;c.stroke(new Path2D('M20 80 Q42 34 80 80 Q118 126 140 80 Q118 34 80 80 Q42 126 20 80 Z'))},
      c=>{c.lineWidth=6;c.stroke(new Path2D('M80 18 C107 18 125 40 125 66 C125 98 100 119 80 141 C60 119 35 98 35 66 C35 40 53 18 80 18 Z M58 66 A22 22 0 1 1 102 66 A22 22 0 1 1 58 66'))},
      c=>{c.lineWidth=6;c.stroke(new Path2D('M18 87 L53 87 L64 57 L78 116 L91 43 L103 87 L142 87'))},
      c=>{c.lineWidth=6;c.stroke(new Path2D('M80 17 L96 61 L142 62 L106 90 L120 136 L80 110 L40 136 L54 90 L18 62 L64 61 Z M80 17 L80 110 M18 62 L106 90 M142 62 L54 90'))},
      c=>{c.lineWidth=6;c.stroke(new Path2D('M80 15 L127 80 L80 145 L33 80 Z M33 80 L127 80 M80 15 L80 145'))},
      // Connected atoms and bonds.
      c=>{c.lineWidth=6;c.stroke(new Path2D('M45 52 L78 75 L112 48 M78 75 L105 112 M78 75 L44 112 M45 52 A13 13 0 1 1 44.9 52 M112 48 A14 14 0 1 1 111.9 48 M78 75 A17 17 0 1 1 77.9 75 M44 112 A12 12 0 1 1 43.9 112 M105 112 A15 15 0 1 1 104.9 112'))},
      c=>{c.lineWidth=7;c.lineCap='round';c.stroke(new Path2D('M48 16 C115 36 115 54 48 75 C115 95 115 114 48 144 M112 16 C45 36 45 54 112 75 C45 95 45 114 112 144 M59 30 L101 30 M57 51 L103 51 M61 70 L99 70 M58 92 L102 92 M57 113 L103 113 M60 132 L100 132'))},
      c=>{c.lineWidth=7;c.lineJoin='round';c.stroke(new Path2D('M35 124 L43 92 L107 28 Q116 19 125 28 L132 35 Q139 42 130 51 L66 115 Z M43 92 L66 115 M51 84 L75 107 M107 28 L130 51 M35 124 L45 121'))},
      // A compact portrait and landscape evoke the paintings without tiny detail.
      c=>{c.lineWidth=4;c.lineCap='round';c.lineJoin='round';c.stroke(new Path2D('M52 113 C43 96 39 73 43 51 C46 27 60 16 80 16 C100 16 114 27 117 51 C121 73 117 96 108 113 M51 52 Q53 35 68 30 Q80 22 92 30 Q107 35 109 52 M56 49 C53 63 57 79 65 88 Q80 102 95 88 C103 79 107 63 104 49 M61 57 Q67 52 74 57 M86 57 Q93 52 99 57 M78 58 L76 72 Q80 75 84 72 M70 81 Q80 87 90 81 M65 92 Q63 103 50 108 Q37 114 31 139 M95 92 Q97 103 110 108 Q123 114 129 139 M31 139 Q53 123 80 128 Q107 123 129 139 M53 126 Q75 109 101 126 M66 124 Q80 116 94 124 M48 44 Q52 24 65 20 M112 44 Q108 24 95 20'))},
      c=>{c.lineWidth=6;c.lineCap='round';c.stroke(new Path2D('M20 20 L140 20 L140 140 L20 140 Z M25 55 Q53 27 77 52 T134 47 M25 76 Q53 50 81 73 T135 68 M91 43 A13 13 0 1 1 90.9 43 M34 119 L47 92 L57 119 M26 119 Q70 101 105 119 M105 119 L115 82 L126 119 M45 39 L48 31 M121 32 L124 25'))},
      c=>{c.lineWidth=7;c.lineCap='round';c.stroke(new Path2D('M80 45 L80 121 M80 65 C55 22 20 24 27 62 Q29 76 53 80 Q23 84 34 111 Q48 132 80 94 M80 65 C105 22 140 24 133 62 Q131 76 107 80 Q137 84 126 111 Q112 132 80 94 M80 45 L68 30 M80 45 L92 30'))},
      c=>{c.lineWidth=7;c.lineJoin='round';c.stroke(new Path2D('M35 66 L32 28 L61 45 Q80 37 99 45 L128 28 L125 66 Q135 93 112 113 Q80 136 48 113 Q25 93 35 66 Z M53 76 L64 76 M96 76 L107 76 M75 90 L80 95 L85 90 M80 95 Q72 104 65 99 M80 95 Q88 104 95 99 M40 91 L19 86 M40 99 L19 102 M120 91 L141 86 M120 99 L141 102'))},
      c=>{c.lineWidth=8;c.lineCap='round';c.stroke(new Path2D('M67 108 L67 38 L117 28 L117 94 M67 49 L117 39 M67 108 C67 121 43 126 39 115 C35 104 52 97 67 101 M117 94 C117 107 93 112 89 101 C85 90 102 83 117 87'))},
      c=>{c.lineWidth=7;c.lineJoin='round';c.stroke(new Path2D('M25 80 Q28 25 80 25 Q132 25 135 80 Z M64 80 L60 125 Q80 138 100 125 L96 80 M49 56 A8 8 0 1 1 48.9 56 M86 41 A8 8 0 1 1 85.9 41 M110 66 A7 7 0 1 1 109.9 66'))},
      c=>{c.lineWidth=7;c.lineCap='round';c.stroke(new Path2D('M72 139 L72 102 M88 139 L88 102 M80 20 C62 20 56 35 58 45 C39 41 30 57 36 70 C22 85 36 101 54 96 Q66 110 80 101 Q94 110 106 96 C124 101 138 85 124 70 C130 57 121 41 102 45 C104 35 98 20 80 20 Z M73 105 L55 82 M87 104 L105 82'))},
      c=>{c.lineWidth=7;c.lineJoin='round';c.stroke(new Path2D('M28 78 L101 32 L118 55 L45 101 Z M94 36 L111 59 M39 72 L56 95 M75 84 L93 100 M93 100 L66 140 M93 100 L120 140 M93 100 L93 140 M24 78 L41 102'))},
      c=>{c.lineWidth=7;c.lineCap='round';c.stroke(new Path2D('M78 22 C44 22 20 48 20 80 C20 115 46 138 76 138 Q96 138 96 122 Q96 113 89 108 Q81 101 91 96 Q98 92 112 96 Q137 99 139 76 C141 45 112 22 78 22 Z M50 49 A7 7 0 1 1 49.9 49 M77 39 A7 7 0 1 1 76.9 39 M107 51 A7 7 0 1 1 106.9 51 M43 80 A7 7 0 1 1 42.9 80'))}
    ];
    for (const [,stars] of NEURAL_CONSTELLATIONS) pictures.push(c=>{
      c.lineWidth=3; c.lineJoin='round'; c.beginPath();
      stars.forEach(([x,y],i)=>i ? c.lineTo(x,y) : c.moveTo(x,y)); c.stroke();
      for(const [x,y] of stars) { c.beginPath(); c.arc(x,y,5,0,Math.PI*2); c.fill(); }
    });
    // Celestial forms are imaginative diagrams, not astronomical maps to scale.
    for (const path of [
      'M80 80 C46 55 23 64 24 82 C26 101 67 105 80 80 C93 55 134 59 137 78 C140 97 113 108 80 80 M80 80 C53 83 45 66 58 58 C74 47 106 53 119 66 M80 80 C104 81 110 96 99 103 C82 114 53 108 40 95 M76 80 A5 5 0 1 1 86 80 A5 5 0 1 1 76 80',
      'M80 76 A10 10 0 1 1 79.9 76 M62 80 A18 18 0 1 1 61.9 80 M52 80 A28 28 0 1 1 51.9 80 M40 80 A40 40 0 1 1 39.9 80 M27 80 A53 53 0 1 1 26.9 80 M80 38 A4 4 0 1 1 79.9 38 M118 80 A5 5 0 1 1 117.9 80 M50 91 A4 4 0 1 1 49.9 91',
      'M105 43 A19 19 0 1 1 104.9 43 M90 55 L32 111 M99 61 L49 130 M84 44 L22 78 M69 70 L43 84',
      'M104 24 C65 32 50 66 66 93 C76 110 96 118 119 112 C101 137 61 137 42 110 C18 75 43 26 80 22 Q92 20 104 24 Z',
      'M42 80 A38 38 0 1 1 41.9 80 M24 80 C35 55 125 54 139 76 C126 103 37 107 22 84 M38 100 Q80 121 126 96 M42 60 Q80 42 122 62',
      'M80 13 L89 56 L120 28 L104 66 L145 69 L109 82 L139 110 L100 101 L100 145 L80 110 L60 145 L60 101 L21 110 L51 82 L15 69 L56 66 L40 28 L71 56 Z'
    ]) pictures.push(c=>{c.lineWidth=5;c.lineCap='round';c.stroke(new Path2D(path));});
    for (const name of [this.ownerName,this.agentName]) if (name) pictures.push(c=>{
      c.font='bold 70px sans-serif'; c.textAlign='center'; c.textBaseline='middle'; c.fillText(name,80,80,140);
    });
    this.targetCache.clear();
    this.pictureShapes=pictures.map(draw=>()=>{
      ctx.clearRect(0,0,160,160);ctx.strokeStyle='#fff';ctx.fillStyle='#fff';draw(ctx);
      const pixels=ctx.getImageData(0,0,160,160).data, points=[], edges=[];
      const filled=(x,y)=>x>=0 && x<160 && y>=0 && y<160 && pixels[(y*160+x)*4+3]>100;
      for(let y=0;y<160;y++) for(let x=0;x<160;x++) if(filled(x,y)) {
        const point=[(x-80)/73,(y-80)/73]; points.push(point);
        if(!filled(x-1,y)||!filled(x+1,y)||!filled(x,y-1)||!filled(x,y+1)) edges.push(point);
      }
      return {points,edges:edges.length ? edges : points};
    });
  }
  resize(w,h) { this.canvas.width=w; this.canvas.height=h; }
  setTheme(theme,light) { this.theme=theme; this.lightTheme=light; }
  // Resolve against the same world-space triangular face planes used by the cage.
  constrainCell(cell) {
    const pos=cell.position, vel=cell.velocity;
    // The inscribed sphere lies entirely inside all 20 faces.
    // Most cells never approach a wall and need no plane checks.
    const inner=TIGeometry.PLANES[0].d-0.035;
    if (pos[0]*pos[0]+pos[1]*pos[1]+pos[2]*pos[2] <= inner*inner) return;
    // Multiple passes handle collisions at edges and corners, where faces meet.
    for (let pass=0;pass<3;pass++) {
      let collided=false;
      for (const plane of TIGeometry.PLANES) {
        const penetration=pos[0]*plane.nx+pos[1]*plane.ny+pos[2]*plane.nz-(plane.d-0.035);
        if (penetration<=0) continue;
        collided=true;
        pos[0]-=plane.nx*penetration; pos[1]-=plane.ny*penetration; pos[2]-=plane.nz*penetration;
        const normalSpeed=vel[0]*plane.nx+vel[1]*plane.ny+vel[2]*plane.nz;
        if (normalSpeed>0) {
          const impulse=normalSpeed*1.3;
          vel[0]-=plane.nx*impulse; vel[1]-=plane.ny*impulse; vel[2]-=plane.nz*impulse;
        }
      }
      if (!collided) break;
    }
  }
  static orderByDepth(visible,ordered,offsets,min,max) {
    const count=visible.length;
    ordered.length=count;
    // Stable counting pass puts nearby depths together. Keep the full precision
    // for the final comparison so overlapping translucent cells blend as before.
    offsets.fill(0);
    const scale=max>min ? (offsets.length-1)/(max-min) : 0;
    for (const cell of visible) offsets[Math.floor((cell.projection.d-min)*scale)]++;
    for (let i=0, start=0;i<offsets.length;i++) {
      const size=offsets[i];
      offsets[i]=start;
      start+=size;
    }
    for (const cell of visible) ordered[offsets[Math.floor((cell.projection.d-min)*scale)]++]=cell;
    let moves=0;
    for (let i=1;i<count;i++) {
      const cell=ordered[i], depth=cell.projection.d;
      let j=i;
      while (j>0 && ordered[j-1].projection.d>depth) {
        ordered[j]=ordered[j-1];
        j--;
      }
      ordered[j]=cell;
      moves+=i-j;
      // Bound insertion work if a view concentrates most cells in one bucket.
      if (moves>count*8) {
        ordered.sort((a,b)=>a.projection.d-b.projection.d);
        break;
      }
    }
  }
  render(fluid,hue,camera,hull) {
    const ctx=this.ctx;
    ctx.clearRect(0,0,this.canvas.width,this.canvas.height);
    if (!fluid?.ready || !camera || !fluid.main) return;
    ctx.save();
    if (hull?.length >= 3) {
      ctx.beginPath(); ctx.moveTo(hull[0].x,hull[0].y);
      for (let i=1;i<hull.length;i++) ctx.lineTo(hull[i].x,hull[i].y);
      ctx.closePath(); ctx.clip();
    }
    const t=performance.now()*0.001, m=fluid.main;
    const activity=Math.max(0,Math.min(1,fluid.activation || 0));
    const sound=Math.max(0,Math.min(1,(fluid.bass || 0)*0.6+(fluid.mid || 0)*0.3+(fluid.treble || 0)*0.1));
    const energy=activity+sound;
    const dt=this.lastFrame === null ? 0 : Math.min(0.1,Math.max(0,t-this.lastFrame));
    this.lastFrame=t;
    this.transitionClock=Math.min(4,this.transitionClock+dt*(this.reducedMotion ? 12 : 1));
    if (this.automatic && energy < 0.08) {
      this.shapeClock+=dt;
      if (this.shapeClock>=14 && this.transitionClock>=4) {
        this.shapeFrom=this.shapeTo;
        const shapeCount=NEURAL_CELL_SHAPES.length+this.pictureShapes.length;
        this.shapeTo=(this.shapeFrom+1+Math.floor(Math.random()*(shapeCount-1)))%shapeCount;
        this.shapeClock=0; this.transitionClock=0;
      }
    }
    const u=this.transitionClock/4, blend=u*u*(3-2*u);
    for (const index of [this.shapeFrom,this.shapeTo]) {
      const slot=index-NEURAL_CELL_SHAPES.length;
      if(typeof this.pictureShapes[slot]==='function') this.pictureShapes[slot]=this.pictureShapes[slot]();
    }
    const visible=this.visible;
    let visibleCount=0, minDepth=Infinity, maxDepth=-Infinity;
    let left=Infinity, top=Infinity, right=-Infinity, bottom=-Infinity;
    const palette=NEURAL_PARTICLE_PALETTES[this.theme];
    const paletteShift=Math.sin(t*0.2)*5;
    // Anchor pictorial forms to Reset View, not to the moving camera.
    // Rotating the map must reveal the sides and back of the shape.
    const theta=0.5, phi=1.35;
    const fx=-Math.sin(phi)*Math.sin(theta), fy=-Math.cos(phi), fz=-Math.sin(phi)*Math.cos(theta);
    const rx=-Math.cos(theta), rz=Math.sin(theta);
    const ux=-rz*fy, uy=rz*fx-rx*fz, uz=rx*fy;
    const shaped=(this.shapeFrom!==0 ? 1-blend : 0)+(this.shapeTo!==0 ? blend : 0);
    const position=(index,cell,i)=>{
        if(index<NEURAL_CELL_SHAPES.length) return cellShapePoint(index,cell,i);
        const pictureIndex=index-NEURAL_CELL_SHAPES.length;
        const shape=this.pictureShapes[pictureIndex] || this.pictureShapes[0];
        const side=cell.paletteIndex<3;
        const points=side ? shape?.edges : shape?.points;
        if(!points?.length) return [cell.x,cell.y,cell.z];
        // Spread each of the six interleaved cohorts across the whole mask.
        // Offset successive cohorts so front, back and edges sample different pixels.
        const rank=Math.floor(i/6), cohort=cell.paletteIndex;
        const slot=Math.floor(((rank+(cohort+0.5)/6)/Math.ceil(this.cells.length/6))*points.length);
        const point=points[slot];
        // More particles follow the outline through depth, defining the side walls.
        let px=point[0], py=point[1], depth=side ? cell.z*0.7 : (cell.paletteIndex%2 ? -0.3 : 0.3);
        if(pictureIndex===7) {
          // Saturn: a spherical surface and a separate tilted, dimensional ring.
          const a=cell.phase*2.39996, q=(cell.colorWave+1)/2;
          if(cell.paletteIndex<3) { const v=cell.z, r=Math.sqrt(Math.max(0,1-v*v))*0.52; px=Math.cos(a)*r;py=v*0.52;depth=Math.sin(a)*r; }
          else { const r=0.72+q*0.25; px=Math.cos(a)*r; py=Math.sin(a)*r*0.27; depth=Math.sin(a)*r*0.45; }
        }
        return [(px*rx-py*ux+depth*fx)*2.0,
          (-py*uy+depth*fy)*2.0/0.84,
          (px*rz-py*uz+depth*fz)*2.0];
      };
    const sourceIndex=blend===1 ? this.shapeTo : this.shapeFrom;
    for(const index of this.targetCache.keys()) {
      if(index!==sourceIndex && index!==this.shapeTo) this.targetCache.delete(index);
    }
    const targets=index=>{
      if(!this.targetCache.has(index)) {
        const xyz=new Float64Array(this.cells.length*3);
        for(let i=0;i<this.cells.length;i++) xyz.set(position(index,this.cells[i],i),i*3);
        this.targetCache.set(index,xyz);
      }
      return this.targetCache.get(index);
    };
    const destinations=targets(this.shapeTo), origins=targets(sourceIndex);
    // An overloaded frame advances at most 50 ms. Subdivide that same span
    // so dropped frames never trigger extra catch-up passes over all cells.
    const elapsed=Math.min(dt,0.05);
    const steps=Math.max(1,Math.ceil(elapsed/0.0167)), step=elapsed/steps;
    const target=[0,0,0];
    const idleMotion=this.reducedMotion ? 0.15 : 1;
    const flow=(0.11-0.102*shaped)*(idleMotion+energy*0.3);
    for(let i=0;i<this.cells.length;i++) {
      const cell=this.cells[i], j=3*i;
      const x=origins[j]+(destinations[j]-origins[j])*blend;
      const y=origins[j+1]+(destinations[j+1]-origins[j+1])*blend;
      const z=origins[j+2]+(destinations[j+2]-origins[j+2])*blend;
      const wave=1.16+0.08*idleMotion*(1-shaped)*Math.sin(t*0.9+y*3)+0.12*energy*(1-shaped*0.8);
      target[0]=m.x*0.22+x*m.r*wave+flow*Math.sin(t*0.9+y*3+z*2);
      target[1]=m.y*0.22+y*m.r*wave*0.84+flow*Math.sin(t*0.8+z*3-x*2);
      target[2]=m.z*0.22+z*m.r*wave+flow*Math.sin(t*0.7+x*3+y*2);
      if (!cell.position) cell.position=target.slice();
      for (let s=0;s<steps;s++) {
        for (let axis=0;axis<3;axis++) {
          cell.velocity[axis]+=((target[axis]-cell.position[axis])*55-cell.velocity[axis]*12)*step;
          cell.position[axis]+=cell.velocity[axis]*step;
        }
        this.constrainCell(cell);
      }
      const p=camera.project(cell.position[0],cell.position[1],cell.position[2],cell.projection);
      if (!p.behind) {
        visible[visibleCount++]=cell;
        left=Math.min(left,p.sx); right=Math.max(right,p.sx);
        top=Math.min(top,p.sy); bottom=Math.max(bottom,p.sy);
        minDepth=Math.min(minDepth,p.d);
        maxDepth=Math.max(maxDepth,p.d);
      }
    }
    visible.length=visibleCount;
    SlimeRenderer.orderByDepth(visible,this.projected,this.depthOffsets,minDepth,maxDepth);
    const layer=this.layer;
    if(!layer.begin(this.canvas,left,top,right,bottom)) { ctx.restore(); return; }
    for (const cell of this.projected) {
      const p=cell.projection;
      const radius=Math.max(0.32,Math.min(2,cell.size*camera.SCALE*p.d*0.018*(1+energy*0.2)));
      const alpha=Math.min(0.9,0.20+p.d*0.30+activity*0.18+shaped*0.19);
      const spectrum=(cell.phase*37.5 + t*8) % 360;
      const color=palette ? (palette[cell.paletteIndex]+cell.colorWave*10+paletteShift+360)%360 : (hue+spectrum)%360;
      const lightness=palette && !this.lightTheme ? 62+Math.min(1,p.d)*12+(cell.colorWave*0.5+0.5)*8
        : 43+Math.min(1,p.d)*20+(cell.lightWave*0.5+0.5)*10-shaped*6;
      // Reuse nearby colors across frames. The steps preserve the palette and
      // avoid constructing and parsing a new CSS color for every particle.
      const hueBand=Math.round(color/3)%120;
      const saturationBand=Math.round((88+cell.colorWave*10)/4);
      const lightBand=Math.round(lightness/2);
      const alphaBand=Math.round(alpha*64);
      const rgb=layer.rgb(hueBand,saturationBand,lightBand);
      layer.dot(p.sx,p.sy,radius,rgb,alphaBand/64);
      if(radius>1.5) layer.dot(p.sx-radius*0.25,p.sy-radius*0.28,radius*0.24,0xe6ffff,alpha*0.7);
    }
    layer.draw(ctx);
    ctx.restore();
  }
}
