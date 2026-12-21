/* Guide cards, detailed help drawer, troubleshooting, and setup prompt. */
let guideReturnsToOnboarding = false;

// Normalize each guide once during the first search.
const guideText = value => value.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const guideWords = new Set(['a','an','and','are','can','do','does','for','from','how','i','in','is','it','me','my','of','on','the','to','what','which','with','you','your']);
const guideIndex = new WeakMap();
function guideMatch(topic, phrase, words) {
  let fields = guideIndex.get(topic);
  if (!fields) {
    fields = [topic.title, (topic.keywords || []).join(' • '), [topic.summary,topic.lead].join(' '),
      [...topic.steps.flat(), ...(topic.troubleshooting || []).flat(), topic.note].join(' ')].map(guideText);
    guideIndex.set(topic, fields);
  }
  if (fields[0] === phrase) return 1200;
  const exact = fields.findIndex(field => field.includes(phrase));
  if (exact !== -1) return 1000 - 100 * exact;
  if (!words.length) return 0;
  let score = 0;
  for (const word of words) {
    const field = fields.findIndex(text => text.includes(word));
    if (field === -1) return 0;
    score += 4 - field;
  }
  return score;
}

function matchingGuides(guides, query) {
  const everyday = ['overview','start','existingAgent','connections','rooms','dimensions','memory','tasks','basics','permissions','ilands','muse','tailscale','desktop','codex','navigation','modelPool','live','phonebook','avatars','skills','neuralMap','workspace','browser','hexos','mediaLibrary','games','appearance','backup'];
  const phrase = guideText(query);
  const direct = globalThis.HexiGridGuideAnswer?.(query);
  const words = [...new Set(phrase.split(' ').filter(word => !guideWords.has(word)))];
  return Object.entries(guides).map(([key,topic])=>({
    key, topic, answer: direct?.key === key ? direct : undefined,
    position:everyday.includes(key) ? everyday.indexOf(key) : everyday.length,
    score:direct?.key === key ? 1150 : phrase ? guideMatch(topic, phrase, words) : 1
  })).filter(entry=>entry.score).sort((a,b)=>b.score-a.score || a.position-b.position);
}

function renderGuide() {
  const query = ($('#guideSearch')?.value || '').trim().toLocaleLowerCase();
  const grid = $('#guideGrid');
  if (grid.dataset.guideQuery === query && grid.childElementCount) return;
  const topics = matchingGuides(guideTopics, query);
  if ($('#guideSearchStatus')) $('#guideSearchStatus').textContent = `${topics.length} ${topics.length === 1 ? 'guide' : 'guides'}${query ? ' found' : ''}`;
  grid.innerHTML = topics.map(({key, topic, answer}) => `<button class="guide-card" data-action="open-guide-topic" data-guide="${escapeHtml(key)}"><span class="guide-icon" data-icon="${escapeHtml(topic.icon || 'guide')}" aria-hidden="true"></span><div><strong>${escapeHtml(topic.title)}</strong><p>${escapeHtml(answer?.answer || topic.summary)}</p></div></button>`).join('') || '<p>No matching guides. Try a feature name such as memory, calls, or backup.</p>';
  grid.dataset.guideQuery = query;
}

function guidePicture(picture) {
  if (!picture || !/^\/help\/[a-z0-9-]+\.webp$/.test(picture.src)) return '';
  const size = Number.isInteger(picture.width) && picture.width > 0 && Number.isInteger(picture.height) && picture.height > 0 ? ` width="${picture.width}" height="${picture.height}"` : '';
  return `<figure class="guide-picture"><button type="button" data-guide-image="${escapeHtml(picture.src)}" aria-label="Enlarge screenshot: ${escapeHtml(picture.alt)}"><img src="${escapeHtml(picture.src)}" alt="${escapeHtml(picture.alt)}"${size} loading="lazy" decoding="async"></button><figcaption>${escapeHtml(picture.caption)} Select the picture to enlarge.</figcaption></figure>`;
}

let guideImageTrigger = null;
function openGuideImage(trigger) {
  const viewer = $('#guideImageViewer');
  const src = trigger?.dataset.guideImage;
  if (!viewer || !/^\/help\/[a-z0-9-]+\.webp$/.test(src || '')) return;
  guideImageTrigger = trigger;
  $('#guideImageFull').src = src;
  $('#guideImageFull').alt = trigger.querySelector('img')?.alt || 'Guide screenshot';
  viewer.classList.remove('is-original');
  $('#guideImageSize').textContent = 'Actual size';
  if (!viewer.open) viewer.showModal();
}

const guideImageViewer = document.getElementById('guideImageViewer');
guideImageViewer?.addEventListener('click', event => {
  if (event.target === guideImageViewer || event.target.closest('[data-close-guide-image]')) guideImageViewer.close();
  else if (event.target.closest('#guideImageSize')) {
    const original = guideImageViewer.classList.toggle('is-original');
    $('#guideImageSize').textContent = original ? 'Fit image' : 'Actual size';
  }
});
guideImageViewer?.addEventListener('keydown', event => {
  if (event.key === 'Escape') event.stopPropagation();
});
guideImageViewer?.addEventListener('close', () => {
  if (guideImageTrigger?.isConnected) guideImageTrigger.focus({ preventScroll:true });
  guideImageTrigger = null;
});
document.addEventListener('click', event => {
  const trigger = event.target.closest('[data-guide-image]');
  if (trigger) openGuideImage(trigger);
});

function openGuideTopic(key, query) {
  const topic = Object.hasOwn(guideTopics, key) ? guideTopics[key] : guideTopics.start;
  const overview = topic === guideTopics.overview;
  const headings = ['chat','models','link','tasks','shield'];
  const steps = topic.steps.map(([title, body], index) => {
    const marker = overview ? `<span data-icon="${headings[index] || 'guide'}" aria-hidden="true"></span>`
      : `<span>${String(index + 1).padStart(2, '0')}</span>`;
    const pictures = (topic.stepImages || []).filter(picture => picture.step === index).map(guidePicture).join('');
    return `<li>${marker}<div><strong>${escapeHtml(title)}</strong><p>${escapeHtml(body)}</p>${pictures}</div></li>`;
  }).join('');
  $("#guideDrawerTitle").textContent = topic.title;
  const troubleshooting = topic.troubleshooting?.length ? `<section class="guide-troubleshooting"><h3>If something goes wrong</h3>${topic.troubleshooting.map(([problem, fix]) => `<details><summary>${escapeHtml(problem)}</summary><p>${escapeHtml(fix)}</p></details>`).join('')}</section>` : '';
  const promptText = key === 'selfIntegrate' ? window.HEXIGRID_SETUP_PROMPTS?.connectHexiGridFor(state.network) || topic.prompt : topic.prompt;
  const prompt = promptText ? `<section class="guide-prompt"><div><h3>Safe setup prompt</h3><p>Copy this into an AI assistant. Keep keys and sign-ins inside HexiGrid.</p></div><pre>${escapeHtml(promptText)}</pre><button class="primary-button" data-action="copy-integration-prompt" data-guide="${escapeHtml(key)}"><span data-icon="copy"></span>Copy setup prompt</button></section>` : '';
  const links = topic.officialLinks?.length ? `<div class="integration-help-links">${topic.officialLinks.map(([label, url]) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`).join('')}</div>` : '<p>Nothing to download or sign up for.</p>';
  const numberedGuide = topic.basics ? `<section class="guide-basics"><article><span>1</span><div><h3>What this is</h3><p>${escapeHtml(topic.basics.what)}</p></div></article><article><span>2</span><div><h3>What you need first</h3><p>${escapeHtml(topic.basics.need)}</p></div></article><article><span>3</span><div><h3>Exactly where to get it</h3>${links}</div></article></section><section class="guide-plug-in"><h3>4. Plug it into HexiGrid</h3><ol class="drawer-steps">${steps}</ol></section><section class="guide-cost"><span>5</span><div><h3>Cost and limits</h3><p>${escapeHtml(topic.basics.cost)}</p></div></section>` : `<ol class="drawer-steps">${steps}</ol>${topic.officialLinks?.length ? `<section class="guide-official"><h3>Official source</h3>${links}</section>` : ''}`;
  const picture = guidePicture(topic.image);
  const related = (topic.related || []).filter(id => Object.hasOwn(guideTopics, id)).map(id =>
    `<button type="button" class="text-button" data-action="open-guide-topic" data-guide="${escapeHtml(id)}">${escapeHtml(guideTopics[id].title)} →</button>`).join('');
  const movingBetweenGuides = !$("#guideDrawer").classList.contains("hidden");
  const body = $("#guideDrawerBody");
  const eyebrow = $('#guideDrawer .drawer-head .eyebrow');
  if (eyebrow) eyebrow.textContent = overview ? 'A QUICK TOUR' : 'STEP-BY-STEP GUIDE';
  body.classList.toggle('guide-overview', overview);
  body.innerHTML = `<p class="drawer-lead">${escapeHtml(topic.lead)}</p>${picture}${numberedGuide}${troubleshooting}${prompt}<div class="guide-note"><strong>Good to know</strong><p>${escapeHtml(topic.note)}</p></div>${related ? `<nav class="guide-related" aria-label="Related guides">${related}</nav>` : ''}`;
  $("#guideDrawer").classList.remove("hidden");
  body.scrollTop = 0;
  const match = query && globalThis.HexiGridGuideAnswer?.(query);
  if (match && match.key === key) {
    const heading = [...body.querySelectorAll('.drawer-steps strong, .guide-troubleshooting summary')]
      .find(node => node.textContent === match.label);
    if (heading?.tagName === 'SUMMARY') heading.parentElement.open = true;
    heading?.scrollIntoView({ block: 'start' });
  }
  document.body.classList.add("overlay-open");
  if (movingBetweenGuides) {
    const title = $("#guideDrawerTitle");
    title.tabIndex = -1;
    title.focus({preventScroll:true});
  }
}

function openOnboardingGuide(key) {
  const onboarding = $("#onboarding");
  guideReturnsToOnboarding = Boolean(onboarding && !onboarding.classList.contains("hidden"));
  if (guideReturnsToOnboarding) setOnboardingVisible(false);
  openGuideTopic(key);
  if (guideReturnsToOnboarding) {
    const heading = $('#guideDrawerTitle');
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
}

function closeGuideTopic() {
  if (guideImageViewer?.open) guideImageViewer.close();
  $("#guideDrawer").classList.add("hidden");
  document.body.classList.remove("overlay-open");
  if (guideReturnsToOnboarding) {
    setOnboardingVisible(true);
    guideReturnsToOnboarding = false;
  }
}

document.addEventListener('input', event => { if (event.target.id === 'guideSearch') renderGuide(); });
