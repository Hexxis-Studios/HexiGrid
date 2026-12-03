// The HexiGrid mark is an icosahedron: twelve vertices and triangular facets.
const TIGeometry = (() => {
  const phi = (1 + Math.sqrt(5)) / 2;
  const R = 3.2;
  const raw = [[-1,phi,0],[1,phi,0],[-1,-phi,0],[1,-phi,0],
    [0,-1,phi],[0,1,phi],[0,-1,-phi],[0,1,-phi],
    [phi,0,-1],[phi,0,1],[-phi,0,-1],[-phi,0,1]];
  const VERTS = raw.map(v => { const n = Math.hypot(...v); return v.map(x => x * R / n); });
  const distance = (a,b) => Math.hypot(...a.map((x,i) => x-b[i]));
  const edgeLength = distance(VERTS[0],VERTS[1]);
  const adjacent = (a,b) => Math.abs(distance(VERTS[a],VERTS[b]) - edgeLength) < 0.0001;
  const EDGES = [], FACES = [], PLANES = [];
  for (let a=0;a<VERTS.length;a++) for (let b=a+1;b<VERTS.length;b++) {
    if (!adjacent(a,b)) continue;
    EDGES.push([a,b]);
    for (let c=b+1;c<VERTS.length;c++) {
      if (!adjacent(a,c) || !adjacent(b,c)) continue;
      const center = VERTS[a].map((x,i) => (x+VERTS[b][i]+VERTS[c][i])/3);
      const length = Math.hypot(...center);
      const [nx,ny,nz] = center.map(x => x/length);
      FACES.push([a,b,c]);
      PLANES.push({nx,ny,nz,d:length});
    }
  }
  return {VERTS,EDGES,FACES,PLANES,RADIUS:R};
})();
