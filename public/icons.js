(() => {
  const NS = 'http://www.w3.org/2000/svg';
  // HexiGrid's inline vector glyphs use the same hex-node geometry at every size.
  // SVG keeps the marks sharp at any display density and leaves the background transparent.
  const paths = {
    image: ['M3.5 5h14l3 3v11h-17V5Z', 'm4 16 5-5 4 4 3-3 4 4', 'M15 9h.1'],
    runner: ['M4 7.5 10 4l6 3.5v6L10 17l-6-3.5v-6Z', 'm9 8 4 2.5L9 13V8Z', 'm15 17 3 2 4-2.5'],
    eye: ['M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z', 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'],
    layers: ['m3 8 9-5 9 5-9 5-9-5Z', 'm3 12 9 5 9-5', 'm3 16 9 5 9-5'],
    gamepad: ['M7 7h10a4 4 0 0 1 3.9 3.2l1 5a2 2 0 0 1-3.3 1.9L16 15H8l-2.6 2.1a2 2 0 0 1-3.3-1.9l1-5A4 4 0 0 1 7 7z', 'M6 11h4m-2-2v4m7-2h.01M18 12h.01'],
    media: ['M4 5h16v14H4z', 'M10 9l5 3-5 3z'],
    menu: ['M4 6h16', 'M4 12h10', 'M4 18h16', 'm17 10 3 2-3 2'],
    back: ['M11 5 4 12l7 7', 'M5 12h15'],
    close: ['M6 6l12 12', 'M18 6 6 18'],
    remove: ['M12 3.2 20 7.8v8.4L12 20.8 4 16.2V7.8l8-4.6Z M8 12h8'],
    sidebar: ['M4 4.5h16v15H4z', 'M10 4.5v15', 'M14 8.5h3', 'M14 12h3', 'M14 15.5h3'],
    help: ['M12 3.5 19 7.5v8L12 19.5l-7-4v-8l7-4Z', 'M9.5 9.5a2.7 2.7 0 1 1 4.2 2.2c-1 .7-1.7 1.1-1.7 2.5', 'M12 16.7h.01'],
    home: ['M3.5 11 12 4l8.5 7', 'M6 10v9.5h12V10', 'M9.5 19.5v-6h5v6', 'M12 7.2v1.6'],
    dashboard: ['M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z', 'M7.5 14a4.5 4.5 0 0 1 9 0', 'm12 13.5 2.6-2.6', 'M10 17h4'],
    agents: ['M9 6.5 12 5l3 1.5v3L12 11l-3-1.5v-3Z', 'M6 20v-3l3-3h6l3 3v3', 'M5 8a2.5 2.5 0 0 0 0 5m-1 2-2 2v2', 'M19 8a2.5 2.5 0 0 1 0 5m1 2 2 2v2'],
    chat: ['M7 4.5h10l3 3v6l-3 3h-6l-5 3v-4l-2-2v-6l3-3Z', 'M8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01'],
    activity: ['M2 12h5l2.5-7 4.2 14 2.5-7H22'],
    usage: ['M4 4v16h17', 'M8 16v-4m5 4V8m5 8V5'],
    models: ['M12 3.5 19.5 7.8v8.4L12 20.5l-7.5-4.3V7.8L12 3.5Z', 'm4.8 8.1 7.2 4.2 7.2-4.2', 'M12 12.3v8', 'm8 5.8 7.3 4.3'],
    memory: ['M4 7 12 3l8 4-8 4-8-4Z', 'M4 11v2l8 4 8-4v-2', 'M4 17l8 4 8-4'],
    neural: ['M12 10.2 15.2 12l-3.2 1.8L8.8 12l3.2-1.8Z', 'M12 10.2V5.5', 'M8.8 12 5 9.8', 'M8.8 12 5 14.2', 'M12 13.8v4.7', 'M15.2 12l3.8-2.2', 'M15.2 12l3.8 2.2', 'M10.5 4.5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z', 'M3.5 9a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z', 'M3.5 15a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z', 'M10.5 19.5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z', 'M17.5 9a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z', 'M17.5 15a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z'],
    link: ['M8.8 14.7 7.3 16.2a3.2 3.2 0 0 1-4.5-4.5l3.7-3.7A3.2 3.2 0 0 1 11 8', 'm15.2 9.3 1.5-1.5a3.2 3.2 0 1 1 4.5 4.5l-3.7 3.7A3.2 3.2 0 0 1 13 16', 'm8.5 15.5 7-7'],
    connections: ['M5 5.5 8 7.2v3.4L5 12.3 2 10.6V7.2l3-1.7Z', 'M19 5.5l3 1.7v3.4l-3 1.7-3-1.7V7.2l3-1.7Z', 'M12 13.5l3 1.7v3.4l-3 1.7-3-1.7v-3.4l3-1.7Z', 'm7.4 10.6 3.1 4.1M16.6 10.6l-3.1 4.1M8 8.9h8'],
    workspace: ['M3 8 8 5h4l2 3h7v8l-5 3H3V8Z', 'M3 10.5h18', 'M7.5 14.5h3M7.5 17h5'],
    assistant: ['M12 3.5 13.6 9l5.4 1.5-5.4 1.6L12 17.5l-1.6-5.4L5 10.5 10.4 9 12 3.5Z', 'M18.5 16l.8 2.1 2.2.8-2.2.7-.8 2.2-.7-2.2-2.2-.7 2.2-.8.7-2.1Z', 'M4 4v2M3 5h2'],
    speech: ['M4 5h16v10H9l-5 4V5Z', 'M7.5 8.5h9', 'M7.5 11.5h5', 'M18 8.5v3'],
    shield: ['M12 3.5 19 6.4v5c0 4.3-2.6 7.4-7 9.6-4.4-2.2-7-5.3-7-9.6v-5l7-2.9Z', 'm8.5 12.2 2.2 2.1 4.8-5'],
    account: ['M7 4h10l3 3v10l-3 3H7l-3-3V7l3-3Z', 'M12 7a2.4 2.4 0 1 0 0 4.8A2.4 2.4 0 0 0 12 7Z', 'M8 17c.5-1.6 1.8-2.5 4-2.5s3.5.9 4 2.5'],
    guide: ['M4 5.5a3 3 0 0 1 3-3h5v17H7a3 3 0 0 0-3 1V5.5Z', 'M20 5.5a3 3 0 0 0-3-3h-5v17h5a3 3 0 0 1 3 1V5.5Z', 'M7 7h2M7 10h2M15 7h2M15 10h2'],
    skill: ['M5.5 4h9l4 3.5V20h-13V4Z', 'M8.5 9h7', 'M8.5 12h7', 'M8.5 15h4', 'm14.5 17 1.2 1.2 2.3-2.4'],
    settings: ['M9.8 3h4.4l.6 2.5 2 .9 2.3-.8 2.1 3.7-1.9 1.7v2l1.9 1.7-2.1 3.7-2.3-.8-2 .9-.6 2.5H9.8l-.6-2.5-2-.9-2.3.8-2.1-3.7L4.7 13v-2L2.8 9.3l2.1-3.7 2.3.8 2-.9.6-2.5Z', 'M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z'],
    tasks: ['M7 4h10l3 3v13H4V7l3-3Z', 'M9 4v3h6V4', 'm8 12 2.2 2.2L16 9.5', 'M8 17h8'],
    plugin: ['M7 9h10v4l-3 3h-4l-3-3V9Z', 'M9 9V4m6 5V4m-3 12v5'],
    tools: ['M14.5 5a4.5 4.5 0 0 0-5.8 5.5L3.5 16l4.5 4.5 5.5-5.2A4.5 4.5 0 0 0 19 9.5l-3.2 3.2-3.5-3.5L15.5 6', 'M4 16l4 4'],
    lock: ['M5 10.5h14V18l-2 2H7l-2-2v-7.5Z', 'M8 10V7a4 4 0 0 1 8 0v3', 'M12 14v2'],
    refresh: ['M19.5 9a8 8 0 1 0 .2 5', 'M20 4v5h-5'],
    key: ['M19.5 4.5a5 5 0 0 1-5.8 8L7 19H3v-4l6.8-6.6a5 5 0 0 1 9.7-3.9Z', 'M16.3 6.8h.15'],
    server: ['M5 4.5h14l2 2v3l-2 2H5l-2-2v-3l2-2Z', 'M5 13h14l2 2v3l-2 2H5l-2-2v-3l2-2Z', 'M7 8h.01M10 8h7M7 16.5h.01M10 16.5h7'],
    terminal: ['M7 4.5h13v12l-3 3H4v-12l3-3Z', 'm7.5 8.5 3.5 3.5-3.5 3.5', 'M13.5 15h3'],
    phone: ['M7 3.5h10v17H7z', 'M10 6.5h4', 'M9 13c1.1-1 1.5-2.5 2-2.5s.8 2.5 1.5 2.5 1-2.5 2-2.5', 'M11.5 17.5h1'],
    call: ['M7.2 4.5 10 8.2 8.3 10a13 13 0 0 0 5.7 5.7l1.8-1.7 3.7 2.8-.8 3.2c-.2.8-1 1.3-1.8 1.1C9.8 18.9 5.1 14.2 2.9 7.1c-.2-.8.3-1.6 1.1-1.8l3.2-.8Z', 'M14.5 4.5a6 6 0 0 1 5 5', 'M14.5 7.5a3 3 0 0 1 2 2'],
    device: ['M2.5 4.5h14v10h-14z', 'M6 18h6m-3-3.5V18', 'M16 10h5v10h-5z'],
    cloud: ['M6.8 18.5h10.8a3.8 3.8 0 0 0 .3-7.6 5.8 5.8 0 0 0-11.1-1.1 4.4 4.4 0 0 0 0 8.7Z', 'M12 10.5v5', 'm10 13.5 2 2 2-2'],
    plus: ['M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17Z', 'M12 8v8', 'M8 12h8'],
    copy: ['M8 8h10l2 2v11H8V8Z', 'M5 16H3V3h12v2'],
    stop: ['M8 8h8v8H8z', 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17Z'],
    search: ['M16.5 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z', 'm15.5 15.5 5 5'],
    converse: ['M4 6h13v8H8l-4 3V6Z', 'M9 16h6l5 3v-9', 'M8 9h6', 'M8 12h4'],
    plan: ['M6 4h12v16H6z', 'M9 8h6M9 11h6M9 14h3', 'm9 17 1.4 1.4L13 16'],
    goal: ['M12 20a8 8 0 1 1 7.4-4.9', 'M12 16a4 4 0 1 1 3.7-2.5', 'M12 12l7.5-7.5', 'M15.5 4.5h4v4'],
    sketch: ['m5 17 1-4L15 4l5 5-9 9-4 1-2-2Z', 'm13 6 5 5', 'M4 20h7'],
    research: ['M5 4h9l4 4v12H5z', 'M14 4v5h4', 'M8 13h4', 'M8 16h3', 'M15.5 14a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z', 'm18 19 2 2'],
    build: ['M14 3l7 7-3 3-3-3-9 11-3-3L13 8l-3-2 4-3Z'],
    watch: ['M3.5 12s3.2-5.5 8.5-5.5 8.5 5.5 8.5 5.5-3.2 5.5-8.5 5.5-8.5-5.5-8.5-5.5Z', 'M12 9v3l2 1.5', 'M19 4v2M18 5h2'],
    file: ['M6 3.5h8l4 4v13H6z', 'M14 3.5v5h4', 'M9 12h6M9 15h6M9 18h4'],
    folder: ['M3.5 6.5h6l1.6 2h9.4v10.5h-17z', 'M6.5 12h11', 'M6.5 15h7'],
    browser: ['M3 4.5h18v15H3z', 'M3 9h18', 'M6.5 6.75h.01M9 6.75h.01'],
    vm: ['M3 4h15l3 3v10H3V4Z', 'M9 21h6m-3-4v4', 'm8 9 3-1.7L14 9v3l-3 1.7L8 12V9Z']
  };

  function make(name, label = '') {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', `hex-icon hex-icon-${name}`);
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.65');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('shape-rendering', 'geometricPrecision');
    if (label) { svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label); }
    else svg.setAttribute('aria-hidden', 'true');
    for (const d of paths[name] || paths.help) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  function refresh(root = document) {
    root.querySelectorAll('[data-icon]:not([data-icon-ready])').forEach((node) => {
      node.replaceChildren(make(node.dataset.icon, node.dataset.iconLabel || ''));
      node.dataset.iconReady = 'true';
    });
  }

  window.HexiIcons = { make, refresh, names: Object.freeze(Object.keys(paths)) };
  document.addEventListener('DOMContentLoaded', () => {
    refresh();
    new MutationObserver((records) => records.forEach((record) => record.addedNodes.forEach((node) => {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.matches?.('[data-icon]')) refresh(node.parentElement || document);
      else refresh(node);
    }))).observe(document.body, { childList: true, subtree: true });
  });
})();
