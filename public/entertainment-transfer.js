(() => {
  async function readHexOSLibrary(file) {
    if (!file || file.size > 2 * 1024 * 1024) throw new Error('Choose a HexOS library export under 2 MB.');
    let data;
    try { data = JSON.parse(await file.text()); }
    catch { throw new Error('This file is not a readable HexOS library export.'); }
    if (data?.format !== 'hexigrid-entertainment-v1' || !Array.isArray(data.games) || !Array.isArray(data.media)
      || data.games.length + data.media.length > 2000) throw new Error('Choose an export from HexOS Settings → Entertainment library.');
    const entries = rows => rows.filter(row => row && typeof row.id === 'string' && /^[a-zA-Z0-9._-]{1,100}$/.test(row.id));
    return { games: entries(data.games), media: entries(data.media) };
  }

  window.HexiGridEntertainmentTransfer = Object.freeze({ readHexOSLibrary });
})();
