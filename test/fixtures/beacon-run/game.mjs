async function bytes(file) {
  const response = await fetch('assets/' + file);
  if (!response.ok) throw Error('Missing ' + file);
  return new Uint8Array(await response.arrayBuffer());
}

const [level, colors] = await Promise.all([bytes('level.bin'), bytes('palette.bin')]);
const board = document.querySelector('main');
const output = document.querySelector('output');
let player, moves, finished;

function draw() {
  for (const [i, tile] of Array.from(board.children).entries()) {
    const kind = i === player ? 3 : level[i];
    tile.style.background = 'rgb(' + colors.slice(3 * kind, 3 * kind + 3) + ')';
    tile.ariaLabel = ['Path', 'Hazard', 'Beacon', 'Player'][kind];
  }
  output.value = finished || moves + ' steps left';
}

function move(next) {
  const distance = Math.abs(player % 5 - next % 5) + Math.abs(Math.floor(player / 5) - Math.floor(next / 5));
  if (finished || distance !== 1) return;
  player = next;
  moves--;
  if (level[player] === 2) finished = 'Beacon reached!';
  else if (level[player] === 1 || !moves) finished = 'Stranded!';
  draw();
}

function restart() {
  player = 5;
  moves = 6;
  finished = '';
  draw();
}

for (const i of level.keys()) {
  const tile = document.createElement('button');
  tile.onclick = () => move(i);
  board.append(tile);
}
document.querySelector('footer button').onclick = restart;
restart();
